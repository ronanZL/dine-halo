# Store Core

- 从 src/server.ts 的 HTTP 边界、platform/worker.ts 的串行队列、platform/commands.ts 的事务及 dispatch.ts 的用例分派读起。请求必须经 TypeBox 严格校验。演示身份只适合本机。
- 一个命令只在 Worker 内持有一个 Kysely 事务。模块间走 index.ts，内部不自行提交。同步设备调用不得进入事务。查询投影见 queries.ts。
- 保持同号异参、旧版本重放、失败审计及部分写入回滚测试。新增嵌套命令字段时更新指纹规范化与测试。变更库结构追加迁移，遵守[迁移流程](../../docs/development/local.md)。
- 在根运行 `pnpm shared`、`pnpm --filter @dinehalo/store-core test`，再运行完整检查。严禁拿开发库做故障注入。
