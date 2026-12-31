# 本地工程与 Orca 工作树

[启动与演示](../../README.md) · [验收](../specs/m1.md) · [协作规范](ai-workflow.md)

## M5 营业试用

[同源网页与营业试用](m5-accounts.md)使用 DINEHALO_ENV=store。独立账号模式使用 identity。另见[离线部署](m5-deployment.md)。M6 从 018_identity 经 019_kitchen 升级至 020_dispatch，原 M4 交易开发库与 M5 身份试用库分离。首次升级前停服备份，保管匹配的身份与联系方式密钥。不得把开发库用于故障注入。

## M7 升级与复跑

[M8.1 高风险现金与迁移验证](../specs/m8-1.md)已完成 L3，连续普通子阶段数 0。

当前版本迁移至 027_online。021_payments 后依次新增 022_shifts、023_sources、024_cloud、025_ops、026_shift_policy（新店开班约束与旧店兼容）和 027_online（网页接单默认暂停、履约确认进度及开关回执）。[门店与恢复](m8-m13-manual.md) · [本机 PostgreSQL](m9-cloud.md) · [批次验证](m8-m13-plan.md)。首次升级前停服，一致备份门店库及配套身份和联系方式密钥。迁移登记和导入同一事务，失败回滚后修复重试。旧现金流水按原命令和分配建立索引，历史封存不重算，升级不生成渠道任务。无自动降级，产生新交易后不可用旧库覆盖。

按[模拟门店操作指南](m7-manual.md)使用隔离环境，切勿把普通库和模拟库互换。运行时产物仅限本工作树。复跑用 `pnpm shared`、`pnpm --filter @dinehalo/store-core exec vitest run test/m7`、`pnpm build`、`pnpm exec playwright test m7-payment.spec.ts --output=.local/test/m7-edge`。批次交付按[验证记录](m7-plan.md)运行全量。

## M6 升级与复跑

按[厨房岗位与旧任务核实](m6-identity.md)升级并刷新终端。核对原员工、配对、未结单、已付未取、改退、封存和旧回执。升级登记失败须回滚后向前重试，不支持自动降级。新交易产生后不得覆盖旧库。按原准备步骤复跑 M4、M5，M6 新增独立配对厨房屏和升级副本，使用根目录 pnpm check 全量验证。

按[厨房操作指南](m6-kitchen.md)配置虚构档口。营业模式下，原 M5 取餐用例先完成制作并逐项核对，日结遇到改退时经理核对最新清单。禁止删减旧交易、权限和封存断言。专项可在构建后执行 `pnpm exec playwright test m62-config.spec.ts m63-board.spec.ts m65-pack.spec.ts m54-lock.spec.ts --output=.local/test/m6-ui`。模拟晚市通过 `pnpm exec node tooling/m5/dinner.mjs` 复核进程中断前后的制作及收据。两轮 L2 和合流 L3 的证据、未测范围和计数见[批次记录](m6-plan.md)。

## M4 及后续版本的回归

在当前工作树激活工具链、安装依赖后从根目录执行。切勿使用真实门店库。按[分级验证](ai-workflow.md#分级验证)选择命令，不必逐行运行。

| 命令 | 范围 |
| --- | --- |
| `pnpm shared` 后执行 `pnpm exec vitest run packages/contracts/test` | L1 示例。共享包产物已是当前版本时可直接跑相关文件。浏览器专项先确认应用已构建。 |
| `pnpm check:integration` | L2。类型、规范、边界、格式、Node 检查、全部 Vitest、应用构建、四档晚市及账号和 PIN 专项、进程恢复。结果在 `.local/test/integration`。另补受影响的其他场景。 |
| `pnpm test:m4` | 构建本树应用，运行四档晚市、合桌重启、英文触控、零元账、样单隔离和回执重试，再运行进程中断恢复。结果目录为 `.local/test/m4-smoke-results`，保留全检截图。 |
| `node --test tooling/m4-evidence.test.mjs` | 校验规格、试用记录、证据表的 90 个编号唯一且一致，检查引用文件。只检查索引，不执行交易用例。 |
| `pnpm check` | 类型、规范、边界、格式、场景索引、全部 Vitest、构建、四档 Playwright、[进程恢复](m4-recovery.md)及 M5 离线换机、双端日结中断演练。 |
| `node tooling/m5/restore.mjs` | 先构建共享包。使用独立虚构样本，验证原号核实、批准重放、匹配密钥离线恢复、旧配对失效及备份后的付款缺口。 |
| `node tooling/m5/dinner.mjs` | 先运行 pnpm build。两台虚构终端按 L06 交易，分别在日结执行前和成功回执送达前强退主机，重启核对批次、金额、任务和唯一审计。与上一项均纳入 L3。 |

L2、L3 由 [check.mjs](../../tooling/check.mjs) 在本次运行内构建一次共享包，检查通过后仅构建应用。失败立即停止，日志中 `[timing]` 给出每步及总秒数。独立命令仍自行准备构建。Playwright 默认使用可用逻辑处理器数的一半向下取整，最少 1、最多 4 个进程。

Playwright 会重建默认结果目录，重复定位时指定独立目录。例如在构建后执行 `pnpm exec playwright test dinner.spec.ts -g E01 --project=1280 --workers=1 --repeat-each=3 --output=.tools/m4-retest`。串行定位后按原级别复跑。诊断记录、数据库和密钥留在本机。

## 工作树与启动

[项目术语](../architecture/system-design.md#项目术语)中的门店主机是物理设备。M1 在同一台开发电脑上运行门店核心服务和浏览器收银终端。[客户安装与运行](../product/store-operations.md#客户安装与运行)另述 Windows 服务和 Electron 的交付规划。

`pnpm dev` 先构建共享包，再并行启动两个开发任务。Store Core 由 Node.js 监听源码变化并运行，默认监听 4310。Vite 在 5173 提供收银终端页面，将 HTTP 和 WebSocket 的 `/api` 请求代理给 Store Core。浏览器执行 React。pnpm、源码监听器和 Vite 都属于开发工具。数据库 Worker 在 Store Core 进程内运行，无单独的 SQLite 服务。

每个会话开始在当前目录核对以下结果。核对主仓库归属时可再用 `git rev-parse --git-common-dir`。Orca 分支可能带用户名。发现错误项目或主工作树时停止写入。一个会话沿用一个短期功能分支。

```powershell
git rev-parse --show-toplevel
git branch --show-current
git status --short --branch
git worktree list
git log -5 --oneline
```

在工作树根执行 README 的 PowerShell 命令。Windows x64 的 activate.ps1 通过现有 npm 将指定 node-win-x64 和 pnpm 解包到本树 .tools，只修改当前 shell 的 PATH。每次进入新终端先核实 `node -v` 与 `pnpm -v`。不改全局版本或系统执行策略。若脚本被禁，可在当前 PowerShell 手动执行等效步骤。

```powershell
npm.cmd install --prefix .tools --no-audit --no-fund --ignore-scripts node-win-x64@26.15.1 pnpm@10.34.10
$env:Path="$(Resolve-Path .tools/node_modules/node-win-x64/bin);$(Resolve-Path .tools/node_modules/.bin);$env:Path"
pnpm.cmd install --frozen-lockfile
pnpm.cmd dev
```

better-sqlite3 13.2.0 随包提供 Windows x64 预编译件。工作区跳过 pnpm 推断的额外 node-gyp 编译，真实加载由集成测试验证。升级原生依赖需重新验证目标平台。pnpm 共享内容存储，各树分别安装 node_modules 和生成 dist。修改共享包后运行 `pnpm shared` 并重启受影响应用。

| 资源 | 隔离与排错 |
| --- | --- |
| 默认开发 | .local/dev/store.sqlite，.local/dev/logs/store.log。Store Core 与 Vite 分别使用 STORE_PORT、POS_PORT，启动时校验，环境变量优先于根 .env |
| 独立演示 | DINEHALO_ENV=demo 使用 .local/demo 和独立 logs 子目录。停服执行 pnpm demo:reset 会为下次启动选择新文件，旧文件保留。请换独立端口或新标签页，避免沿用旧的未决命令 |
| 自动化 | .local/test 每个用例独立目录，HTTP 测试用 inject 或端口 0。Playwright 由系统选择回环端口，截图与失败跟踪在 test-results |
| 端口占用 | 修改本会话两个端口，保持 Vite 代理目标与 Store Core 端口一致。不得直接终止占用端口的其他服务 |

## 代码路径与验收

- `pnpm typecheck` 校验两端及测试，`pnpm lint` 检查应用、包和工具，`pnpm boundaries` 通过 TypeScript AST 检查源码导入方向。领域仅可依赖自身和基础类型，公共包不可反向导入应用。跨业务模块仅使用公开入口。复杂用例拆分 domain、use-cases、queries 和 infrastructure，简单模块按需建文件。
- `pnpm format` / `pnpm format:check` 负责工程源码与配置，保留原型和历史文档的排版。依赖变更使用固定版本并检查锁文件。审查 `git diff --cached` 和 `git diff --cached --check`，小步本地提交，不提交运行数据。
- `pnpm test` 先构建共享包，随后运行 Vitest。单独运行前先 `pnpm shared`，再用 `pnpm --filter @dinehalo/pricing test` 或 `pnpm --filter @dinehalo/store-core test`。Playwright 使用已安装的 Edge，`pnpm test:e2e` 先构建，再启动编译后的 Store Core 和 Vite preview。交接前按风险核对验证级别。
- `GET /api/health` 探测 Worker，`GET /api/state` 读取一致快照，`POST /api/commands` 接受 contracts 中的严格联合类型，`/api/events` 仅通知刷新。Store Core 返回查询投影。400 检查输入，409 按业务错误码核对状态，500 查看失败审计，503 或回执丢失须用原命令核对。命令 ID 同时关联终端和参数，重试保留全部字段。未经校验的格式错误只进入请求诊断。
- 新功能先查规则、明确成功和故障场景，再加测试与契约。交易测试用真实 SQLite，至少检验重试、同号异参、并发、部分写入与恢复。UI 跑真实链路，原型 smoke 不能替代正式验收。

### 复跑 M2.7

激活工具链后运行以下命令。使用本工作树的临时数据库和回环端口，保留现有开发库。

```powershell
pnpm shared
pnpm --filter @dinehalo/store-core test
pnpm build
pnpm exec playwright test -g "M2.7"
```

`holds.test.ts` 覆盖 H1–H5。`terminals.spec.ts` 用两个标签页验证暂缓、换端、刷新追加、全选、过期确认和回执丢失后重试。第二端的测试时钟调到暂缓开始后 7 分钟，用于核对等待提示。四档截图在 `test-results`，查看 `floor.png`、`held.png`、`fire.png`。完整回归运行 `pnpm check`。

### 复跑 M2.6

在当前工作树根激活工具链后运行 `pnpm check`，会重新构建共享包和应用，并运行全部测试。只复查升级或双端冲突时可分别使用下面的专项命令。测试在本树 `.local/test` 创建虚构数据库，Edge 使用独立回环端口，无须启动 `pnpm dev` 或重置现有试用库。

```powershell
pnpm shared
pnpm exec vitest run apps/store-core/test/upgrade.test.ts apps/store-core/test/portions.test.ts apps/store-core/test/batches.test.ts
pnpm build
pnpm exec playwright test terminals.spec.ts
```

`upgrade.test.ts` 固定 001 样本，比较升级前后原始记录，在同库跑场景 1、2 并核对旧成功回执。`terminals.spec.ts` 暂缓第二个终端的真实请求，等第一端改汤成功后才让旧版本换饭请求到达服务。预期返回 409，关闭冲突提示后重新核对并只换饭。四档截图在 `test-results`，重点看 `conflict.png`。全量测试另有 `mixed.png`、`approve.png`、`return.png`、`tickets.png`、`history.png` 等。后续 Playwright 运行会替换该目录的产物。

## 迁移与恢复

在 apps/store-core/src/platform/migrations 追加按序编号的 Kysely 迁移，注册到 database.ts，更新 schema.ts。已发布迁移不可覆盖。启动先执行 Migrator，版本在 kysely_migration。演示播种单独事务，只针对无门店记录的库。重复启动不改菜单或交易。

首次只有 001_local。后续发布先停写并做一致性备份，验证空库、上一版本带数据升级、失败中断、重复启动和历史金额。禁止直接复制开放写入的 WAL 主文件作备份。升级失败先停写，核对迁移状态并用副本验证恢复。新交易产生后禁止回滚覆盖，需单独补偿或前向修复。M1 没有自动备份和降级工具。

Windows 开发监听限于 Store Core 的 src，避免依赖变化打断首次初始化。数据库启动在同一 SQLite 连接用 BEGIN IMMEDIATE 包住整个 Migrator 调用，确保建表和版本登记一起提交。不能在迁移内部另开事务或执行要求事务外运行的指令。即使进程退出，未提交的结构变化也应丢弃。回归测试在版本登记处注入失败，验证没有残留业务表且可再次启动。

### M3.5 基础快单升级

在 006_menu 后追加 `007_quick`，新增 quick_sessions 与会话、营业日关联和批次内唯一取餐号。保留历史会话、桌台、价格、回执与封存报表，旧单无取餐号。升级前核对待查命令、停服并备份一致副本。升级后重启本树 Store Core，所有终端加载匹配的新版本。若多个演示端口共用前端构建目录，分别检查各端口的 `/api/state` 是否返回 `capabilities.quickOrders: true`。仅替换静态页面可能令旧服务拒绝快单。保留原库和端口，按升级流程同步更新对应服务，刷新终端后复核。迁移失败回滚后查因再向前重试，禁止旧版直接使用新库。

M3.6 在此基础上追加 `008_pickup`。核对 `/api/state` 同时返回 `capabilities.pickup` 和 `capabilities.quickOrders` 为 true。旧库活动快单保留号码，仅已送厨的活动 To Go 立即进入取餐台。升级前的已付单没有交付证据，保留原状。试用步骤见[取餐核验](m3-6-review.md)。单独复跑用 `pnpm shared`、`pnpm exec vitest run apps/store-core/test/pickup.test.ts`、`pnpm build`、`pnpm exec playwright test pickup.spec`。

按[M3.5 手动核验](m3-5-review.md)试用。运行 `pnpm shared` 和 `pnpm exec vitest run apps/store-core/test/quick.test.ts apps/store-core/test/m3-time.test.ts`。构建后用 `pnpm exec playwright test quick.spec` 检查四档 Edge。完整验证用 `pnpm check`。仅对独立临时库做故障注入。

### M3 菜单与逐位置扣还升级

从 005 追加 `006_menu`，创建菜单版本、草稿、临时覆盖与整套换菜关联。旧扣还映射到位置 0、周期 1。保留所有既有份号、暂缓时间、金额和厨房任务。库存沿用总量，新营业日期的首次开日才重置临时或每日模式。先核对未决命令、停服、一致备份，再启动本树 Store Core。升级后刷新所有终端。版本登记失败回滚，排除故障后向前重试。没有自动降级。新交易发生后禁止覆盖旧备份。

按[手动核验清单](m3-review.md)试用。激活工具链和安装依赖后运行 `pnpm shared`，再运行 `pnpm exec vitest run apps/store-core/test/m3 packages/pricing/test/menu`。仅在隔离的临时测试库注入故障。`pnpm test:e2e` 复跑 Edge 四档，`pnpm check` 复跑全套。

### M2.7 暂缓与叫起升级

从 004 追加 `005_holds`，仅给 portions 增加可空的 `held_at`。数据库约束只允许未送份保留时间。旧份默认空值，不从浏览器历史勾选推断暂缓。升级前核对未决命令，停服并做一致备份。升级后刷新全部收银终端，核对历史应收和原付款。迁移登记失败会回滚新增列，排除故障后重新启动。

`GET /api/state` 的 `heldAt` 由 Store Core 写入，`unsentCount` 包含暂缓份。普通 `send` 带入暂缓份会收到 `PORTION_HELD`，订单版本过期则先报 `VERSION_CONFLICT`。刷新核对后重新选择。叫起结果待查时用原命令重试，不要先恢复再送。

### M2.2 逐份改菜升级

`002_portions` 追加归属、每份送厨状态和原菜单配置。M1 的份默认全桌共享，已有制作任务的标为已送。保留原份号、成交快照、回执、任务和封存报表，不补发厨房任务。对 M1 草稿，菜单版本和已选配置按原税率重算的快照都匹配才保存原菜单。无法核实时保留原价，可改座、撤销或原样送出，禁止按新菜单改配。新加份直接保存加入时的完整商品和选项规则。

迁移只向前执行，不提供自动降级。升级前在本树停服并保留一致备份，先核对未决命令。升级时若登记版本失败，结构及数据同事务回滚，修复故障后重新启动。升级成功后切勿用 M1 程序继续写入新库。仅在升级后未产生新交易时可停服恢复升级前备份。

### M2.3 分批送厨升级

追加 `003_batches`。M1 和 M2.2 的已送订单各自只有一批，按原送厨命令号补记第 1 批和任务内容快照，保留原任务、份号、账单、日结和回执。升级不重发任务，也不追扣旧份。升级后可向未付单追加，下一批沿用原账单。首次初始化松庭小馆的可售份数时补入 D12，不覆盖已有菜单。演示每池 20 份，重启不补回。

升级前停服、备份并核对未决命令，升级后刷新旧浏览器页。新送厨命令带明确的 `portionIds`，仅已成功的旧请求可以按原命令号及原参数重放。不带份号的新请求会被拒绝。沿用上述向前迁移和恢复原则。

### M2.4、M2.5 改退与返还升级

追加 `004_adjustments`。为支持零应收账单撤销，在同一迁移事务中重建 checks、payments，保留原主键、外键、金额与状态。kitchen_tickets 通过原任务关联份号和批次，stock_returns 以原扣减份号为主键并关联撤销票。旧库不补发、不追扣。旧份无扣减记录时可退菜但不可申请返还，无法核实原菜单时只允许改座或撤销。升级前停服并保留一致备份，升级后刷新终端，不用旧程序写入。

Store Core 启动时读取 `DINEHALO_APPROVAL_MODE`，默认 `relaxed`，另支持 `tiered` 和 `strict`。未知值拒绝启动。演示员工为 Demo Lin，勾选审批使用固定演示经理 Demo Chen。只用于本机模拟，不校验真实身份。切换前先处理未决命令并重启服务。

- `editPortion` 按原菜单、原税率重新核价。已送改配和 `cancelPortion` 退菜须带 `reason`，必要时带 `approvedBy`。已送改座不发差异票。撤销已送份按最新配置减应收。
- 仅确认未制作时随退菜传入 `restock`，包含 `unprepared: true`、独立原因和批准人。任一校验失败会拒绝整笔操作。回执未知时按原命令号、原终端、原参数核对重试，勿另行加库存。
- 全退后可续点。曾经送厨的全退订单通过 `cancelSent` 撤销关桌，使用原因和经理批准。未送整单撤销和撤销空桌仍分别使用 `cancelDraft`、`cancelEmpty`。
- `GET /api/state` 的 tasks 保留原制作内容。tickets 只列差异票，按 taskId 关联原任务和原批次，按 commandId 关联审计。退菜票的 restock 为空表示未返还，返还时记录数量、原因和批准人。

## 历史交互原型

浏览器直接打开 prototypes/terminal/index.html，按[原型指南](../product/terminal-interaction.md)试用。根目录运行 `node prototypes/terminal/smoke.cjs`，厨房和营业管理对应 `node prototypes/kitchen/smoke.cjs`、`node prototypes/operations/smoke.cjs`。使用 Edge 与 Playwright Core，必要时用 PLAYWRIGHT_CORE 指向本地模块。原型不接入 Store Core，刷新重置。

## 新会话提示词

> 请在当前 Orca 工作树核对 Git 根目录、分支、状态、工作树及最近提交。先读 AGENTS.md、README.md、docs/project-status.md、目标应用说明及相关 ADR 与规格。说明现状、风险和验收计划，随后在本树完成本次目标〔填写目标〕。优先补故障测试，运行 pnpm check 并同步规格和项目状态。只提交本次验证过的改动，不推送、不合并、不触碰其他工作树。

## 预约联系方式

M3.6.1 追加 `009_contacts`，不反推旧单完整号码。升级前停服并备份一致副本。启动后确认 `/api/state` 的 capabilities.contacts 为 true，所有收银终端加载匹配版本。不得把升级后的库交给旧服务写入。

- Store Core 为每个库生成独立的同名 .contact-key 文件，例如 .local/dev/store.sqlite.contact-key。限制此目录访问，密钥须与数据库分开安全备份，均不可提交。恢复时停服，还原匹配的库和密钥，再重启。若密钥缺失、损坏或不匹配，服务禁用新号码录入与解密。不要重建密钥覆盖原件。遗失密钥且没有备份时无法找回完整号码。
- 在工作树 .env 或 Store Core 进程环境设置 CONTACT_RETENTION_DAYS，默认 30，可填 0 至 3650 的整数，修改后重启生效。按交付或撤销后经过的 24 小时天数计算。到期后的下一次服务请求清理在线库号码和对应尾号。0 表示立即到期。缩短期限会影响旧记录，删除无法撤销。
- 用 `pnpm shared`、`pnpm exec vitest run apps/store-core/test/contact.test.ts` 和构建后的 `pnpm exec playwright test pickup.spec` 复核。另见[处理边界](../decisions/0003-contact-data.md)与[试用步骤](m3-6-1-review.md)。

## 门店与终端设置

M3.7 追加 010_settings。先停服，保留升级前一致备份和匹配密钥，升级后查看 /api/state 的 settings[0]。尚未保存配置时版本为 0，沿用原门店和菜单。首次保存生成初始快照及新版本，之后由设置控制时区、营业窗口和税率覆盖。营业中的时区和切点到下一次开日才切换。版本恢复只恢复配置内容。退回旧程序须停服并恢复匹配的升级前备份，先核对升级后新增交易。

语言、菜名、日期和时间偏好保存在浏览器当前站点。标签页优先使用各自会话偏好，新页面默认读取该站点最后保存的偏好。更换端口或清除浏览器存储可能恢复默认。只使用虚构的门店资料和小型 Logo，配置历史从 M3.8 起按需读取。

### M3.8 升级与复跑

先停服，保留数据库的一致备份及匹配的联系方式密钥。用副本启动 Store Core，核对迁移表中的 011_quality 和 /api/state 的当前设置、历史订单及日结。旧营业日缺少精确记录时以 ≈ 标示。若首页提示「请重新分配商品税率」，按[核验清单](m3-8-review.md)处理后再试单。回退时停服并恢复升级前的匹配备份，先核对升级后新增交易。

日常 /api/state 仅含当前设置，GET /api/settings/history 返回 rows 和 logos，历史中的非空 logo 值为字典键。升级门店核心服务与收银终端后刷新页面。用 pnpm --filter @dinehalo/store-core test 复跑迁移及交易测试，再执行 pnpm check。故障注入仅用于临时测试库。

执行 pnpm check 复跑全量检查。专项先执行 pnpm build，再执行 pnpm exec vitest run packages/pricing/test/settings.test.ts apps/store-core/test/settings.test.ts 与 pnpm exec playwright test settings.spec。参见[手动核验](m3-7-review.md)。

### M4.0 升级与复跑

M4.1 在 `012_foundation` 后追加 `013_floor`，M4.2 追加 `014_service`，M4.3 追加 `015_groups`，M4.4 追加 `016_splits`。首次启动即执行结构升级。M4.5 沿用 016 迁移，在分账方案中增加可选分摊规则和逐份金额。M4.6 增加 `017_settlements`，保留旧整单流水及已存方案，新增按账收款流水与逐份金额。所有收银终端与 Store Core 一起升级，复跑[分别付现与重启核对](m4-settlements.md)。使用 `pnpm trial:m4` 创建[独立试用样单](m4-review.md)，按[恢复演练](m4-recovery.md)验证进程中断和备份恢复。M4.7 沿用 017，保留旧报表，使用[晚市试用清单](m4-closing.md)检查回执核实、清台、日结和同日重开。复跑[均分与分摊](m4-shares.md)确认旧方案可读且尾差重启不变。只对本工作树的虚构样本操作。

1. 先核实未决命令，停服，保留一致数据库备份与匹配的联系方式密钥。先在独立副本验证。升级前记录旧营业日、活动桌、订单号、已付金额、暂缓份和已付未取单。不要把库或密钥提交到仓库。
2. 启动 Store Core 后检查迁移登记至 017，核对旧日结未变、原交易可查、历史已付桌号仍可见。刷新收银终端。原已成功的旧命令重放仍返回旧回执，允许缺少新字段。新开桌必须填写人数。旧活动桌缺失人数时显示待补，可在点餐页更正。没有可靠来源的负责人、录入人和收款人留空。未指定负责人的桌可从「服务员交接」指定负责人。核对升级前已送任务、差异票、现金流水桌号及开桌人，切勿按当前操作人推断历史。升级不会自动合桌或拆分旧账。已送厨的活动堂食单沿用整桌一账。按[分账走查](m4-splits.md)核对保存、恢复和收款限制。继续按[合桌走查](m4-groups.md)核对腾桌、清台与旧回执重试。
3. 用测试样单验证送厨、改退、优惠、收现与日结。HTTP 快照中的 check.allocations 对应已送有效份，payment.allocations 合计等于净收。账单版本从 1 起，送厨追加、已送改退涉及应收、优惠、撤销和付款会更新。界面仍只提供整单现金结账。默认手动清台，收款后重启应保留待清台状态、等待起点与最后付款。选择「继续加菜」或确认离店后清台。切换自动模式仅影响此后结清的桌。
4. 若升级因历史金额、冻结明细、外键或迁移登记异常而中止，保留原文件，检查迁移版本与错误，禁止手改金额、删版本登记或强行跳过。核对一致备份和对应密钥再恢复，启动旧版须使用旧库副本。升级后产生新交易时不得直接覆盖回退。

自动化复跑使用独立临时库。根目录激活工具链后执行下列命令。

```powershell
pnpm shared
pnpm exec vitest run apps/store-core/test/m40 apps/store-core/test/m41 apps/store-core/test/m42 packages/pricing/test/allocation.test.ts
pnpm --filter @dinehalo/store-core test
pnpm check
```

[实施记录](m4-plan.md) · [验收场景 F05](../specs/m4-acceptance.md) · [桌图交互](m4-floor.md) · [转桌与交接](m4-service.md)
