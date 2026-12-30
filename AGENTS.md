# DineHalo 项目上下文

面向北美中餐馆的独立 POS，优先完整堂食，兼顾快餐、外带、电话、自营网页和统一取餐。订单来源、履约、支付与出餐分别建模。只用虚构或获授权的脱敏样本。禁止提交客户交易、雇主资料、凭据和本地运行数据。

门店采用统一版本、岗位模板和配置。销售库存仅追踪可售份数。AI 从双语菜单、套餐检查和历史试算开始。正式方向是 React、Node.js、SQLite，后续接 Electron 与云端 PostgreSQL。

## 项目术语

以[项目术语表](docs/architecture/system-design.md#项目术语)为准。收银系统（POS System）指整个产品，收银终端（POS Terminal）指员工使用的应用。主收银机（Main POS Station）、副收银机（Secondary POS Station）按岗位区分设备。

门店主机（Store Host）是承担门店服务器（Store Server）角色的物理电脑，可与主收银机共用。门店核心服务（Store Core）在这台电脑上运行，云端核心服务（Cloud Core）在云端运行。描述交易、进程或故障时，写明涉及的设备或软件。区分[客户安装规划](docs/product/store-operations.md#客户安装与运行)与 M1 的开发启动流程。

## 每次开始

读 [README](README.md)、[项目状态](docs/project-status.md)、[功能地图](docs/product/feature-map.md)及目标应用的 AGENTS.md。查阅 [ADR 0001](docs/decisions/0001-engineering-baseline.md)、[ADR 0002](docs/decisions/0002-domain-and-delivery.md)和相关[规格](docs/specs/m1.md)。产品计划、已采纳决策、演示假设和可运行能力分开表述。

- 先核对 Git 根目录、分支、状态、worktree list 和近期提交。只在当前 Orca 工作树开发，用相对路径和本树数据库、端口及产物。禁止干扰其他会话。沿用当前短期分支，提交前审查差异。没有授权不推送、不合并、不改其他分支、不重写历史。
- 按[协作流程](docs/development/ai-workflow.md)先写验收和故障测试。使用严格 TypeScript、ESM、pnpm 和单锁文件，业务模块优先。改共享契约时检查所有调用端。规则或架构变化同步更新规格、状态和必要 ADR。
- Store Core 是本地交易数据的唯一写入方。HTTP 查询和命令为准，WebSocket 仅提示刷新或会话失效。金额用整数最小单位，业务日按门店时区冻结。不得依赖云端或 AI 裁决交易。
- 命令先识别原成功结果，再验版本。同号异参拒绝。业务变化、成功审计、持久任务和回执同事务，失败另记。外设和网络留在事务外，未知结果先核对。
- M5 及后续阶段沿用 [M4 回归流程](docs/development/ai-workflow.md#跨阶段回归)。身份、设备或界面变化时更新测试准备步骤，保留既有交易、恢复和报表断言。
- 按[分级验证](docs/development/ai-workflow.md#分级验证)选级。局部任务 L1，集成和普通子阶段至少 L2。高风险、影响不明、连续第三个普通子阶段及每个里程碑必须 L3（`pnpm check`）。正式发布或客户安装前必须 L4。相同有效结果可复用，全量失败修复后重跑全量。
- 主 Agent 统一构建和集成。按[开发指南](docs/development/local.md)记录级别、理由、实际通过和未测范围、距上次 L3 的连续普通子阶段数。离线原型独立，调整时同步原型、对应产品指南和 smoke 测试。
