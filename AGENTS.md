# Restaurant POS 项目上下文

本仓库服务于面向北美中餐馆的独立 POS，当前处于产品设计与原型验证阶段。新会话先从 [README](README.md) 和[功能地图](docs/product/feature-map.md)了解进度。产品暂定名为 DineHalo，备选为 DineMetro。“松庭小馆”是虚构的演示餐厅。

## 已确定的产品方向

- 完整堂食为首要体验。兼顾快餐、现场打包、电话接单、自营网页及统一取餐。订单来源、履约方式、支付和出餐分别建模。
- AI 首次演示围绕中英文菜单迁移、套餐检查和历史订单试算。保留规则证据，实际金额以可复核的计价逻辑计算。
- 门店以 Windows 主机提供本地服务，局域网终端共享。正式技术方向是 TypeScript、React、Node.js、SQLite、Electron 与云端 PostgreSQL。现有原型为原生网页，尚未接入正式服务。
- 以统一版本、模板和配置处理门店差异。详见[升级和审计设计](docs/product/store-operations.md)。终端采用按岗位定制的布局，销售库存仅追踪可售份数。
- 与其他项目保持独立，仅使用虚构或获授权且脱敏的样本。仓库中不放客户交易明细、雇主源码或凭据。

## 入口与验证

- 工程方向以 [ADR 0001](docs/decisions/0001-engineering-baseline.md) 为准。按需查阅[领域模型与代码组织讨论稿](docs/architecture/domain-model.md)和[AI 协作开发规范](docs/development/ai-workflow.md)。变更交易代码时写明受影响的业务规则、失败及重试行为、实际测试结果。尚未配置的 CI 或未执行的硬件验证不能计作通过。

- 浏览器打开 `prototypes/terminal/index.html`，无需构建。按[试用指南](docs/product/terminal-interaction.md)验证堂食、打包、电话和取餐。
- 从仓库根目录运行 `node prototypes/terminal/smoke.cjs`。依赖 Edge 和 Playwright Core，后者可使用 `PLAYWRIGHT_CORE` 指向本地模块。测试覆盖模拟交易和视口检查。
- 调整工作流时，区分产品决定、暂定假设和实际已实现能力。优先让原型、对应指南与测试保持一致。
- [订单中心](docs/product/order-center.md)与[支付原型](docs/product/payments.md)可演示接单异常、分摊和刷卡结果待查。[厨房与出餐](docs/product/kitchen.md)和[营业管理](docs/product/operations.md)为独立离线原型，分别运行 `node prototypes/kitchen/smoke.cjs` 和 `node prototypes/operations/smoke.cjs`。命名偏好与同名初筛详见[品牌候选](docs/product/brand-shortlist.md)。
