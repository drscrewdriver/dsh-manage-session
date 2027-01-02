## 2.1.77 (2027-01-02)

**0.4.x 线按版本适配：supportedHosts 增补 `0.4.0-rc.2` / `0.4.1-alpha.1` / `0.4.1-alpha.2`，删除链路核实零影响（仅声明面扩展，无运行时代码改动）。**

- 删除链路复核：`provider.ts` / `registry.ts` / `archive-source.ts` 无宿主 fs 写入点，`purge.ts` 直连 node:fs；`IWorkspaces` / `WorkspaceSnapshot` / `WorkspaceBaseline` / `deletingSessionIds` 三类依赖零命中。
- `session-health-status` 为插件自注册，独立于宿主版本。
- 声明面由 `scripts/sync-hosts.mjs --write` 回写 package.json / dsh.plugin.json / README 双语，单源仍是 `scripts/hosts.mjs`。
- 验证：typecheck、vitest 全量、BDD anchors 4/4、hosts-sync 校验 exit 0。

## 2.1.76 (2026-12-28)

**正式版：与 rc.4 同构建转正，成为 npm `latest` 标签（2.1.75 → 2.1.76）。** rc.1/rc.2/rc.3 的 tag 仅留在 git 历史，从未上 npm（分别卡在 lockfile、插件清单版本、README 版本门禁），不重用；rc.4 是本线唯一发布过的预发布。

**rc.4：重生成 10 个语言 README 写入当前版本（修复 rc.3 的 prepublishOnly readme:check）；rc.1 lockfile、rc.2 清单滞后、rc.3 README 版本均未发布，不重用。**

**rc.3：同步 `dsh.plugin.json` 版本到 2.1.76-rc.3（修复 rc.2 tag 的版本对齐门禁）；rc.1 因 lockfile 未同步、rc.2 因插件清单版本滞后均未发布，均不重用。**

**rc.2：同步 pnpm-lock.yaml 里 `@deepseek-ai/dsh-client-ui-context-menu` 的 peer 上界（CI frozen-lockfile 修复）；rc.1 tag 因安装门禁失败未发布，不重用。**

**适配 DSH 0.4.0-alpha.1：workspace v3 路径、记账与 archive registry 子类兼容。**

- `readWorkspaceRows` / `entityPathFor` / `restoreBookkeeping` 支持 v3 `environments` 的 dir 资源主目录，legacy `path` 优先；accounting 接受无 `path` 实体，`applyAccountingToFile` 只操作 sessionIds。
- archive registry 的 `indexHeaders` 子类不再调用缺失的 `super.indexHeader`，改用原型探针兼容 alpha.1 的复数私有方法。
- 声明上界 `engines.dsh` 与 `@deepseek-ai/dsh-*` 抬至 `<0.5.0-0`；验证：typecheck，490/490 tests（52 files），BDD anchors 4/4；rc 通道发布不改变 `latest`。

# Changelog / 变更日志

## 2.1.75 (2026-12-21)

### Changed

- **体检扫描不再阻塞宿主事件循环：诊断期间会话管理列表与会话加载保持响应。** 922 份真实语料实测：单会话成本 99% 在 zstd 解码（中位 ~96ms、最大 676ms）；旧实现固定 5 个/tick 连续占用主线程，10ms 事件循环心跳 p50 39ms / p95 172ms / 最长 599ms，超过 100ms 的停顿 101 次。
  - 语料开扫时只枚举一次（旧实现每批都重新全量遍历 `sessions/`，实测每个 tick 白耗 111ms）；扫描途中新增的会话不进本轮，进度分母与结果集合同源。
  - 从打包产物运行时，静态门（解码 + generation / log-integrity / compaction-span / cold-read / source-kind）放进 `worker_threads`；宿主主线程只做 projection-cache、lossless-json 两门的廉价补齐与进度回写，不再被任何一份大会话的解码卡住。同语料实测心跳 p50 15ms / p95 19ms / 最长间隔 ~101ms，超过 100ms 的停顿降到 1 次。
  - 源码直跑（vitest / tsx，无打包入口）退回主线程时间预算分片：8ms 预算、至少处理 1 个会话、到点 `setImmediate` 让出事件循环。
  - 进度快照为纯内存读；语料总数额外走 5s TTL 记忆，快照轮询不再触发目录遍历。
  - 回归测试：语料只枚举一次且轮询不重复计数；`budgetMs=0` 时逐会话可见进度；静态/补齐两段过结构化克隆后与 `buildSessionReport` 逐字段一致。

## 2.1.74 (2026-12-21)

### Changed

- **体检改为宿主侧后台任务，状态跨页面切换保持。** `session-health-scan` 带 `{ start: true }` 发起一轮扫描（已在跑则幂等复用当前一轮），不带参数只读快照（`idle/running/done/failed` + `scanned/total` + 仅完成时的完整 `findings`）。扫描由宿主定时器按批推进，不再依赖面板的批次循环：切走页面、关闭面板或重载渲染器都不会打断正在跑的体检；重新打开面板会接上进度，或直接显示已完成的问题列表。结果保存在宿主进程内存（`HealthCache` 状态机，重启前有效），只有「开始体检 / 刷新」才开新一轮。
- 单会话体检、处置与批量修复对进行中的任务同样回写：转好的行移出、新坏的加入，扫描走到同一会话时以最新报告覆盖，不重复列出。

### Added

- 回归测试：宿主不轮询也自发跑完、进行中重复 start 幂等、完成后结果可反复读、空语料失败如实报错、idle 不偷偷扫描；面板快照解释覆盖 idle / running / done / failed。

## 2.1.73 (2026-12-21)

### Added

- **批量修复 compaction 区间。** 体检列表里出现 `compaction-span` 异常的会话时，面板显示「批量修复区间（N 个会话）」按钮；宿主新方法 `session-health-compaction-repair-batch` 按 `sessionIds` 逐条走同一套「先整文件备份 → 只改 `shadowedRange`/`shadowedSeqs` → 重新解码复验 → 失败即回滚」。只处理 v4 且门为 fail 的会话，已转好或 v3 由宿主迁移负责的跳过不写盘；单条失败不连累后续，回报已修复/跳过/失败会话数与改写记录数，转好的行从列表摘掉。改后提示需重启宿主生效。

## 2.1.72 (2026-12-21)

### Fixed

- **面板「开始体检」首批不再带 resume。** 宿主无进程内缓存时，resume 只回 cached:false + scanned:0；旧循环把 scanned:0 当成语料走完，findings 为空，面板就显示「未发现异常会话」。现在 resume 只留给挂载时的缓存探测，手动体检 / 刷新一律走真实分批扫描。

## 2.1.71 (2026-12-21)

### Added

- **`compaction-span` 体检门（第 7 门）。** 宿主 `assertReleasedV4Relationships` 要求 `compaction/prune|summary` 的 `shadowedRange`+`shadowedSeqs` **逐字**等于事件当时「当前 surface」的那一段，不满足即整份会话加载失败（历史面板「历史加载失败：SessionFormatError shadowedSeqs do not name an exact current surface span」）。本门重放 surface 并逐条核对，识别两种坏形态：**漏**（区间里夹着记录中没有的可见节点）与**错位**（`shadowedRange.start` 已被更早的替换顶掉）。
- **「修复 compaction 区间」处置（`session-health-compaction-repair`）。** 只改写这两个字段为事件当时的真实 surface 片段（漏的补齐、错位的按仍在 surface 上的记录节点收窄），其余行逐字节保留；执行前整文件备份 `*.pre-compactionspan-<ts>`，执行后**重新解码复验**，复验不过立即从备份回滚。红线闸：非 zstd、日志有问题清单、撕裂尾帧、v3 及更早代次、surface 折叠本身已坏、存在不可改写记录——任一命中即整份拒绝（不写半份）。
- **面板入口与处方。** 仅在 `compaction-span` 门报 fail/warn 时出现「修复 compaction 区间」按钮，提示同时给出改写条数与备份路径；处方列出该处置的 HTTP 入口与不可改写条数。10 语文案补齐。
- **判据口径修正（重要）。** v4 校验必须用宿主**已安装**事件类型集合；用 v3 发布集重放会把健康日志误判成坏（实测 125 份误报）。本门刻意与宿主一致（缺省 surfaceOp 视为 append），并用真实语料交叉核对。

### Verified

- 真实语料 911 份：本门与宿主校验器**0 误报 / 0 漏报**（宿主 8 份 compaction 类坏 = 本门 8 份，逐份比对）。
- 8 份坏会话全部改写后经宿主 `restoreReleasedV4Artifact(…, KNOWN_SESSION_EVENT_TYPES)` 复验通过；改写前的副本均留在会话目录（`*.bak-<ts>`）。

## 2.1.70 (2026-12-21)

### Fixed

- **署名转换写出宿主读不了的日志。** `migrateSessionSourceKind` 把 header 与事件一起压进**一帧**，而宿主读路径的 `assertZstdHeaderFrame` 要求首帧恰好只有 header 一行 `(indexOf(0x0A) === length-1)`，于是转换后的会话被判 `corrupt Zstandard session log: first frame is not exactly one header line`。现有测试用自有解码器读回，看不见这个问题。

### Added

- **共享日志改写底座 `host/health/log-rewrite.ts`。** 拆行 / 帧组装（header 独占首帧）/ 备份 + 临时文件 rename 原子落盘三件事只写一次，`source-kind` 与 `compaction-span` 共用。
- **回归断言。** `tests/compaction-span.spec.ts` 断言改写后首帧仍是 header 独帧、行级差异恰好一行、备份字节等于改写前文件；署名转换路径同样加了首帧断言。

## 2.1.64 (2026-12-17)

### Fixed

- `source-kind` 体检门与署名转换改按宿主 `mapEventMessages` 的槽位遍历：`user/message` 的 `data.source`、`assistant/tool/result/system/developer` 的 `data.message.source`、`agent/inbox/spliced` 的 `data.inserted[]`、`session/title-llm-request` 的 `data.messages[]`，补上只读 `data.source` 漏检的旧署名；名字按 `plugin` ?? `name` 推断，无名记 `<unknown>` 并计入 `unresolved`；转换时无名行跳过并上报 `unresolvedLegacy`，保留 `name` 等其余字段，先备份后原子落盘不变。

## 2.1.63 (2026-12-17)

**新增收藏可见性、批量收藏与收藏保护确认（#8）。**

### Added

- **收藏行高亮与星标样式。** 已收藏会话卡片增加左侧色条与淡琥珀底（`dmss_rowFav`），未收藏星标使用深色描边；亮/暗主题跟随既有 `--dsw-alias-*` 令牌。
- **批量收藏 / 取消收藏。** 批量条在「移动到工作区」与「删除」之间新增「★ 收藏所选」「取消收藏所选」，串行写 host 的 `session-history-favorite-set`；逐条收集失败并如实 toast，随后重取收藏集合。
- **「显示收藏」过滤器。** 视图筛选区新增默认勾选的「显示收藏」；取消勾选后收藏会话不渲染、不计入工作区/组头计数、不进入全选与批量操作，同时退出「只看收藏」并清理已选收藏 id。
- **收藏保护确认。** 批量删除或归档所选含收藏会话时，先弹确认浮层并显示收藏数量；确认后才执行，取消不动；不含收藏时保持既有删除两步确认/归档直执行路径。
- **10 语文案与模块拆分。** `src/client/manage-locales.ts` 为 zh/en/ja/ko/fr/de/it/ru/es/pt 补齐新增键；`src/client/favorite-filter.ts`、`src/client/batch-favorite.ts`、`src/client/favorite-confirm-dialog.tsx`、`src/client/manage-styles.ts` 拆出纯函数、浮层与样式。
- **验证：** `npm run typecheck` 退 0；`pnpm test` 438 例（47 文件）全绿；`npm run test:client` 全绿（新增 `client-favorite-filter` 8 例、`client-batch-favorite` 7 例）；`npm run build`、`npm run bdd:check`（56 镜像）、`npm run readme:check`、`node scripts/check-release.mjs` 退 0；`npm run lint` 0 error（66 warnings）。

## 2.1.62 (2026-12-16)

- 适配：声明支持 DSH 0.3.0-rc.2 —— scripts/hosts.mjs 的 supportedHosts 追加 0.3.0-rc.2 一行，五个枚举 dsh peer 由单源重生成，pnpm-lock.yaml 随 specifier 同步重生；此前 peer 枚举止于 0.3.0-rc.1，profile 门禁因此拦下 2.1.61。
- 验证：`npm run typecheck` 退 0；`npm test` 434 例全绿；`check-release`、`readme:check` 退 0。

## 2.1.61 (2026-12-15)

- 新特性：会话检索支持会话 id / UUID 命中——查询串可直达 UUID（大小写折叠），带 `session-`/`session_` 前缀时剥离前缀再比；`工作区:` 前缀与标题/路径子串命中语义不变。
- 验证：`npm run typecheck` 退 0；`npm test` 388 例全绿；client 套件全绿；`check-release` 与 `readme:check` 退 0。

## 2.1.8 (2026-12-14)

**重打 2.1.8：2.1.7 的 tag CI 止于 prepack 的 readme:check —— 十语 README 的版本行停在 2.1.4。**

- 十语 README 的「本文描述 **x.y.z**」行由 2.1.4 更新到 2.1.8；scripts/check-readme.mjs 断言每语都写着当前版本。
- 2.1.5 / 2.1.6 / 2.1.7 三次 bump 都只动了 package.json 与 dsh.plugin.json，README 的版本行从未跟上，readme:check 因此一直在 prepack 里红。
- 验证：npm run readme:check 退 0（10 个语言版本同构、版本一致）；npm test 退 0。

## 2.1.7 (2026-12-14)

**重打 2.1.7：2.1.6 的 tag CI 止于 STEWARD_PLUGIN_VERSION 字面量未随版本号前进。**

- src/config.ts：STEWARD_PLUGIN_VERSION 2.1.4 → 2.1.7（此前 2.1.5/2.1.6 两次 bump 都没动它）。
- 该常量被 src/index.ts 用作插件注册版本，也被 tests/session-deletion-provider.spec.ts 与 package.json 对比；不动它等于对外宣称的版本与包版本不一致。
- star-version.mjs 只重写 STAR_VERSION 字面量，不覆盖这个常量 —— 所以 version-guard 一直是绿的，CI 却在门禁里红。
- 验证：npm test 退 0；version-guard --check 退 0。

## 2.1.6 (2026-12-14)

**重打 2.1.6：2.1.5 的 tag CI 因 lockfile 未随 peer 声明重生而红，本版只修发布面。**

- scripts/hosts.mjs：supportedHosts 追加 0.3.0-rc.1，enginesRange() 上限抬到 <0.4.0-0（此前手改 package.json 被 sync-hosts 回退，声明实际仍是 <0.3.0-0，0.3.0-rc.1 会被宿主拒载）。
- pnpm-lock.yaml 随新 peer specifier 重生成：CI 的 pnpm install --frozen-lockfile 不再报 ERR_PNPM_OUTDATED_LOCKFILE。
- README 的 host-compat 管理块由 sync-hosts 重新下发（支持清单新增 0.3.0-rc.1）。
- 验证：node scripts/sync-hosts.mjs 退 0；pnpm install --frozen-lockfile --lockfile-only 退 0；version-guard --check 退 0。

## 2.1.5 (2026-12-13)

**修 0.3.0-rc.1 上标题档读不到标题：投影缓存 API 换血后仍调旧快照。**

- catalog/title-source.ts：cachedSnapshot(header) → getProjectionsFromCache(header, [title], { acceptLowerFormatVersion: true })，类型面 ProjectionCacheFace 同步。
- src/index.ts 两处 projections.checkpoint(session) → getProjections(session)；归一逻辑抽到 src/host/health/projection-state.ts。
- gates.ts 的 projectionState 改从 { values, meta, asOfSeq, error } 取值，投影停摆改为逐行给 { stopped, seq } 而不是抛错。
- 声明面：engines.dsh 与 10 行枚举 peer 抬到 <0.4.0-0。
- 验证：revert-to-red（改回 checkpoint）→ tests/projection-state.spec.ts 2 例变红，还原后 5 passed；vitest 41 files / 388 tests passed。

## 2.1.4 (2026-12-10)

**修复 issue #7：移动会话后目标工区不显示。根因是「只搬了日志，没搬记账」。**

### Fixed

- **移动会话后目标工区看不到它（#7）。** 宿主的工区成员判定不是「header 里写了
  cwd 就算数」，而是「`workspaceRecord.sessionIds` 里、且**能通过 cwd 校验**的项」
  —— `get sessionIds() { return record.sessionIds.filter(id =>
  host.candidateMatches(id, record.path)) }`，校验读的是内存索引里的 canonical
  路径。此前移动只改写日志首帧 cwd + 搬目录，记账槽位仍留在原工区，于是：
  目标工区按 cwd 校验把它过滤掉（侧栏里看起来「消失/未分组」），源工区还留着旧
  记账，且下次启动按「同一会话被两个工区记账」fail loud。
- **修法是搬完日志后同步宿主记账**：新增 `src/host/workspace/accounting.ts` 的
  `transferAccounting()`，先**预热**宿主内存索引（`sessionPaths`/`headers` 刷成
  目标实体的 canonical path，`attachSession` 的校验读的就是它们），再调官方
  `attachSession`/`detachSession` 走宿主自己的写链（`mutate` → `table.update`），
  内存与 `workspace.json` 一起更新 —— **不重启 DSH 侧栏就归位**。手改
  `workspace.json` 不行：宿主内存快照会在下一次 `mutate` 把它盖回去，且不即时。
- **失败不留半截数据**：记账失败先把物理日志原样回滚（`rollbackMoveLog`，rename
  回去，字节等于移动前），返回 `code:'accounting-failed'`；回滚也失败返回
  `code:'accounting-unrecoverable'` 并在错误文本里同时给出两边原因。任何情况下
  都不报假成功、不写履历。
- **历史脏数据顺手修**：同一会话被多个工区记账时全部 `detach`，返回 `healed` 计数。
- **老宿主 / 私有面改名**：`sessionPaths`/`headers`/`attachSession` 任一缺席即降级为
  直接编辑 `workspace.json`（全表删 id + 目标头插 + 写后自检），返回
  `accounting:'file-fallback'` 与 `pendingRestart:true`，管理台 toast 追加一句
  「重启 DSH 后侧栏才归位」。

### Known gaps

- 移动时仍**拒绝 live 会话**（`code:'session-live'`）：live 时宿主
  `readSessionHeader` 用 live.header 覆盖缓存，预热无效，放开只会造出双写。等
  宿主提供「带释放的移动」再处理。
- `scripts/session-move-repair.mjs`（给升级前已手改过数据的用户做存量修复）不在
  本次范围内，另开 PR。

### 手改过 `workspace.json` 的用户

按 issue 里的「规避」手动补过记账的话：升级到 2.1.4 后**新的移动**都走正常链路，
不需要再做任何事；已经补过的旧数据保持原样即可（那是正确状态，不会被回滚）。
若之前只改了一半（日志在 B、记账还在 A），再对那条会话做一次移动就会自愈，
同时返回里的 `healed` 会告诉你顺手清掉了几条脏记账。

## 2.1.3 (2026-12-09)

**新增「移动到工作区」的两条入口：管理台批量移动 + 侧栏「…」菜单子菜单。**

### Added

- **管理台批量移动。** 勾选多条会话后，批量条在「取消归档」与「删除」之间新增
  「移动到工作区」按钮：选一个目标工区，把勾选的会话全部移过去。批量条按钮顺序保持
  「破坏性动作最右」（移动属可还原动作）。
- **侧栏「…」菜单「移动到工作区」子菜单（≥0.2.2-alpha.3）。** 会话行菜单新增一行，
  展开为原生子菜单直接列出各工作区；当前所在工作区置灰。图标走本插件自注册的
  `contextMenu.icon` key（宿主没有「移动」语义的图标可借）。
- **host 新增 `session-move-batch`。** 入参 `{sessionIds[], targetWorkspaceId}`，**逐条
  串行**调内部 `moveOne`（不复制搬盘逻辑，`moveSessionLog` 的帧数/字节/回读三重校验
  原样生效）；目标工区只校验一次，失败整批 `ok:false` 且磁盘零改动；每条移动前重读
  live 快照，live 会话跳过并记入 `failures`（`code:'session-live'`），其余继续；
  部分失败仍报 `ok:true`（`moved + failures.length === requested`），与
  `session-history-purge` 的既有口径一致。单条 `session-move-workspace` 的入参/返回
  形状**未改**。

### Fixed

- **菜单/浮层露出原始键名（`move.menuLabel`、`move.close`）。** 本插件有两份客户端
  字典（`locales.ts` 管设置卡与面板外壳、`manage-locales.ts` 管管理台与移动动作），
  共用同一个命名空间；宿主 `locale.register(ns, dicts)` 一个 NS 只认最后一次注册，
  而此前只注册了 `locales.ts`，于是 `manage-locales.ts` 独有的 `move.*` 键在宿主 `t`
  里查不到 —— 宿主对缺键**原样返回 key**，界面就直接显示键名。修法两层：
  1. 新增 `src/client/locale-registry.ts`，按 NS 合并两份字典后再注册（同名键以
     `locales.ts` 为准，不改动现有界面文案；实测重叠仅 3 个键）。
  2. `locales.ts` 的 `translate` 补齐回退口径：宿主返回空串或返回 key 本身时落到内置
     zh（此前「有返回值就采信」，`manage-locales.ts` 早已按此口径判）。

### Changed

- 移动浮层抽成 `src/client/move-picker.tsx`（`MovePickerOverlay` + `MOVE_PICKER_CSS`），
  管理台与 legacy 会话菜单行共用；`manage.tsx` 行内图标抽到 `manage-icons.tsx`。
  两条抽取把 `manage.tsx` 从 1038 行降到 995 行（AGENTS.md 硬规 1 的 1000 行上限）。

### Known gaps

- **≤0.1.5 宿主没有「…」菜单入口。** 那条线的会话菜单是 React 写死的，只能 DOM 注入，
  而注入臂已为删除写了一套 fiber 取 id 的机制；为移动再复制一套代价不小，且老线用户
  仍可用管理台行内「移动」按钮。0.1.7–0.2.1 走席位行 + 选择浮层（拿不到原生子菜单）。

## 2.1.2 (2026-12-08)

**修复「移动工作区」会把会话内容截断，放开归档会话移动，并去掉每次可见性翻弹的空 toast（#6 / #4 / #5）。**

### Fixed

- **多帧 zstd 日志只解首帧 → 移动后会话被静默截断（#6）。** 宿主写
  `session.v4.jsonl.zstd` 是「header 一帧 + 每批事件再追加一帧」的多帧容器，而
  `zstdDecompressSync`（以及流式 API）在多帧输入上只返回第一帧。旧实现整文件解压 →
  只拿到 222 B 的 header，改写后压成单帧写回，90 帧 / 1.45 MB 的会话被写成 187 B；
  回读校验只解析首行 header，于是插件报成功。现在：新增 `splitZstdFrames()` 按帧头和
  块头拆容器、逐帧解压，容器结构异常一律报错；移动改为**只重压首帧**，其余帧原样拼接；
  回读校验升级为「帧数不变 + 除首帧外字节不变 + 解压全文逐字一致」。
- **live 守卫恒不生效（同一份报告）。** 宿主 `SessionsService.list()` 的签名是
  `list(): Session[]`，代码却读 `snap.byId` → 永远 `undefined`，打开中的会话也能被
  搬走，内存里仍是旧 cwd，正是 `SESSION_QUERY_SOURCE_CONFLICT` 的来源。host 与
  client 两处都改为数组主形态（`Map` / `{byId}` 仅作老宿主兼容）。
- **每次可见性翻转都弹一条空 toast（#5）。** `contextMenus.notify` 是上下文菜单模块的
  **toast 通知 API**（`notify(text, success?, action?)`），不是「让宿主重新 resolve 菜单」
  的刷新钩子；无参调用即弹一条无文字、无图标的深色小药丸（实测 32×24、停留 3s）。删除行
  的可见性缓存本就由 `resolve()` 每次开菜单现读，翻转后下一次解析自然生效，不需要任何
  主动通知。现已移除该调用，并**把这个方法从本仓镜像的 `ContextMenusFace` 面里彻底删掉**，
  让误用无从写起；新增两例回归（首次翻为可见、跨一次 30s 定时刷新翻回不可见）断言宿主
  `notify` 一次都不被调用，回滚修复即转红。

### Added

- **归档（历史）会话可以移动工作区（#4）。** 归档集合落在
  `~/.dsh/storages/workspace.json` 的 `global.archivedSessionIds`（平铺列表，按
  session id 记账），与工区无关，所以移动只改 header `cwd`、归档身份不丢；原先「归档
  槽位绑在原工区」的拒绝理由与存储实际不符。管理台的移动按钮现在只对 live 会话置灰；
  履历新增 `priorArchived`，并同时记录 `frames`（帧数）便于事后对账。

## 2.1.1 (2026-12-04)

**新增：共享 provider 注册表 —— 删除能力不再由单个实现独占。**

2.1.0 只提供单名服务 `sessionDeletionProvider`，桥那边"谁先注册谁独占"。上游桥改成聚合发现后，
本版把注册面补齐：

- 新增 `sessionDeletionProviders` 注册表（`{ version: 1, list(), register() }`），本实现作为第一个
  条目挂进去；别的插件可以 `register()` 追加，**不抢占、不替换别人的表**；
- 单名服务 `sessionDeletionProvider` 继续提供（旧桥/旧分支的兼容面）；名字被别的实现占用时
  只记日志，不视为失败；
- `provide` 竞态（另一个插件刚建好表）走"重新读表再追加"，不覆盖。

桥侧配对语义（`runtime/bridge/dsh-go-bridge/lib/session-deletion.js`）：内置补丁优先；插件 provider
按顺序问 `available()` 与可选的 `handles(sessionId)`；**只有 `unavailable` 才降级到下一个**，
其余拒绝码是结论，原样返回。

测试：`tests/session-deletion-provider.spec.ts` 增至 20 例（注册表自建/追加/只读/竞态/版本不符）。

## 2.1.0 (2026-12-03)

**新增：会话删除 provider —— 让 dsh-go 的「删除会话」在插件侧有落点。**

dsh-go 的删除不是插件接口：桥 `runtime/bridge/dsh-go-bridge/lib/session-deletion.js`
只认补丁版引擎六个服务上的版本哨兵（`dshGoDeletionVersion`），且
`process.platform === "win32"` 直接短路。结果是原生 App 里入口在、能力不在。
本版把物理删除链路包成一份具名宿主服务 `sessionDeletionProvider`（`version === 1`），
供桥或其上游 fallback 探测：

- `available()`：删除面是否在位，**不看平台**（Windows 能否删是 dsh-go 的策略，
  不是本插件的能力事实）；
- `delete(sessionId)`：先问宿主 `workspace/session-activity` 瀑布，有排程 → `session-related`，
  其它活动 → `session-active`，**拒绝而不是替调用方强停会话**；探针本身失败 → `failed`
  （无法证明空闲就不做破坏性操作）；写者占用 → `writer-held`；未知会话 → `not-found`。

物理删除复用面板同一条链路（归档 → 剥活会话 → 删实体/记账 → 墓碑），差别只在准入：
面板路径保持"活跃会话先停再删"（用户亲手点的清理），provider 路径改成拒绝。

配套改动：
- `apply()` 不再因缺 `webServer` 早退：provider 与 fenced 路由无关，headless/TUI 装配也要挂；
  路由注册单独由 `webReady` 守卫。
- 墓碑与标题 memo 提升为 apply 级单一实例，provider 与管理台共用（否则 provider 删掉的
  会话会被管理台的 stale 行拉回来）。
- 测试：`tests/session-deletion-provider.spec.ts` 覆盖六码映射、探针失败、实体残留、
  非法 id，并钉住 `STEWARD_PLUGIN_VERSION` 与 package.json 一致。

> 上游侧还需要一处约 20 行的 fallback（桥在内置补丁缺席时探该服务）。补丁草案见
> `.agents/plans/dsh-go-session-deletion-provider/`，是否提交由人拍板。

## 2.0.34 (2026-12-01)

**修复 #2：未装 dsh-thinking-levels / dsh-session-guard 时「起子插件设置」面板空白。**

两处根因，必须同批修：

1. **接管注册是裸 `slots.register`**（未经 `slots.inject('settings.section', …)` 闸门）。裸注册不进槽位触发
   管线，`entry.inject` 不被解析 → 注入面为空。宿主 `packages/client/AGENTS.md` 明写「a bare `slots.register`
   into an undeclared slot remains an error」。现改为闸门内注册：等 `settings.section` 真正声明后再起宽限
   计时，清理时同时释放闸门与已注册条目。
2. **组件直读 `props.hooks.tabs`**。`hooks` 是注册者私有的**保留舱**：宿主 `InjectFace` 按设计用 `Omit`
   把它剥掉、按 `use<Name>` 重绑成 `useTabs` prop，所以组件拿到的 `hooks` 恒为 `undefined` →
   `props.hooks.tabs` 抛 TypeError → 整节渲染中断、面板空白且无错误提示。现改读 `props.useTabs` 舱，
   保留 `props.hooks?.tabs` 作未转换壳的兜底。

顺带把 `renderSlot` 改为可选 prop（≤0.1.5 壳不传时渲染 `null` 而非抛错），并补源码结构钉
`tests/family-hooks-compartment.spec.ts` 防复发。

> 该缺陷自 0.4.8（2026-09-29）起每个版本都在；多数用户不复现是因为 TL / guard 在场时先坐位、本插件让位，
> 接管分支根本不执行。**2.0.33 只修了 priority 档位，未触及这两处根因。** 同一 bug 已在
> dsh-session-guard 4.1.7（2026-10-07）以同构方案修复。

## 2.0.33 (2026-12-01)

**修复：接管家族设置节时 priority 落在错误档位（owner 档 0 而非兜底档 50）。**

本插件是 `family-rank` 表里 rank 3 的兜底宿主，但接管 `settings.section`（id `dsh-family`）时未写
`priority`，取宿主缺省值 0 —— 那是正牌 owner（dsh-thinking-levels）专用的档位。同档竞争时宿主会
直接抛「already has an entry at priority 0」，而不是按「同 cell 最低者渲染」让 owner 遮蔽本行；
与 brief-sidebar / browser-cdp / tidy-display / mcp-registry 四个同类兜底宿主的 50 档也不一致。

现补 `priority: 50` 对齐兜底档。权重表见 <https://github.com/drscrewdriver/dsh-family-rank>。

## 2.0.32 (2026-11-29)

**修复：设置面「显示列数」滑块拖动后不保存、不生效。**

`sliderCommit` 的「无变化则跳过」守卫原本拿 `shown('columns')` 作比较，而 `shown()` 读 pending 优先、
`sliderMove` 拖动时已把 `pending.columns` 设成新值 → 守卫恒成立 → 从不 `scope.set` 落盘。开关类控件直走
`commit()` 无此守卫，故只有列数滑块受影响。现改为比「宿主已存权威值」`value.columns`，真变了才落盘。

> 经 0.2.2-rc.5 实机验证（rc.0）：拖滑块→松手→重开设置仍保持，面板列数即时生效。

## 2.0.32-rc.0 (2026-11-29)

**修复：设置面「显示列数」滑块拖动后不保存、不生效。**

根因：`sliderCommit` 的「无变化则跳过」守卫拿 `shown('columns')` 作比较，而 `shown()` 读 pending 优先、
`sliderMove` 拖动时已把 `pending.columns` 设成新值 → 守卫恒成立 → 永远提前 return、从不 `scope.set` 落盘。
开关类控件直走 `commit()` 无此守卫，所以只有列数滑块坏。

- 修法：守卫改为比「宿主已存权威值」`value.columns`（非含草稿的 shown），真变了才落盘。

> rc 预发布：挂 npm `rc` 标签，latest/线标签不动。需实机验：拖列数滑块→松手→重开设置仍保持，且面板列数即时生效。

## 2.0.31 (2026-11-29)

**侧栏会话删除入口跨版本落位换代：现代宿主下移到「归档」之后，并修两处真实 bug。**

- **新面臂（contextMenus）**：宿主 ≥0.2.2-alpha.3 提供 `contextMenus` 服务时，删除行走新注册面
  `order:700 + afterContent + separatorBefore + danger + icon:{key:'workspace.delete'}`，落 footer 段紧随归档。
- **三臂互斥（修双行 bug）**：`apply` 期按能力探测三选一分流（新面 / legacy 席位 / DOM 注入），同一时刻只装配一条臂；
  分流包在 `ctx.effect` 内用 `ctx.get('contextMenus')`（安全不抛）+ 有界轮询兑底装载序，服务就绪即切新臂并 dispose legacy。
- **修 F3 开关各管一半**：可见性统一走 `deleteEntryVisible({directDelete, historyFiles})`，不再出现「行渲染、点下去子域已关」。
- 老宿主（0.1.7–0.2.2-alpha.2 / ≤0.1.5）保留 legacy 席位臂 + DOM 注入臂（注入后 500ms 复查自我移除防双行）；`PENDING_TTL_MS` 1500→3000。
- 新增纯函数/类型镜像/单测（delete-visibility / context-menus-face / session-menu-ctx）。

> 经 0.2.2-rc.5 实机验证（rc.0→rc.3 四轮）：删除行单条、落归档下方、带垃圾桶图标、红色 danger。

## 2.0.31-rc.3 (2026-11-29)

**新面臂补图标：删除行现与归档/置顶等行一样带垃圾桶图标。**

rc.2 位置/颜色/单行都对，但行左侧无图标——因为 contextMenus 动作只认宿主 `contextMenu.icon` 槽注册的
图标 key，不支持内联 SVG，而 rc.2 的 action 没传 `icon`。宿主已注册 `workspace.delete` = IconTrashOutlineRegular
（垃圾桶，与宿主自身 workspace 删除动作同 key），本臂现在传 `icon:{key:'workspace.delete'}`。

> 仍为 rc。需 0.2.2-rc.5 重验：删除行单条、落归档下方、带垃圾桶图标、红色 danger。

## 2.0.31-rc.2 (2026-11-29)

**修复 rc.1 大回归：整个 client 半被带崩（侧栏入口/设置面/删除行全没）。**

根因（cordis 源码实测）：rc.1 分流里用了 **属性访问 `ctx.contextMenus`**。本插件未把 contextMenus 声明进自己
 props 作用域，对未声明服务做属性访问会 **throw** → effect 抛错 → 整个 client 实例被卸载。rc.0 用
`ctx.get('contextMenus')`（未提供时返回 undefined、不抛）所以不崩，只是没包进 effect 不反应式。

- 读服务改回 `ctx.get('contextMenus')` + try/catch 兑底，绝不属性访问。
- 因宿主装载序不保证 ui-context-menu 早于本插件、且 cordis 对「从未 provide 的服务」未必登记依赖：先挂 legacy
  保证可用，再有界轮询 ctx.get（300ms×≤40≈12s），contextMenus 就绪即 dispose legacy 切新臂（footer/新位置）。

> 仍为 rc：挂 npm `rc` 标签，latest/线标签不动。需 0.2.2-rc.5 重验：client 半正常（侧栏/设置都在）且删除行单条落归档之后。

## 2.0.31-rc.1 (2026-11-28)

**修复新面臂判定：0.2.2-rc.5 实机反馈——旧 rc.0 在启动时出双行、重开退回老位置。**

根因（宿主 asar 实测）：宿主 `registerSessionMenus` 自身用 `ctx.effect(() => ctx.contextMenus.register(...))`，
contextMenus 是 cordis 反应式服务。rc.0 在 `apply()` 顶层做一次性 `ctx.get('contextMenus')` 快照，而宿主
装载序不保证早于插件 → 拿到 undefined → 误走 legacy 臂（席位行在归档上方=老位置 + DOM 注入行在下方=启动双行）。

- 分流改为包在 `ctx.effect` 里、用 `ctx.contextMenus` 属性访问：服务就绪时 cordis 自动重跑，切到新臂并 dispose legacy。
- 对齐宿主注册契约：`resolve(target)` 直收 target（取 `target.sessionId`，非 `{target}`）；贡献补 `observe`；`register` 带 label 第二参。

> 仍为 rc：挂 npm `rc` 标签，latest/线标签不动。需 0.2.2-rc.5 重验：删除行单条且落归档之后（新位置）。

## 2.0.31-rc.0 (2026-11-28)

**预发布：侧栏会话删除入口换代——落位下移到「归档」之后，并修两处真实 bug。**

- **新面臂（contextMenus）**：宿主 ≥0.2.2-alpha.3 提供 `contextMenus` 服务时，删除行改走新注册面
  `order:700 + afterContent:true + separatorBefore:true + danger:true`，进 footer 段紧随内置 archive(600)
  ——这是「下移到归档之后」唯一能跨 items/children/footer 段边界的做法（调 order 挪不过去）。
- **两臂互斥（修双行 bug）**：`apply` 期按 `ctx.get('contextMenus')` 能力探测三选一分流，同一时刻只装配
  一条臂（新面 / legacy 席位 / DOM 注入），从根上消灭「两条删除行」竞态；注入臂另加注入后 500ms 复查自我移除兜底。
- **修 F3 开关各管一半**：可见性统一走 `deleteEntryVisible({directDelete, historyFiles})`——需 `directDelete===true`
  且 `historyFiles!==false` 才出现，不再出现「行渲染出来、点下去返回子域已关闭」。
- 新增纯函数 + 类型镜像 + 单测（delete-visibility / context-menus-face / session-menu-ctx）；
  `PENDING_TTL_MS` 1500→3000 覆盖 0.2.x 菜单慢开。

> ⚠️ rc 预发布：挂 npm `rc` 标签，不动 `latest` 与任何 `dsh-*` 线标签。老宿主（0.1.7）上 `dsh.client.inject`
> 新增 `@deepseek-ai/dsh-client-ui-context-menu` 是否致 client 半失活仍需装机实测（checklist C2）；验证通过后再晋升正式版。

## 2.0.27 (2026-11-27)

**设置卡真的能改了：写路径打通 · 开关乐观回显 · 列数改滑块 · 面板设置捷径 · star 行换 v2 页脚。**

- **修：设置卡整片禁用（「当前会话无法修改设置（只读挂载）」）**。宿主 settings provider 的 `writable` 恒为 true，只读是插件自己报的：桥的咬合条件写成「有 `register` 才挂」，而 0.1.7+ 宿主没有 `register`。现在按「有写入口」判定（`update` 或 `mutate` 存在即咬合），`register` 降级为老线专属。
- **修：写进去被宿主拒收（`No configurable plugin entry`）**。根因是 `withVolatile` 的守卫写成 `typeof field === 'object'`，而 schemastery 3.x 的 Schema 实例是 **callable**（`typeof === 'function'`）——守卫恒假，`.volatile()` 一次都没调用，宿主 `volatileForm()` 返回 undefined 后 `describe()` 整条跳过本 entry。放行 function 后五个字段全部标上 volatile。
- **新增：设置卡乐观回显**。原生 configForms 的 `set` 要等宿主回镜像才更新快照，往返期间 UI 不动（拨了像没拨）。卡内加一层 pending 覆盖：控件立刻按新值渲染，权威快照追上即撤覆盖；写失败撤覆盖回滚并显示「写入未生效」。
- **改：列数 1–6 改滑块**。六档分段钮换成 `input[type=range]` + 数值读数；拖动过程只改本地草稿不写网络，松手/失焦/键盘松开才落盘。
- **改：列数由设置快照驱动**。管理台原来只在挂载时读一次 `session-health-status`，设置改了网格不跟；现在 `columns` 走 prop，改完即时重排（prop 缺省保留一次性读取兜底）。
- **新增：面板头部「设置」钮**。一键跳到 设置→插件（本插件配置卡所在分区）；拿不到设置壳 store 时降级为 3 秒路径提示，不依赖设置快照。
- **改：star 行换 v2 页脚版式**（kit 真源同步）。一行 `版本 · 短问句 · ⭐ 去点星 · 💬 提 issue`，取消按钮式 ★/× 与分割线；点过任一链接即收敛为中性一行。关闭键升 `dsh.star.<ns>.v2.dismissed`，读到旧键即清、**不迁值**（旧值是「点 ★ 被误写成隐藏」的脏数据）。
- 文案新键 `panel.settings` / `panel.settings.hint` / `card.columns.value` / `card.saveFailed`，10 语齐。
- 新增 `scripts/install-local.mjs`（本地构建装进桌面 profile，带备份与产物点名校验）。

## 2.0.26 (2026-11-26)

**设置卡底栏 Star 快车道：★ 直接打开仓库页（不再只静默收起），隐藏独立成 ×。**

- 新增 `src/client/star-row-copy.ts`（由 `_tools/star-row/sync.mjs` 从 kit 真源生成，禁手改）：GitHub 图标 + owner/repo 链接 ｜ 求星话术 ｜ ★ CTA ｜ × 隐藏。
- **修 S 档旧缺陷**：点 ★ 此前写成 `starDismiss()`，与「别打扰我」合流，仓库页一次都没打开过。现在 ★ 走锚点 click 打开 `REPO_URL`（不写 dismissed），× 才写 `dsh.star.<ns>.dismissed=1` 并收话术与两钮；链接段永留。
- 真源 `STAR:EXTENDED` 段单源维护，A/L 档副本由 sync 整段剥除，已发布 A/L 仓零 diff。
- 文案 10 语按 `documentElement.lang` 前缀自选，不依赖宿主 locale 服务；样式只走 `--dsw-alias-*` 令牌与 `currentColor`，零硬色。
- 契约测试改写：旧断言「点 ★ 只收话术」本身把缺陷锁成了契约，改为「★ 打开仓库页且不写 dismissed / × 才隐藏」。

## 2.0.25

**`/sessions audit` 新增可选进度列（服务缺席零影响）。**

- TUI 命令面在宿主提供 `progressAnchor` 服务时，audit 每行行尾追加 `  <percent>% <done>/<total> · ETA <etaMin>m`（仅 board.enabled 且有 summary；ETA 仅在 etaMin 为数字时显示）。
- 服务缺席或读取抛错时 `readAnchor` 未定义，audit 输出与旧版逐字符一致；`archived` 子命令不追加进度列。
- 新增 `tests/tui-anchor.spec.ts`（5 条）：无服务基线、enabled=true 进度/ETA、enabled=false 不追加、抛错退化、archived 不受影响。

## 2.0.24

**管理台三件事：行内删除 / 移动工作区（带履历）/ 每行 1–6 列；「复制会话」改回官方叫法「分叉会话」。**

**① 行内删除**：行动作区新增垃圾桶按钮，两步确认（第一次点变红，第二次真删）。
复用批量清理同一条链路（归档 → 删 → 墓碑 → `.release-backup`），活跃会话由 host 侧 `stopActivity` 停掉再删。
**不受 `directDelete` 开关限制**——那个开关只管侧栏菜单入口，面板即管理端。

**② 移动工作区 + 移动履历**：官方 `WorkspaceRegistry` 没有跨工区转移接口（工区归属真源是会话 header 的 `cwd`），
所以本版实现的是**真移动**：
- 改写 `session.v4.jsonl.zstd` **首帧**的 `cwd`（只动首帧，行数与其余行逐字不变，CRLF 保持）；
- 把日志目录搬到目标 cwd 对应的 `--projectKey--` 下（`projectKey` 逐字符复刻宿主 `session-persistence-jsonl` 的编码，含 251 截断与分隔符折叠）；
- **先写新位置（临时名 + 原子 rename + 回读校验 id/cwd）再动旧目录**，任一失败整体回滚；
- 旧目录整体搬进 `storages/manage-session/move-backup/<id>-<ts>/`，**不硬删**（可整目录搬回）；
- 首次移动创建 `storages/manage-session/move-ledger.jsonl`，每条记 `ts / sessionId / fromPath / toPath / fromWorkspaceId / toWorkspaceId / from-to projectKey / bytes`。
- 拒绝条件（任一即拒，零写入）：会话 live、会话已归档、目标工区不存在、目标目录不存在、目标位置已有同名日志。
- 新增三个 host 方法：`session-workspaces-list` / `session-move-workspace` / `session-move-ledger-list`（均只受总开关管）。

**③ 每行 1–6 列 + 1 列大卡**：设置卡新增「每行会话数」1–6 分段按钮（缺省 3 = 升级前观感）。
有效列数由纯函数 `resolveColumns(设置, 容器宽)` 裁决：`<760px` 强制 1 列、`<1180px` 最多 2 列、其余按设置；
容器宽度用 `ResizeObserver` 跟踪。`grid-template-columns` 改成吃 `--dmss-cols` 变量（`repeat()` 只吃整数，没法 `min(var(),2)`）。
**1 列单独优化**：标题 14px/600、行高 52px、元信息与动作**常显不 hover**、动作右对齐放大。

**④ 文案**：`row.cloneAction` / `row.clone` / `row.cloneFailed` 三键 × 10 语由「复制会话」改为官方叫法「分叉会话」（Fork session 等）；行为不变，仍调 `uiWorkspace.forkSession`。

**新增单测 45 条**：`workspace-move.spec.ts`（12）锁 `projectKey` 逐字符等价、首帧改写、备份、履历；
`session-move-route.spec.ts`（7）锁拒绝条件与成功路径（真 zstd 日志 + 真 workspace.json，不 mock 磁盘）；
`columns.spec.ts`（7）覆盖 6 档 × 3 断点 18 组合；其余为路由/派发与既有测试的适配。

## 2.0.23

**修复：改名「存不住」——改完刷新又变回旧标题。**

- 根因三条，全在这一次修掉：
  1. 旧路径走客户端 `sessions.using(id).binding.session.rename()`，要先 retain 并**打开会话历史**才拿得到 binding；
  2. 宿主 `sessionTitle.rename` 是 durable 的（追加 `session/title` 事件），但本插件 host 半身的标题 memo（5 min TTL）**不知道要失效**；
  3. 客户端只做乐观 `setSessions`，任何一次重取都被 ② 的旧 memo 覆盖 —— 用户看到的就是「改完又变回去」。
- 修法：host 半身新增 `session-rename` 方法，直连宿主 durable 通道 `sessionController.session.rename({sessionId,title})`（不打开会话历史），成功后**主动 `titles.invalidate([id])`** 并回传宿主接受的标题与 `seq`。
- 客户端 `renameViaHostRoute` 优先走该路由；仅在 `service-unavailable`（老宿主无 `sessionController`）或 `route-unavailable`（老 host 半身无此路由）时降级到旧路径，保证旧线仍能改名。
- 面板改名成功后改为**重取列表**（不再只改本地数组），保证显示与磁盘一致。
- 新增 `ROW_ACTION_METHODS`：行内动作只受总开关 `enabled` 约束，关掉历史/体检子域不影响改名。
- 新增 `tests/session-rename.spec.ts`（5 条）：宿主调用形状 / **memo 失效** / 服务缺席可识别降级 / 宿主抛错不冒泡 / 缺 sessionId 零调用。
- 新增 `tests/session-rename-route.spec.ts`（5 条）：路由派发、开关语义（关历史子域仍可改名）、payload 校验、错误码透传。

## 2.0.22

**会话管理台单会话动作 + 官方打开能力。**

- 行内新增四个动作按钮（hover/focus 显示，触屏常显）：
  - **置顶/取消置顶**：调官方 `uiWorkspace.pinSession/unpinSession`，与侧栏同一 `workspaces` 集合；置顶行组内置前（`sortPinnedFirst`）。
  - **改名**：铅笔图标进入就地输入框，Enter 提交、Esc 取消、空名拒绝；调 `sessions.using(…rename)` 与官方重命名对话框同一条写路径。
  - **Fork**：调 `uiWorkspace.forkSession`，成功刷新列表并提示子会话 id。
  - **复制 UUID**：元信息行短 id + 悬浮全 id + 剪贴板复制（`session-` 前缀不丢）。
- 分组头新增两枚按钮（仅 open-in-app 可用时出现）：
  - **资源管理器**：调 `POST /open-in-app/open`（Windows explorer / macOS finder / Linux filemanager）。
  - **Git**：优先 `gitbash`，退 GitHub Desktop/Fork/SourceTree 等。
- 归档行：置顶/改名/Fork 不可点并悬浮提示。
- 服务缺席（旧宿主 <0.1.7）：动作按钮不渲染，面板绝不白屏。
- 新增 `src/client/session-actions.ts`、`src/client/open-in-app.ts` 及对应单测。

**修复：编码名会话（`im:` / `imu:`）删除不彻底——记账清了、目录还在。**

- 根因：宿侧只剥 `session-` 前缀，而 `im:` 会话的目录名是 `~XXXX` 编码后的（`im~003A…~0040im.wechat`）——定位不到就不删目录，后置校验也误判“已删干净”，墓碑就成了 `deleted` + 实体仍在。
- 修法：宿主侧补上与宿主同构的 `encodeSegment` / `decodeSegment`；目录索引同时注册 `原名 / 剥前缀 / 解码 id / 解码剥前缀` 四个键，`locateSessionUsage` 与投影缓存文件查找都按候选命中。
- 顺带修好：`im:` 会话的标题读取（缓存文件名也是编码名，过去必然 miss）。
- 实测：本机墓碑区 9 条里有 2 条正是这类（`E:\test\doresearch` 的两个微信 DM），升级后会在「清理」页签显示为待清理，可一键重试删除。

**设置卡新增面板常驻 Star 快车道（求星不打扰）。**

- 插件设置卡抽屉底部一行：GitHub 单色图标 + `drscrewdriver/dsh-manage-session` 链接（新标签页打开）｜ 一句求星话术 ｜ `★ 留颗 Star` 钮。
- 点钮写入 `localStorage dsh.star.manage-session.dismissed=1`：只收话术与按钮，**仓库链接常驻**；刷新/升级都不复活话术。
- 话术 10 语随宿主 `documentElement.lang` 前缀切换；无弹窗、无浮层、无 toast。
- 行组件由 `_tools/star-row` 单源生成（`sync.mjs --check` 防漂移），本包 `src/client/star-row-copy.ts` 只是生成副本。
- 新增 `tests/star-row.spec.ts` 固化四条行为契约：渲染/链接属性（`target=_blank rel=noreferrer`）/10 语切换与英文回落/点钮后只收话术、刷新后只剩链接。

## 2.0.20

**清理命令改为绝对路径自适应拼接：不再写死 `node_modules/...`，也不必先 cd 到 profile。**

- 宿主侧 `session-tombstones` 新增返回 `scriptPath`：由本包 `lib/index.js` 位置推导 `../scripts/session-purge.mjs`（绝对路径）。
- 面板按返回路径拼命令；路径含空格时自动加双引号（Windows/macOS 都能直接粘）。老宿主没这字段时回退到相对路径。
- 文案从「到 profile 目录执行」改为「再直接执行；以下为当前安装路径」。

## 2.0.19

**清理页签的命令表：逐条标清「只读 / 写入·可还原 / 破坏性」并配一句说明。**

- 不再一个 `pre` 块堆 5 条命令（用户反馈：看不出哪条是查看、哪条是删除）。每条命令一行：**分类徽标 + 命令 + 说明 + 单条复制**。
- 分类：`list` / `tombstones` / `ledger` = **只读**（不改任何文件）；`trash` / `compact` / `restore` = **写入·可还原**；`purge --batch --yes` = **破坏性**（不可恢复）。
- 顶部补一句图例：只读 = 不改任何文件；写入·可还原 = 搬回收站 / 压缩归档 / 还原；破坏性 = 不可恢复。保留「复制全部」。

## 2.0.18

**清理区改成页签：从管理台底部挪到「体检」旁的后台标签。**

- 面板变为三页签：**管理 / 体检 / 清理**；`historyFiles=false` 时隐藏清理页签，`healthCheck=false` 时隐藏体检页签。
- 清理页签内容：待清理清单（只列没删干净的）+ 重试删除 / 撤销墓碑 + 5 条确定性命令一键复制 + 台账路径，并提示先完全退出 DSH。
- 实现抽成独立组件 `cleanup-panel.tsx`（自带样式）：切页签不受管理台卸载影响；管理台恢复为纯会话视图。

## 2.0.17

**管理台新增「清理区」：待清理可见、可处置，删除命令在界面里就能拿到。**

- 面板底部新增「清理区」：`session-tombstones` 只拉**没删干净的**（`pending-cleanup` / 墓碑失效），逐行显示 uuid / 原因 / 状态。
- 行内两个动作：**重试删除**（复用 purge：先归档 → detach → 删盘 → 后置校验）与**撤销墓碑**（仅实体已无时出现；host 侧会再校验一次）。
- 命令可复制：一键拷贝 `list / trash / compact / tombstones / ledger` 五条确定性清理命令（提示先完全退出 DSH、在 profile 目录执行），台账路径也直接展示。
- 新方法：`session-tombstones`（只读）与 `session-tombstone-forget`（写，实体仍在则拒绝），随 `historyFiles` 子域开关控制。

## 2.0.16

**README 单一源重构（10 语言）+ 工作区搜索前缀 + archive 关键词兜底。**

- README 改为单一源生成：`docs/readme/i18n.mjs`（文案）+ `scripts/gen-readme.mjs`（骨架）→ `README.md` 与 `README.en/ja/ko/fr/de/it/ru/es/pt.md`；新增 `scripts/check-readme.mjs` 门禁（版本一致、H2 同构、archive 关键词、链接可达、files 白名单），已挂进 `prepublishOnly`。
- 新增「工作区搜索」前缀：搜索框支持 `工作区:` / `workspace:`（半角/全角冒号均可），只比 cwd；其余输入仍按标题/路径子串。
- `description` / `keywords` / `dsh.plugin.json` 描述统一改写：显式含 archive / 已归档 / 回收站 / restore 等词，做 dshmarket 与 npm 搜索位兜底（不改包名、不发 alias 包）。
- **墓碑落盘 + 冷复用探针**：删除结果写进 `~/.dsh-manage-session-index/retired-tombstones.jsonl`（带 createdAt/cwd/state）——`deleted` 跨重启隐藏；同 id 但身份不同→ 判为新会话，自动撤墓碑放行。
- **删后置校验**：只有“真删干净”才记 `deleted`；目录/缓存仍在则记 `pending-cleanup`，**不隐藏**，在面板提示「N 个没删干净，已留在墓碑区」。
- **墓碑区可清理**：脚本新增 `tombstones`（只看没删干净的）与 `forget`（只允许实体已无的条目）；`trash` 成功与 `restore` 会自动撤销对应墓碑，避免把真实会话继续隐藏。

## 2.0.15

**确定性清理脚本（回收站版，修「删了文件仍留 uuid」的幽灵行）。**

- 新增 `scripts/session-purge.mjs`：宿主关闭后运行，**永不直接 rm 会话数据** —— `list`（只读分类：`orphan-id` / `empty-session` / `untitled-session` / `encoded-id` / `ok`）→ `archive`（写归档集合并复核）→ `trash`（会话目录 + 投影缓存整段搬进 `~/.dsh/trash/manage-session/<batch>/`，含 `manifest.json`，再摘掉记账里的 uuid）→ `compact`（按周期 day/week/month 把到期批次**合并重压**成 `archive/<周期>.tar.zst`，并把可直接恢复的散目录清空）→ `restore`（从回收站或归档原样搬回）→ `ledger`（append-only 台账：uuid / cwd / 字节数 / sha256）。
- 顺序固定「先归档 → 复核 → 搬文件 → 摘记账」，任一步失败都停在可重试状态；`purge` 只用于摘除无实体的幽灵编号，永久销毁批次需 `purge --batch <名> --yes`。
- **删除机制修正（该清理的清理不掉）**：面板内的「删除」现在**先归档再删**；活跃会话（开着的 tab / 正在跑回合）被宿主拒绝时自动带 `stopActivity: true` 重试；删盘前先 `flush` + `detachEntered` 把本进程的活会话剥掉（否则目录没了、`sessions.list()` 还在，面板就留一条活跃未命名孤儿）；删成功即记进程内墓碑，catalog 立刻不再列出。
- **逐条失败可见**：归档/删除返回 `failures` / `archiveFailures`，管理台不再只报成功数（之前全部失败时看起来像“点了没反应”）。
- 宿主进程在跑即拒绝 trash/compact/restore（`--allow-running` 可显式跳过）；只允许搬运 `<dshHome>/sessions/<workspace>/<session>/` 的直接子项。
- 会话 id ↔ 目录名双向编码（`~XXXX`）：`im:` 虚拟会话同样可列出、归档进回收站、原样还原。
- 实测本机 251 会话：`orphan-id=0`、`empty-session=3`、`encoded-id=6`、`ok=242` —— 「未命名」不是删除残留：3 条是真空会话（0 条消息、无 `session/title`），6 条是编码名会话。

## 2.0.14

**管理台交互三修（用户反馈）。**

- **批量操作条不再被浮动控件挡住**：条从「贴底通栏 + 按钮被推到最右」改为「左下浮起卡片」——
  `batchInfo` 不再拉伸（`flex:0 1 auto`），按钮紧跟「已选 N」左侧排布，整条上提 10px 并加边框/阴影，
  与右下角的视图切换按钮（分段/卡片/折叠）彻底错开。
- **双击才跳转，单击只选中（防误触）**：行点击不再直接打开会话——单击只给卡片加选中高亮，
  双击（或键盘 Enter / 空格）才打开；鼠标滑一下就被人抛出管理台的问题就此消失。真正打开时先
  `layout.selectPanel(null)` 退页、再在下一帧交给 `uiWorkspace.openSession`，避开宿主「先切会话、
  最后才撤页」造成的首次点击无效。
- **跳转容错（不再异常跳出）**：导航服务缺席 / 会话已删 / 服务抛错都不再是静默无效或白屏——
  统一转成一条就地错误带（`manage.open.failed`：打不开会话「{id}」：原因），可手动关闭；
  面板、勾选与滚动位置全保留。对话框形态下导航成功即关面板，失败则留在面板里提示。

## 2.0.13

**首屏秒回 + 标题分帧流式补齐。**

- `session-catalog` 不再调用 `sessionQuery.readTitleSnapshots`（它的契约是「解压整份日志再
  fold 末标题」，实测 252 个会话 858 MB / 12.4 s）。标题改走三级零 I/O 解析：活跃会话实时
  投影 → `sessionProjectionCache` 的 checkpoint 快照 → 逐条缓存文件；三级都未命中才落
  `pending`。本机实测：243/252 首屏即出标题（三服务全缺席、只走缓存文件兜底时 373 ms），
  `pending` 仅 9 条。
- 新增 fenced 方法 **`session-catalog-stream`**（`text/event-stream`，仍只收 POST）：对
  `pending` 会话按 DRS 范式**分帧**读日志 —— 首窗 256 KB 起 × 只解压到出现
  `session/title` 的帧为止，逐帧 `await`（线程池）且每 8 帧让路，窗口 ×4 扩张至 8 MB /
  32 帧 / 8 s 预算。本机实测补全 5/9 条，共读 558 KB、35 帧，26 ms；最终覆盖 248/252
  （剩下 4 条确实没有 `session/title` 事件）。
- 新增 `titleSource` 字段：`live` / `cache` / `pending` / `none`。旧客户端忽略即可，旧字段
  全保留。
- 可中止：面板关闭 / 客户端 abort → `req|res.close` 触发 `AbortController`，宿主立刻停读
  （日志留下 `aborted after N frames`）。
- 进程内标题 memo（5 min TTL，`live` 不入 memo，`none` 负结论入 memo）；清理成功后按 id 失效，
  归档/取消归档后全量失效。
- 顺手修：`runtime.sessionQuery` 改惰性 getter（服务晚挂载时不再永久 `undefined`）。
- 新增单测：`frame-title` / `catalog-title-source` / `catalog-stream`（vitest）与
  `client-sse`（node，纯函数级解析 + 假 fetch 的跨块拼接）。

## 2.0.0

- i18n: add Portuguese (pt-BR) locale — runtime dictionary, package metadata and README/INSTALL/CHANGELOG mirrors.

**重定位：纯会话管理台。** 搜索/索引子域整体拆回 `dsh-search-index`，本包不再自建索引、
不再依赖 DRS（`dsh-reference-session-collector`）。

### 破坏性变化

- 删除搜索子域：`/manage-session-search/api` 路由、FTS5 索引引擎/水位同步/重建/快照、
  DRS 语料源、搜索面板与搜索设置卡、搜索入口与搜索页全部移除。
- 依赖：移除 `dsh-reference-session-collector`（dependencies + pluginDependencies）与
  `better-sqlite3`（optional）。
- 设置：命名空间只剩 `manage-session`；字段删 `search` / `defaultMode` / `autoSync` /
  `syncIntervalMs` / `archiveKeep` / `indexDir` / `corpusSource` / `drsBaseUrl`。
- 新方法 `session-catalog`：管理台语料改由宿主 `sessionQuery` + 官方归档集合现场拼装
  （活跃/归档同表，归档标记 = 归档集合成员）。
- `session-health-status` 的 switches 增补 `directDelete`（会话菜单删除行的探针面）。

### 入口位次

- 顶栏工具行（`sidebar.panellist` + `main`）→ 单枚面板行 order 6，落在「插件」之后、
  「更多」之前，点击在主栏整页打开；无该槽位 → 回落底栏对话框。
- 席位能力用 `inject` 探测（不依赖 `specDynamic`，避免服务面不暴露/装载序问题）。

### 配套

- 字典：`manage-locales.ts` 只保留管理台键集（9 语，含 star.on/star.off）。
- 文档：README 四语重写；INSTALL 命令不变；兼容句仍由 `scripts/sync-hosts.mjs` 单源生成。

## 1.0.1 / 1.0.0

独立包首发（由 `dsh-session-steward` 0.5.7 复制改名而来），当时仍为合并包（含搜索子域）。
