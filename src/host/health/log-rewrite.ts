/**
 * 会话日志的**确定式改写底座**。
 *
 * 已发生的两次事故都出在这一层，所以把它抽成一处、只写一次：
 *
 * 1. **首帧必须是 header 独帧**：宿主 `readZstdPrefix` 对第一帧调用
 *    `assertZstdHeaderFrame`（0.3.0-rc.4 `dsh-session-persistence-jsonl`：
 *    `plaintext.indexOf(0x0A) === plaintext.length - 1`）。把 header 与事件一起
 *    压进一帧，写出来的日志宿主直接判 `corrupt Zstandard session log: first frame
 *    is not exactly one header line` —— 本插件此前的署名转换正是这种形态。
 * 2. **先备份再原子落盘**：任何中断下原文件要么原样、要么完整新态，备份始终在。
 *
 * 本模块只做这三件事（拆行 / 组装帧 / 备份落盘），不含任何业务判断：
 * 改哪几行、为什么改，由调用方（source-kind / compaction-span）决定并负责复验。
 */
import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import zlib from 'node:zlib'
import { scanZstdFrames } from './decode.ts'

/** 本插件写出的 zstd 帧与宿主一致地带校验和（读侧两态都认，写侧对齐宿主）。 */
const ZSTD_WRITE_OPTIONS = { params: { [zlib.constants.ZSTD_c_checksumFlag]: 1 } }

/** 读出整份 zstd 日志的明文（多帧拼接）。撕裂尾帧/非法帧抛出，调用方据此拒写。 */
export function readZstdLogText(logPath: string): string {
  const bytes = readFileSync(logPath)
  const { frames, tornStart } = scanZstdFrames(bytes)
  if (tornStart !== undefined) throw new Error('存在撕裂尾帧，拒绝改写')
  const parts: Buffer[] = []
  for (const frame of frames) {
    parts.push(zlib.zstdDecompressSync(bytes.subarray(frame.start, frame.end)))
  }
  return Buffer.concat(parts).toString('utf8')
}

/**
 * 把「header 行 + 事件行」组装成宿主可读的帧序列。
 *
 * 第一帧只放 header（含结尾换行，宿主按「整帧恰好一行」判定）；其余行合并为一帧。
 * 以 `\n` 结尾保证最后一行也是完整记录（扫描器按行消费）。
 * @param headerLine - 日志首行的 JSON 文本（不含换行）。
 * @param eventLines - 其余各行（不含换行）。
 * @returns 可直接写盘的完整字节。
 */
export function encodeZstdLogFrames(headerLine: string, eventLines: readonly string[]): Buffer {
  const header = zlib.zstdCompressSync(Buffer.from(`${headerLine}\n`, 'utf8'), ZSTD_WRITE_OPTIONS)
  if (eventLines.length === 0) return header
  const body = `${eventLines.join('\n')}\n`
  return Buffer.concat([header, zlib.zstdCompressSync(Buffer.from(body, 'utf8'), ZSTD_WRITE_OPTIONS)])
}

/** 一次改写的结果。 */
export interface LogRewriteResult {
  /** 改写前的完整副本路径（调用方必须回报给用户）。 */
  backup: string
  /** 写入字节数。 */
  bytes: number
}

/**
 * 用给定行覆盖一份 zstd 会话日志：先整文件备份，再临时文件 + rename 原子替换。
 * @param logPath - 当前代日志路径。
 * @param lines - 完整行序（首行是 header）。
 * @param backupSuffix - 备份后缀（含前导点与连字符，如 `.pre-compactionspan-`）。
 * @param now - 时间源（测试可控）。
 * @throws 备份已存在、或落盘失败（此时原文件未变）。
 */
export function rewriteZstdLogLines(
  logPath: string,
  lines: readonly string[],
  backupSuffix: string,
  now: () => number = Date.now,
): LogRewriteResult {
  const header = lines[0]
  if (header === undefined) throw new Error('日志没有 header 行，拒绝改写')
  const backup = `${logPath}${backupSuffix}${now()}`
  if (existsSync(backup)) throw new Error(`备份已存在，拒绝覆盖：${backup}`)
  const bytes = encodeZstdLogFrames(header, lines.slice(1))
  copyFileSync(logPath, backup)
  const tmp = `${logPath}.rewrite-tmp`
  writeFileSync(tmp, bytes)
  try {
    renameSync(tmp, logPath)
  } catch (err) {
    // Windows 上目标文件可能正被宿主读取：removal + rename 的重试不得吞掉原文件，
    // 也不得留下半成品 —— 直接把错误上抛，备份与临时文件如实留给调用方处理。
    throw err instanceof Error ? err : new Error(String(err))
  }
  return { backup, bytes: bytes.length }
}

/** 把明文拆成行序（首行是 header），丢弃空行。 */
export function splitLogLines(text: string): string[] {
  return text.split('\n').filter(line => line.trim() !== '')
}