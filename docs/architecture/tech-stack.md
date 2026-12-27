# DineHalo 技术选型 · 首店基线

2026-12-27 · [整体架构](system-design.md) · [项目入口](../../README.md)

具体技术选型 Q1–Q9 已确认，见[ADR 0001](../decisions/0001-engineering-baseline.md)。以下试验版本保留用于复现。正式工程采用 [领域与交付决策](../decisions/0002-domain-and-delivery.md)，另设 domain-primitives。

## 技术组合

设备和软件名称遵循[项目术语表](system-design.md#项目术语)。客户安装与进程设计见[门店交付规划](../product/store-operations.md#客户安装与运行)。

| 位置 | 首选 | 约束与验收 |
| --- | --- | --- |
| 工程 | pnpm workspace、TypeScript strict、ESM、ESLint、Prettier | 单锁文件，按包检查依赖方向。禁止前端导入数据库和硬件适配器 |
| 两端后端 | Node.js 26 LTS、Fastify 5、TypeBox、OpenAPI | 路由只处理身份、请求、响应，应用服务负责业务与事务。金额按美分，外部标识按字符串。关键输入禁止静默类型转换 |
| 门店数据库 | SQLite、better-sqlite3、Kysely | 门店主机本地文件，WAL、外键、FULL，短写事务。Store Core 进程内由独立 Worker 线程串行运行完整数据库用例，支付和打印 I/O 不跨事务。长报表另测 |
| 云数据库 | PostgreSQL 18 维护版本、pg、Kysely | 分开连接、表映射、迁移和集成测试。共享计价、校验和 API 契约。门店单机锁不能代替云端租户隔离 |
| 数据迁移 | Kysely Migrator，两个迁移目录 | 空库、已发版本、故障中断都做恢复演练。迁移前一致性备份，写入新业务后禁止简单恢复旧快照 |
| 收银终端 | React、Vite、React Router、TanStack Query、少量 Zustand | 服务端事实以 API 为准。本地只存布局、草稿、未决命令标识。断线重连按版本刷新。中文英文从首版分离 |
| 桌面与服务 | Electron、WinSW、独立 Node.js 运行时 | 规划由 Electron 与浏览器共用收银终端页面，Store Core 作为 Windows 服务访问 SQLite 和外设。验证无登录启动、关窗口、服务账户打印、升级回退。必要时用 .NET 桥接 |
| UI | Tailwind CSS、Radix Primitives、业务组件 | POS 和 KDS 优先触摸、键盘与高对比度。管理端报表按需引入 TanStack Table。自营网页先用独立 Vite 应用，公开菜单的搜索引擎收录需求明确后评估预渲染 |
| 通信和任务 | HTTP、WebSocket、数据库 Inbox / Outbox | 命令持久化去重。通知可丢失，必须能按序补齐。同步按租户、门店、实例代次和连续序号确认。打印结果未知先人工核对 |
| 工具与运维 | Pino、Vitest、Playwright、Windows CI | 审计和诊断分开。CI 在真实 Windows runner 测原生模块和打包，云端在 PostgreSQL 实例测租户边界及事务 |
| AI | 云端模型适配器、结构化工具、固定回放样本 | 菜单导入先生成草稿，确定性试算，人工发布。无模型时基础交易继续。MCP 在渠道层，模型无数据库凭证 |

M1 包括 store-core、pos、contracts、pricing 和 domain-primitives。Store Core 把一次完整命令交给数据库 Worker。Worker 内重新验证前置条件，提交订单、任务、审计和结果后再通知客户端。Worker 崩溃后按命令号查原结果，严禁回调中执行真实扣款。

## Windows x64 兼容性试验

默认环境 Node 22.19.0，内置 SQLite 3.50.4。临时目录使用 Node 26.15.1、Fastify 5.12.10、TypeBox 1.4.12、Kysely 0.29.10、better-sqlite3 13.2.0。两个候选驱动实际返回 SQLite 3.54.1。

[试验脚本](probes/sqlite.mjs)复制到临时目录，在 Node 26.15.1 下运行。每次新建独立临时库，路径在标准输出，保留供检查。

```powershell
npm.cmd install --no-save fastify@5.12.10 typebox@1.4.12 kysely@0.29.10 better-sqlite3@13.2.0
node sqlite.mjs
node sqlite.mjs --native
```

- 默认驱动通过。负金额返回 400，故意抛错后无残留订单，12 个相同请求均响应成功，只有一条 2740 美分的记录。
- 内置 node:sqlite 的 DatabaseSync 直接传给这个版本的默认 SqliteDialect 时，参数绑定报 Unknown named parameter '0'。该结果仅限此组合，专用适配器可重新评估。
- 测试采用 Fastify inject 和单连接。没有验证多进程、突然断电、设备回执、真实跨终端并发或大数据量。唯一约束演示不能代替生产命令去重，生产还需校验同号不同内容并返回已保存的业务结果。

## 版本与资料

- [Node 发布线](https://nodejs.org/en/about/previous-releases)和 [SQLite 内置接口](https://nodejs.org/api/sqlite.html)
- [SQLite WAL 限制和已修复的 WAL-reset 问题](https://sqlite.org/wal.html)。发版时检查实际驱动 SQLite 版本及修复情况，不能由 Node 版本推断第三方驱动的引擎版本。
- [Fastify 类型提供器](https://fastify.dev/docs/latest/Reference/Type-Providers/)、[Kysely](https://www.kysely.dev/)、[PostgreSQL 维护周期](https://www.postgresql.org/support/versioning/)
- [WinSW](https://github.com/Winsw/winsw)、[Electron 原生模块 ABI](https://www.electronjs.org/docs/latest/tutorial/using-native-node-modules)
