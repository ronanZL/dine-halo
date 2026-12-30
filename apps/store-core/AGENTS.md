# 门店核心服务（Store Core）

本应用是运行在门店主机上的后端软件。门店服务器指部署角色，数据库 Worker 属于 Store Core 进程内的工作线程。参见[项目术语表](../../docs/architecture/system-design.md#项目术语)和[客户安装规划](../../docs/product/store-operations.md#客户安装与运行)。

- 从 src/server.ts 的 HTTP 边界、platform/worker.ts 的串行队列、platform/commands.ts 的事务及 dispatch.ts 的用例分派读起。请求必须经 TypeBox 严格校验。演示身份只适合本机。
- 一个命令只在 Worker 内持有一个 Kysely 事务。模块间走 index.ts，内部不自行提交。同步设备调用不得进入事务。查询投影见 queries.ts。
- 保持同号异参、旧版本重放、失败审计及部分写入回滚测试。新增嵌套命令字段时更新指纹规范化与测试。变更库结构追加迁移，遵守[迁移流程](../../docs/development/local.md)。
- 按[分级验证](../../docs/development/ai-workflow.md#分级验证)选取相关 Vitest。单跑前确认共享包已构建，整个服务可用 `pnpm --filter @dinehalo/store-core test`。高风险改动由主 Agent 统一执行 L3。严禁拿开发库做故障注入。
