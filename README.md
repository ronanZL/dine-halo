# DineHalo · 北美中餐 POS

[已确认的工程基线](docs/decisions/0001-engineering-baseline.md) · [领域模型与代码组织](docs/architecture/domain-model.md) · [AI 协作开发规范](docs/development/ai-workflow.md)

[具体技术选型与 Windows 兼容性试验](docs/architecture/tech-stack.md)

**[整体技术架构讨论稿](docs/architecture/system-design.md)** · 门店与云端分工、数据归属、并发交易、断网与恢复演练。

本地产品规划与交互原型仓库。DineHalo 为暂定品牌，DineMetro 为备选。`restaurant-pos` 为工作目录名，松庭小馆为演示餐厅。

**[打开松庭 AI 点餐原型](prototypes/online/index.html)** · [三套交互试用指南](docs/product/online-interaction.md) · [离线单文件版](prototypes/online/DineHalo.html)

**[打开营业管理原型](prototypes/operations/index.html)** · [现有 POS 代码分析与试用步骤](docs/product/operations.md) · 用跨午夜样例核对现金、员工小费、未决支付及日结快照。

**[打开厨房与打包台](prototypes/kitchen/index.html)** · [旧项目调研、厨房设计与试用步骤](docs/product/kitchen.md) · 用 #108 验证异常转印、差异票与出餐核对。

**[试用分账与支付](prototypes/terminal/index.html#payment)** · [支付设计与试用步骤](docs/product/payments.md) · 在 A03 桌试按菜分摊、混付、超时查单及退款。

**[试用订单中心](prototypes/terminal/index.html#orders)** · [失败接单与审计设计](docs/product/order-center.md) · 用 WEB-8241 测试已付未建单、人工处理和重复推送。

**[打开 POS 终端交互原型](prototypes/terminal/index.html)** · [试用步骤与截图](docs/product/terminal-interaction.md)

在浏览器中直接打开原型即可切换堂食、打包、电话和取餐，菜品右上角的“···”可查看余量及编辑菜单。全部使用模拟数据，刷新会重置。

[订单中心与履约方式](docs/product/order-center.md) · [品牌候选](docs/product/brand-shortlist.md) · [Agent 项目上下文](AGENTS.md)

[Bites 与 AI 直连点餐调研](docs/product/bites-research.md)梳理顾客入口、POS 对接、收费分歧和配送关系，附 DineHalo 单店验证方案及合作问题清单。

从[产品功能地图 v0.1](docs/product/feature-map.md)开始。先选取一家目标餐厅，按开店、接单、出餐、收款、交班和复盘走完一个营业日。凡是离开旧 POS 就无法处理的必要业务，都要在切换前解决。

首个专题为[菜单与商品体系讨论稿](docs/product/menu-and-items.md)，用午餐、单点和家庭套餐演示同一道菜的不同卖法、改配和核价。

[门店版本、升级与远程诊断讨论稿](docs/product/store-operations.md)用改价争议和厨房漏单说明怎样定位问题，并列出门店在线升级前后的检查项。

- **POS** 供前台、服务员、厨房与打包员完成营业，顾客副屏是配套终端。
- **餐厅自营网页** 供顾客用手机查看中英文菜单、选套餐、提交订单与查看取餐进度。
- **Manager** 供店长维护菜单、员工、设备和经营配置。
- **Owner** 供老板查看经营结果、追查差异并确认建议。
- **Platform** 供产品方、实施人员和授权代理商开通门店及提供支持。

各端自主开发。产品规则、验收案例和界面独立设计，不在本仓库保存雇主代码、客户凭据或真实交易明细。
