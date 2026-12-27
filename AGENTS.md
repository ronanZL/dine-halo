# DineHalo 项目上下文

面向北美中餐馆的独立 POS，优先完整堂食，兼顾快餐、外带、电话、自营网页和统一取餐。订单来源、履约、支付与出餐分别建模。只用虚构或获授权的脱敏样本。禁止提交客户交易、雇主资料、凭据和本地运行数据。

门店采用统一版本、岗位模板和配置。销售库存仅追踪可售份数。AI 从双语菜单、套餐检查和历史试算开始。正式方向是 React、Node.js、SQLite，后续接 Electron 与云端 PostgreSQL。

## 每次开始

读 [README](README.md)、[项目状态](docs/project-status.md)、[功能地图](docs/product/feature-map.md)及目标应用的 AGENTS.md。查阅 [ADR 0001](docs/decisions/0001-engineering-baseline.md)、[ADR 0002](docs/decisions/0002-domain-and-delivery.md)和相关[规格](docs/specs/m1.md)。产品计划、已采纳决策、演示假设和可运行能力分开表述。

- 先核对 Git 根目录、分支、状态、worktree list 和近期提交。只在当前 Orca 工作树开发，用相对路径和本树数据库、端口及产物。禁止干扰其他会话。沿用当前短期分支，提交前审查差异。没有授权不推送、不合并、不改其他分支、不重写历史。
- 按[协作流程](docs/development/ai-workflow.md)先写验收和故障测试。使用严格 TypeScript、ESM、pnpm 和单锁文件，业务模块优先。改共享契约时检查所有调用端。规则或架构变化同步更新规格、状态和必要 ADR。
- Windows Store Core 是本地唯一写入方。HTTP 查询和命令为准，WebSocket 仅提示刷新。金额用整数最小单位，业务日按门店时区冻结。不得依赖云端或 AI 裁决交易。
- 命令先识别原成功结果，再验版本。同号异参拒绝。业务变化、成功审计、持久任务和回执同事务，失败另记。外设和网络留在事务外，未知结果先核对。
- 运行 `pnpm check`，专项命令见[开发指南](docs/development/local.md)。报告实际通过和未测范围，尤其是硬件、CI、迁移与重试。离线原型独立，调整时同步原型、对应产品指南和 smoke 测试。
