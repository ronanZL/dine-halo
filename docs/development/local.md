# 本地工程与 Orca 工作树

[启动与演示](../../README.md) · [验收](../specs/m1.md) · [协作规范](ai-workflow.md)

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
- `pnpm test` 先构建共享包，随后运行 Vitest。单独运行前先 `pnpm shared`，再用 `pnpm --filter @dinehalo/pricing test` 或 `pnpm --filter @dinehalo/store-core test`。Playwright 使用已安装的 Edge，`pnpm test:e2e` 先构建，再启动编译后的 Store Core和 Vite preview。提交前在根执行 `pnpm check`。
- `GET /api/health` 探测 Worker，`GET /api/state` 读取一致快照，`POST /api/commands` 接受 contracts 中的严格联合类型，`/api/events` 仅通知刷新。Store Core 返回查询投影。400 检查输入，409 按业务错误码核对状态，500 查看失败审计，503 或回执丢失须用原命令核对。命令 ID 同时关联终端和参数，重试保留全部字段。未经校验的格式错误只进入请求诊断。
- 新功能先查规则、明确成功和故障场景，再加测试与契约。交易测试用真实 SQLite，至少检验重试、同号异参、并发、部分写入与恢复。UI 跑真实链路，原型 smoke 不能替代正式验收。

## 迁移与恢复

在 apps/store-core/src/platform/migrations 追加按序编号的 Kysely 迁移，注册到 database.ts，更新 schema.ts。已发布迁移不可覆盖。启动先执行 Migrator，版本在 kysely_migration。演示播种单独事务，只针对无门店记录的库。重复启动不改菜单或交易。

首次只有 001_local。后续发布先停写并做一致性备份，验证空库、上一版本带数据升级、失败中断、重复启动和历史金额。禁止直接复制开放写入的 WAL 主文件作备份。升级失败先停写，核对迁移状态并用副本验证恢复。新交易产生后禁止回滚覆盖，需单独补偿或前向修复。M1 没有自动备份和降级工具。

Windows 开发监听限于 Store Core 的 src，避免依赖变化打断首次初始化。数据库启动在同一 SQLite 连接用 BEGIN IMMEDIATE 包住整个 Migrator 调用，确保建表和版本登记一起提交。不能在迁移内部另开事务或执行要求事务外运行的指令。即使进程退出，未提交的结构变化也应丢弃。回归测试在版本登记处注入失败，验证没有残留业务表且可再次启动。

## 历史交互原型

浏览器直接打开 prototypes/terminal/index.html，按[原型指南](../product/terminal-interaction.md)试用。根目录运行 `node prototypes/terminal/smoke.cjs`，厨房和营业管理对应 `node prototypes/kitchen/smoke.cjs`、`node prototypes/operations/smoke.cjs`。使用 Edge 与 Playwright Core，必要时用 PLAYWRIGHT_CORE 指向本地模块。原型不接入 Store Core，刷新重置。

## 新会话提示词

> 请在当前 Orca 工作树核对 Git 根目录、分支、状态、工作树及最近提交。先读 AGENTS.md、README.md、docs/project-status.md、目标应用说明及相关 ADR 与规格。说明现状、风险和验收计划，随后在本树完成本次目标〔填写目标〕。优先补故障测试，运行 pnpm check 并同步规格和项目状态。只提交本次验证过的改动，不推送、不合并、不触碰其他工作树。
