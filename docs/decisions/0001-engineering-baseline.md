# ADR 0001 · DineHalo 首版工程基线

状态　已采纳 · 2026-12-27 · [整体架构](../architecture/system-design.md) · [兼容性试验](../architecture/tech-stack.md)

承接门店和云端两个模块化单体、Windows 门店主机离线营业、单人配合 AI 开发的约束。本记录对应具体技术选型一轮 Q1–Q9。

| 决策 | 采用方案 | 后续验证 |
| --- | --- | --- |
| Q1 A | Fastify，显式组装依赖 | 服务与领域测试无需启动 HTTP |
| Q2 A | Kysely，门店和云端各自迁移 | SQL 行类型与业务对象分开 |
| Q3 B | better-sqlite3，独立数据库 Worker | 实测长查询、排队、回滚与中断恢复 |
| Q4 A | React、Vite、TanStack Query、Zustand | 正式交易来源唯一，离线草稿不冒充已提交 |
| Q5 C | Tailwind、Radix、自研触控组件，管理端结合 shadcn/ui | 触控、键盘、中英双语 |
| Q6 A | pnpm Workspace，单锁文件 | 构建耗时成为瓶颈再考虑任务缓存 |
| Q7 A | WinSW、Electron、独立安装程序 | 验证服务账户设备权限和升级恢复，具体安装器待选 |
| Q8 C + D 的用例组织 | 轻量领域驱动设计，模块内按业务用例组织 | 简单管理功能保留直接分层 |
| Q9 D | 需求、方案、验收、实现、自动测试、文档同步 | 交易风险决定验证深度，常规小改不要求单独建文档 |

选型已确认。后续领域和交付决策见 [ADR 0002](0002-domain-and-delivery.md)，验证进展见[项目状态](../project-status.md)。变更基线时以新 ADR 记录上下文、取舍、验证和替代关系。
