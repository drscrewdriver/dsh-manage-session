/**
 * 会话移动工作区：宿主存储层的读写原语。
 *
 * **为什么需要自己搬**：官方 `WorkspaceRegistry` 只有 `create/list/get/delete/
 * insertBefore/archiveSession/unarchiveSession/pinSession/unpinSession/resolveByPath`，
 * **没有任何跨工区转移会话的方法**。工区归属的唯一真源是会话 header 的 `cwd`
 * （见 `@deepseek-ai/dsh-workspace/lib/types/entity.d.ts`：成员判定靠「header cwd 的
 * canonical-cwd 索引」，`workspaceRecord.sessionIds` 只是记账槽位）。
 *
 * 所以「移动」只能是：改写日志首帧的 cwd + 把日志目录搬到目标 cwd 对应的
 * `--projectKey--` 下。本文件只做**纯函数与磁盘原语**，不做校验决策（那在 index.ts）。
 *
 * 目录名编码 `projectKey` 逐字符复刻宿主 `session-persistence-jsonl/lib/index.js`
 * 的 `projectKey`（含 251 截断与分隔符折叠）—— 有损，不能自创，否则宿主找不到日志。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib'

/** 会话日志文件名（v4 起为 zstd 压缩的 jsonl）。 */
const SESSION_LOG_V4 = 'session.v4.jsonl.zstd'
/** 未压缩形态（老会话/直接 jsonl 后端）。 */
const SESSION_LOG_PLAIN = 'session.v4.jsonl'

/**
 * 宿主目录名编码（`--<readable>--`）。与 `session-persistence-jsonl` 的
 * `projectKey()` 逐字符同构：`/ \ :` 折叠成单个 `-`，其余非安全字符 `~XXXX`，
 * 截断 251 后去前导 `-`，空则用 `root`。
 * @param cwd - 会话的项目目录（绝对路径）。
 * @returns 可直接当目录名的 key。
 */
export function projectKey(cwd: string): string {
  if (cwd.length === 0) throw new Error('cannot encode an empty project path')
  let readable = ''
  let separatorRun = false
  for (let i = 0; i < cwd.length; i += 1) {
    const code = cwd.charCodeAt(i)
    const ch = String.fromCharCode(code)
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) readable += '-'
      separatorRun = true
    } else if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) {
      readable += ch
      separatorRun = false
    } else {
      readable += `~${code.toString(16).toUpperCase().padStart(4, '0')}`
      separatorRun = false
    }
  }
  return `--${(readable.replace(/^-+/, '') || 'root').slice(0, 251)}--`
}

/** 一个工区（宿主 `workspace.json` 里的行）。 */
export interface WorkspaceRow {
  id: string
  title: string
  path: string
}

/**
 * 读宿主工区表：`<dshHome>/storages/workspace.json` 的 `tables.workspaces`。
 *
 * 只读、结构畸形时抛错（宁可报错也不给调用方一个假空表 —— 那会让「移动」以为
 * 没有可用工区）。
 * @param dshHome - DSH 主目录。
 * @returns 工区行（按 id 排序稳定）。
 */
export function readWorkspaceRows(dshHome: string): WorkspaceRow[] {
  const file = join(dshHome, 'storages', 'workspace.json')
  if (!existsSync(file)) throw new Error('找不到工区表 workspace.json')
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as {
    tables?: {
      workspaces?: Record<string, { path?: unknown; title?: unknown; defaultEnvironmentId?: unknown }>
      environments?: Record<string, { resources?: unknown }>
    }
  }
  const table = parsed.tables?.workspaces
  if (table === null || table === undefined || typeof table !== 'object') throw new Error('工区表结构异常：缺少 tables.workspaces')
  const environments = parsed.tables?.environments
  const rows: WorkspaceRow[] = []
  for (const [id, value] of Object.entries(table)) {
    if (value === null || typeof value !== 'object') continue
    let path = typeof value.path === 'string' ? value.path : ''
    if (path === '' && typeof value.defaultEnvironmentId === 'string' && value.defaultEnvironmentId !== '') {
      const environment = environments !== null && typeof environments === 'object'
        ? environments[value.defaultEnvironmentId]
        : undefined
      const resources = Array.isArray(environment?.resources) ? environment.resources : []
      const dir = resources.find((resource): resource is { kind: 'dir'; path: string } =>
        resource !== null && typeof resource === 'object'
        && (resource as { kind?: unknown }).kind === 'dir'
        && typeof (resource as { path?: unknown }).path === 'string'
        && (resource as { path: string }).path !== '')
      if (dir !== undefined) path = dir.path
    }
    if (path === '') continue
    rows.push({ id, path, title: typeof value.title === 'string' && value.title !== '' ? value.title : path })
  }
  return rows.sort((a, b) => a.id.localeCompare(b.id))
}

/** 定位到的会话日志。 */
export interface LocatedLog {
  /** 日志文件绝对路径。 */
  file: string
  /** 所在会话目录（`sessions/--<key>--/<id>/`）。 */
  dir: string
  /** 所在 projectKey 目录（`sessions/--<key>--`）。 */
  projectDir: string
  /** 是否 zstd 压缩。 */
  compressed: boolean
}

/** 会话 id 的目录名候选（子会话目录名不带 `session-` 前缀）。 */
function dirCandidates(sessionId: string): string[] {
  const bare = sessionId.startsWith('session-') ? sessionId.slice('session-'.length) : sessionId
  const encode = (raw: string): string => {
    let out = ''
    for (let i = 0; i < raw.length; i += 1) {
      const code = raw.charCodeAt(i)
      const ch = String.fromCharCode(code)
      if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) out += ch
      else out += `~${code.toString(16).toUpperCase().padStart(4, '0')}`
    }
    return out
  }
  return [...new Set([sessionId, bare, encode(sessionId), encode(bare)])]
}

/**
 * 在 `sessions/` 下定位某会话的日志。
 *
 * 不信任项目目录名（cwd 可能被改过/被别的进程移动过），所以**扫一遍全部
 * projectKey 目录**找会话目录。会话数规模下这是毫秒级。
 * @param dshHome - DSH 主目录。
 * @param sessionId - 会话 id。
 * @returns 定位结果，找不到返回 undefined。
 */
export function locateSessionLog(dshHome: string, sessionId: string): LocatedLog | undefined {
  const root = join(dshHome, 'sessions')
  if (!existsSync(root)) return undefined
  const wanted = new Set(dirCandidates(sessionId))
  let projectDirs: string[]
  try {
    projectDirs = readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name)
  } catch {
    return undefined
  }
  for (const projectName of projectDirs) {
    const projectDir = join(root, projectName)
    for (const dirName of wanted) {
      const dir = join(projectDir, dirName)
      if (!existsSync(dir)) continue
      for (const [name, compressed] of [[SESSION_LOG_V4, true], [SESSION_LOG_PLAIN, false]] as const) {
        const file = join(dir, name)
        if (!existsSync(file)) continue
        try {
          if (!statSync(file).isFile()) continue
        } catch {
          continue
        }
        return { file, dir, projectDir, compressed }
      }
    }
  }
  return undefined
}

/** zstd 帧魔数（RFC 8878 §3.1.1）。 */
const ZSTD_MAGIC = 0xfd2fb528

/**
 * 是否是 skippable 帧（`0x184D2A50`–`0x184D2A5F`，高 28 位相同）。
 * @param frame - 一帧原始字节。
 */
function isSkippableFrame(frame: Buffer): boolean {
  return frame.length >= 4 && (frame.readUInt32LE(0) & 0xfffffff0) === 0x184d2a50
}

/**
 * 把 zstd 容器拆成帧（含 skippable 帧）。
 *
 * **为什么必须自己拆**：`zstdDecompressSync` 对多帧容器只解第一帧（Node
 * 22.22 / 24 实测：拼两帧输入只返回第一帧的内容；流式 API 同样停在首帧）。
 * 宿主写会话日志的形态正是「header 一帧 + 每批事件再追加一帧」，所以整文件
 * 直接解压会静默丢掉全部事件 —— 这就是 issue #6 里 90 帧会话被写成 187 B 的
 * 根因。拆帧只读块头、不解压，成本是 O(帧数)。
 * @param raw - 容器字节。
 * @returns 逐帧的原始切片（顺序与文件一致）。
 * @throws 魔数不符 / 帧头与块头越界 / 保留块类型 —— 宁可报错也不静默截断。
 */
export function splitZstdFrames(raw: Buffer): Buffer[] {
  const frames: Buffer[] = []
  let off = 0
  while (off < raw.length) {
    const start = off
    if (off + 4 > raw.length) throw new Error('zstd 容器尾部落单：剩余字节不足一个魔数')
    const magic = raw.readUInt32LE(off)
    off += 4
    if ((magic & 0xfffffff0) === 0x184d2a50) {
      if (off + 4 > raw.length) throw new Error('zstd skippable 帧缺少长度字段')
      const size = raw.readUInt32LE(off)
      off += 4 + size
      if (off > raw.length) throw new Error('zstd skippable 帧长度越界')
      frames.push(raw.subarray(start, off))
      continue
    }
    if (magic !== ZSTD_MAGIC) throw new Error(`zstd 帧魔数不符（字节偏移 ${start}）`)
    // Frame_Header_Descriptor
    const descriptor = raw.readUInt8(off)
    off += 1
    if ((descriptor & 0x08) !== 0) throw new Error('zstd 帧头保留位非零')
    const fcsFlag = (descriptor >> 6) & 0x03
    const singleSegment = (descriptor & 0x20) !== 0
    const hasChecksum = (descriptor & 0x04) !== 0
    const dictFlag = descriptor & 0x03
    if (!singleSegment) off += 1 // Window_Descriptor
    off += dictFlag === 3 ? 4 : dictFlag // Dictionary_ID
    off += fcsFlag === 0 ? (singleSegment ? 1 : 0) : [0, 2, 4, 8][fcsFlag]!
    // Blocks
    for (;;) {
      if (off + 3 > raw.length) throw new Error('zstd 块头越界')
      const header = raw.readUIntLE(off, 3)
      off += 3
      const last = (header & 0x01) === 0x01
      const type = (header >> 1) & 0x03
      const size = header >> 3
      if (type === 3) throw new Error('zstd 块类型为保留值（数据不可信）')
      // RLE 块体只有 1 字节，与 size 无关；Raw / Compressed 块体就是 size
      off += type === 1 ? 1 : size
      if (off > raw.length) throw new Error('zstd 块体越界')
      if (last) break
    }
    if (hasChecksum) off += 4
    if (off > raw.length) throw new Error('zstd 帧尾（含校验和）越界')
    frames.push(raw.subarray(start, off))
  }
  if (frames.length === 0) throw new Error('zstd 容器里没有任何帧')
  return frames
}

/**
 * 逐帧解压并拼回完整字节（skippable 帧不贡献内容）。
 * @param frames - `splitZstdFrames` 的结果。
 */
function decodeZstdFrames(frames: readonly Buffer[]): Buffer {
  const parts: Buffer[] = []
  for (const frame of frames) {
    if (isSkippableFrame(frame)) continue
    parts.push(zstdDecompressSync(frame))
  }
  return Buffer.concat(parts)
}

/** 读日志文本（自动解 zstd；多帧容器逐帧解压后拼接）。 */
export function readLogText(log: LocatedLog): string {
  const raw = readFileSync(log.file)
  if (!log.compressed) return raw.toString('utf8')
  return decodeZstdFrames(splitZstdFrames(raw)).toString('utf8')
}

/** 写日志文本（按原压缩形态回写；压缩路径压成单帧，仅供整篇重写用）。 */
export function writeLogText(log: LocatedLog, text: string): Buffer {
  return log.compressed ? zstdCompressSync(Buffer.from(text, 'utf8')) : Buffer.from(text, 'utf8')
}

/** 会话 header（只取我们要改的那个字段 + 校验用的 id）。 */
export interface LogHeader {
  cwd?: string
  id?: string
  [key: string]: unknown
}

/**
 * 解析并校验首行 session header。
 * @param jsonText - 首行文本（不含换行）。
 * @param targetCwd - 目标工区路径。
 * @returns 原 header / 改写后的 header / 原 cwd。
 * @throws 不是合法 JSON / 不是 session header / id 缺失。
 */
function parseHeaderLine(
  jsonText: string,
  targetCwd: string,
): { header: LogHeader; next: LogHeader; fromCwd: string } {
  let header: LogHeader
  try {
    header = JSON.parse(jsonText) as LogHeader
  } catch {
    throw new Error('会话日志首行不是合法 JSON，拒绝改写')
  }
  if (header === null || typeof header !== 'object' || header.type !== 'session') {
    throw new Error('会话日志首行不是 session header，拒绝改写')
  }
  if (typeof header.id !== 'string' || header.id === '') throw new Error('会话 header 缺少 id，拒绝改写')
  const fromCwd = typeof header.cwd === 'string' ? header.cwd : ''
  return { header, next: { ...header, cwd: targetCwd }, fromCwd }
}

/**
 * 改写日志首帧的 `cwd`。
 *
 * **只碰首帧第一行**：其余行原样保留（包括结尾换行形态），行数必须不变。
 * @param text - 日志全文。
 * @param targetCwd - 目标工区路径。
 * @returns 改写后的全文与解析出的原 header。
 * @throws 首帧不是 session header / id 缺失 / 结果行数与原文不同。
 */
export function rewriteHeaderCwd(
  text: string,
  targetCwd: string,
): { text: string; header: LogHeader; previousHeader: LogHeader; fromCwd: string } {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(eol)
  const first = lines[0]
  if (first === undefined || first.trim() === '') throw new Error('会话日志首行为空，拒绝改写')
  const { header, next, fromCwd } = parseHeaderLine(first, targetCwd)
  const nextLines = [JSON.stringify(next), ...lines.slice(1)]
  const out = nextLines.join(eol)
  if (nextLines.length !== lines.length) throw new Error('改写后行数变化，拒绝写入')
  return { text: out, header: next, previousHeader: header, fromCwd }
}

/**
 * 只改写**解压后字节流**的首行 cwd，首行之后的字节原样保留。
 *
 * 压缩路径专用：改完重新压成帧，再与其余原始帧拼接，这样「除首帧外每一帧
 * 字节不变」是可断言的事实，而不是靠再压一遍赌稳定性。
 * @param buf - 单帧解压后的字节。
 * @param targetCwd - 目标工区路径。
 * @returns 改写后的字节、新 header、原 cwd。
 */
function rewriteFirstLineBytes(
  buf: Buffer,
  targetCwd: string,
): { buf: Buffer; header: LogHeader; previousHeader: LogHeader; fromCwd: string } {
  const lf = buf.indexOf(0x0a)
  const lineEnd = lf === -1 ? buf.length : lf
  const hasCr = lineEnd > 0 && buf[lineEnd - 1] === 0x0d
  const jsonText = buf.subarray(0, hasCr ? lineEnd - 1 : lineEnd).toString('utf8')
  if (jsonText.trim() === '') throw new Error('会话日志首行为空，拒绝改写')
  const { header, next, fromCwd } = parseHeaderLine(jsonText, targetCwd)
  const eol = lf === -1 ? '' : hasCr ? '\r\n' : '\n'
  const head = Buffer.from(`${JSON.stringify(next)}${eol}`, 'utf8')
  const tail = lf === -1 ? Buffer.alloc(0) : buf.subarray(lf + 1)
  return { buf: Buffer.concat([head, tail]), header: next, previousHeader: header, fromCwd }
}

/** 一次移动操作的结果（落盘层面）。 */
export interface MoveOutcome {
  fromPath: string
  toPath: string
  /** 移动前的 cwd（也就是原工区路径的真源）。 */
  fromCwd: string
  fromProjectKey: string
  toProjectKey: string
  bytes: number
  /** 压缩日志的帧数（未压缩后端为 undefined）。移动前后必须相等。 */
  frames?: number
  /** 备份目录（旧目录整体搬到这里，不硬删）。 */
  backupDir: string
  /** 会话目录名（搬前搬后同名；回滚按它把备份目录搬回原位）。 */
  dirName: string
  /** 移动前所在的 projectKey 目录（回滚要重建它）。 */
  fromProjectDir: string
  /** 改写后的 header（cwd 已是目标路径）：记账侧预热与回滚都要用。 */
  header: LogHeader
  /** 改写前的 header：记账失败时把宿主索引还原成它。 */
  previousHeader: LogHeader
}

/**
 * 执行移动：写新目录 → 备份旧目录。
 *
 * 顺序不可反：先让新位置完整可读（先写临时名再 rename），再动旧目录；
 * 中途失败时新目录会被清掉，旧目录原封不动。
 * @param input - 定位结果 + 目标 cwd + 备份根 + 会话 id。
 * @returns 落盘结果。
 */
export function moveSessionLog(input: {
  log: LocatedLog
  targetCwd: string
  dshHome: string
  sessionId: string
  backupRoot: string
  stamp: string
}): MoveOutcome {
  const { log, targetCwd, dshHome, sessionId, backupRoot, stamp } = input
  const raw = readFileSync(log.file)

  // ① 生成新内容 + 期望全文（期望全文用于回读校验，不是「首行对就算过」）
  let payload: Buffer
  let expectedText: string
  let sourceFrames: Buffer[] | undefined
  let firstDataFrame = -1
  let rewrittenHeader: LogHeader
  let originalHeader: LogHeader
  let fromCwd: string
  if (log.compressed) {
    sourceFrames = splitZstdFrames(raw)
    firstDataFrame = sourceFrames.findIndex(frame => !isSkippableFrame(frame))
    if (firstDataFrame < 0) throw new Error('会话日志容器里没有数据帧，拒绝改写')
    const expected = rewriteHeaderCwd(decodeZstdFrames(sourceFrames).toString('utf8'), targetCwd)
    expectedText = expected.text
    rewrittenHeader = expected.header
    originalHeader = expected.previousHeader
    fromCwd = expected.fromCwd
    // 只重压首帧：其余帧原样拼接 → 字节级可断言「没动过」
    const frameText = zstdDecompressSync(sourceFrames[firstDataFrame]!)
    const rewrittenFrame = rewriteFirstLineBytes(frameText, targetCwd)
    const frames = [...sourceFrames]
    frames[firstDataFrame] = zstdCompressSync(rewrittenFrame.buf)
    payload = Buffer.concat(frames)
  } else {
    const expected = rewriteHeaderCwd(raw.toString('utf8'), targetCwd)
    expectedText = expected.text
    rewrittenHeader = expected.header
    originalHeader = expected.previousHeader
    fromCwd = expected.fromCwd
    payload = Buffer.from(expectedText, 'utf8')
  }

  const targetKey = projectKey(targetCwd)
  const fromKey = projectKey(fromCwd === '' ? targetCwd : fromCwd)
  const targetProjectDir = join(dshHome, 'sessions', targetKey)
  mkdirSync(targetProjectDir, { recursive: true })
  // 复用原会话目录名（通常就是 id 或裸 id；保持宿主既有命名）
  const dirName = log.dir.slice(log.dir.replace(/[\\/]+$/, '').lastIndexOf(log.projectDir) + log.projectDir.length + 1) || sessionId
  const targetDir = join(targetProjectDir, dirName)
  const targetFile = join(targetDir, log.compressed ? SESSION_LOG_V4 : SESSION_LOG_PLAIN)
  const tmpFile = join(targetDir, `.${log.compressed ? SESSION_LOG_V4 : SESSION_LOG_PLAIN}.tmp`)

  if (existsSync(targetFile)) throw new Error(`目标位置已存在同名日志：${targetFile}`)

  const bytes = Buffer.byteLength(expectedText, 'utf8')
  try {
    mkdirSync(targetDir, { recursive: true })
    writeFileSync(tmpFile, payload)
    // 原子落地：同目录 rename 不会跨盘
    renameSync(tmpFile, targetFile)
    // 回读校验（issue #6 的教训：只看首行等于不校验）
    const written = readFileSync(targetFile)
    if (log.compressed) {
      const outFrames = splitZstdFrames(written)
      if (outFrames.length !== sourceFrames!.length) {
        throw new Error(`新日志帧数变化（${sourceFrames!.length} → ${outFrames.length}），拒绝认为成功`)
      }
      for (let i = 0; i < outFrames.length; i += 1) {
        if (i === firstDataFrame) continue
        if (!outFrames[i]!.equals(sourceFrames![i]!)) throw new Error(`新日志第 ${i} 帧字节发生变化，拒绝认为成功`)
      }
      if (decodeZstdFrames(outFrames).toString('utf8') !== expectedText) {
        throw new Error('新日志解压内容与预期不一致（疑似截断），拒绝认为成功')
      }
    } else if (written.toString('utf8') !== expectedText) {
      throw new Error('新日志内容与预期不一致（疑似截断），拒绝认为成功')
    }
    const firstLine = expectedText.split(expectedText.includes('\r\n') ? '\r\n' : '\n')[0] ?? ''
    const verified = JSON.parse(firstLine) as LogHeader
    if (verified.id !== rewrittenHeader.id || verified.cwd !== targetCwd) {
      throw new Error('新日志回读校验失败（id 或 cwd 不符）')
    }
  } catch (err) {
    // 回滚：新目录整体删掉，旧位置未动
    try {
      rmSync(targetDir, { recursive: true, force: true })
    } catch { /* 回滚失败不掩盖原错误 */ }
    throw err
  }

  // 旧目录进备份（不硬删：出问题能整目录搬回去）
  mkdirSync(backupRoot, { recursive: true })
  const backupDir = join(backupRoot, `${sessionId}-${stamp}`)
  mkdirSync(backupDir, { recursive: true })
  const movedFromPath = log.dir
  const backupTarget = join(backupDir, dirName)
  try {
    renameSync(log.dir, backupTarget)
  } catch (err) {
    // 备份失败：把新目录撤掉，保持「要么移动成功要么原样」
    try {
      rmSync(targetDir, { recursive: true, force: true })
    } catch { /* noop */ }
    throw new Error(`旧目录备份失败，已回滚：${String(err instanceof Error ? err.message : err)}`)
  }
  // 顺手清掉空掉的旧 projectKey 目录（宿主会自建，不影响正确性）
  try {
    if (readdirSync(log.projectDir).length === 0) rmSync(log.projectDir, { recursive: true, force: true })
  } catch { /* 非空/占用都跳过 */ }

  return {
    fromPath: movedFromPath,
    toPath: targetDir,
    fromCwd,
    fromProjectKey: fromKey,
    toProjectKey: targetKey,
    bytes,
    ...(sourceFrames === undefined ? {} : { frames: sourceFrames.length }),
    backupDir,
    dirName,
    fromProjectDir: log.projectDir,
    header: rewrittenHeader,
    previousHeader: originalHeader,
  }
}

/**
 * 把一次已落盘的移动原样撤回到移动前的位置。
 *
 * 顺序：先清掉新位置（那里只是副本的落点），再重建旧的 projectKey 目录（最后一条
 * 会话搬走后 `moveSessionLog` 会顺手删掉空目录，回滚时它可能已不存在），最后把
 * 备份里的会话目录整目录 rename 回去 —— 移动是 rename 出去的，撤回也只能是
 * rename，重写一份字节并不等于原文件。
 * @param outcome - `moveSessionLog` 的返回值。
 * @throws 任一步失败都抛出 —— 调用方据此报「不可恢复」，绝不吞掉。
 */
export function rollbackMoveLog(outcome: MoveOutcome): void {
  rmSync(outcome.toPath, { recursive: true, force: true })
  mkdirSync(dirname(outcome.fromPath), { recursive: true })
  renameSync(join(outcome.backupDir, outcome.dirName), outcome.fromPath)
}

/** 一条移动履历。 */
export interface MoveLedgerEntry {
  ts: number
  sessionId: string
  fromPath: string
  toPath: string
  fromWorkspaceId: string
  toWorkspaceId: string
  fromProjectKey: string
  toProjectKey: string
  bytes: number
  /** 压缩日志的帧数（未压缩后端不写）。 */
  frames?: number
  /** 移动前是否处于归档态（#4：归档会话也可以移动）。 */
  priorArchived?: boolean
  /** 记账同步方式：`host-api` 即时生效，`file-fallback` 需重启 DSH。 */
  accounting?: string
  /** 顺带清掉的历史脏记账条数（同一会话被多个工区记着时 > 1）。 */
  healed?: number
}

/** 履历文件路径。 */
export function moveLedgerPath(dshHome: string): string {
  return join(dshHome, 'storages', 'manage-session', 'move-ledger.jsonl')
}

/**
 * 追加一条移动履历（首次调用时创建文件）。
 * @param dshHome - DSH 主目录。
 * @param entry - 履历条目。
 * @returns 履历文件路径。
 */
export function appendMoveLedger(dshHome: string, entry: MoveLedgerEntry): string {
  const file = moveLedgerPath(dshHome)
  mkdirSync(join(dshHome, 'storages', 'manage-session'), { recursive: true })
  writeFileSync(file, `${JSON.stringify(entry)}\n`, { flag: 'a' })
  return file
}

/**
 * 读最近 N 条履历（新的在后）。
 * @param dshHome - DSH 主目录。
 * @param limit - 条数上限。
 */
export function readMoveLedger(dshHome: string, limit = 50): MoveLedgerEntry[] {
  const file = moveLedgerPath(dshHome)
  if (!existsSync(file)) return []
  const entries: MoveLedgerEntry[] = []
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (line.trim() === '') continue
    try {
      entries.push(JSON.parse(line) as MoveLedgerEntry)
    } catch { /* 坏行跳过：履历是旁路证据，不该让面板打不开 */ }
  }
  return entries.slice(-limit)
}
