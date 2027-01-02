# DineHalo · 北美中餐 POS

**M8–M13 本机候选版**　[收银、交班和运维试用](docs/development/m8-m13-manual.md) · [M10 人工核验清单](docs/development/m10-manual.md) · [M11 人工核验清单](docs/development/m11-manual.md) · [云端菜单与网页下单](docs/development/m9-cloud.md) · [A–D 演练与首店缺口](docs/development/m13-verification.md)。[M8.1](docs/specs/m8-1.md) 从左侧「钱箱」或顶部钱箱状态进入，报表与日结在「营业」。2027-01-01 用户确认 M9 简单人工核验通过，M8 暂时判定核验通过。2027-01-02 用户确认 M10 本机人工核验基本完成。M11–M13 仍待核验。仅供虚构门店验证，首店暂缓切换。

**M7 银行卡与小费 · [本地模拟试用](docs/development/m7-manual.md)**　[九项产品决策](docs/specs/m7.md) · [42 项验收场景](docs/specs/m7-acceptance.md) · [分阶段计划](docs/development/m7-plan.md)。在本树构建后运行 `pnpm dev:store`，默认使用 [4370 端口](http://127.0.0.1:4370/)。2027-01-01 用户暂时判定本机核验通过。模拟库独立，只用虚构资料，真实渠道另验。

**M6 厨房与出餐 · 本机验收**　[研发收尾、运行包与 L4 清单](docs/development/m6-release.md)　[分厨、打印、厨显、核对和日结](docs/development/m6-kitchen.md) · [岗位与升级](docs/development/m6-identity.md) · [总体规格](docs/specs/m6.md) · [验收](docs/specs/m6-acceptance.md) · [实施记录](docs/development/m6-plan.md)。升级至 020_dispatch 前停服并一致备份。营业模式发布打印设备后会真实发送。实体设备和现场恢复待验，暂缓门店发布。

**M5 身份与门店营业 · 本机试用**　[启动、首次创建店主与换机验证](docs/development/m5-accounts.md) · [总体规格](docs/specs/m5.md) · [验收](docs/specs/m5-acceptance.md) · [实施进度](docs/development/m5-plan.md) · [签收记录](docs/development/m5-release.md)。该入口支持配对、岗位授权、逐笔批准、收现和回执核实。下方默认交易演示仍用 M4 身份。

面向北美中餐馆的本地优先收银系统。[M1](docs/specs/m1.md) 已在 Windows 上用真实 API 与 SQLite 验证松庭小馆 Pine Garden 的堂食现金闭环，仅供本机开发演示。[M2](docs/specs/m2.md) 已通过[原 16 个场景](docs/specs/m2.md#m26-本机验收记录)及 [M2.7 新增的 5 项验收](docs/specs/m2.md#m27-按份暂缓恢复与立即叫起)，支持按份编辑、暂缓与叫起、分批送厨、已送改退、演示审批、共享库存和整单现金结账。详见[开发计划](docs/development/m2-plan.md)和[复跑步骤](docs/development/local.md#复跑-m27)。入口见[项目状态](docs/project-status.md)、[研发里程碑与首店验收](docs/roadmap.md)、[开发指南](docs/development/local.md)。

**M3 门店菜单与定价 · 本机演示**　[需求规格](docs/specs/m3.md) · [26 个验收场景](docs/specs/m3-acceptance.md) · [开发计划](docs/development/m3-plan.md) · [Chowbus 菜单专题研究](docs/product/chowbus-menu.md)

[M3 手动核验清单](docs/development/m3-review.md) · 首次使用先从左侧「菜单管理」试算并激活 M3 样单。保留原演示菜单直到手动激活。旧 M1、M2 步骤按原演示菜单验证。

**M3.5 基础快单 · 本机演示**　开启营业日后点「快单」，直接选择柜台外带或店内快餐。加入首份后发号，支持续点、送厨、现金结账与混合日结。[手动核验](docs/development/m3-5-review.md) · [需求规格](docs/specs/m3-5.md) · [验收 Q01–Q17](docs/specs/m3-5-acceptance.md) · [分步实施计划](docs/development/m3-5-plan.md)

**M3.6 基础 Pick Up · 本机演示**　柜台与电话预约自取、独立取餐台、提前或到店收款、备好确认和防重复交付。[手动核验](docs/development/m3-6-review.md) · [需求规格](docs/specs/m3-6.md) · [验收 P01–P18](docs/specs/m3-6-acceptance.md) · [分步实施计划](docs/development/m3-6-plan.md)

**M3.6.1 顾客联系方式 · 本机演示**　电话预约填写完整北美号码，柜台可选。取餐台可用完整号码或尾号找单，点击「联系顾客」经演示批准后查看、复制。仅使用虚构资料。[手动核验](docs/development/m3-6-1-review.md) · [规格](docs/specs/m3-6-1.md) · [验收](docs/specs/m3-6-1-acceptance.md) · [实施计划](docs/development/m3-6-1-plan.md)

**M3.7 门店与终端设置 · 本机演示**　从左侧「设置」修改门店资料、时区、时段与税率，核对共享版本或调整本机语言和显示格式。[手动核验](docs/development/m3-7-review.md) · [规格](docs/specs/m3-7.md) · [验收](docs/specs/m3-7-acceptance.md) · [实施计划](docs/development/m3-7-plan.md)

[项目术语表](docs/architecture/system-design.md#项目术语) · [客户安装与后台进程规划](docs/product/store-operations.md#客户安装与运行)

DineHalo 是整套收银系统。主收银机可兼作门店主机，承担门店服务器角色，同时运行收银终端（POS Terminal）和门店核心服务（Store Core）。副收银机计划连接同一套 Store Core。云端核心服务（Cloud Core）部署在云端。

## 开发环境首次启动

当前没有客户安装包。以下步骤适用于开发工作树。

Windows x64、PowerShell、可用的 npm 和网络即可准备隔离工具链。需要 Microsoft Edge 运行端到端测试。已有 Node 26.15.1 和 pnpm 10.34.10 时可省略第一行。

```powershell
. .\tooling\activate.ps1
pnpm install --frozen-lockfile
pnpm dev
```

打开[收银终端](http://127.0.0.1:5173)，[Store Core 健康检查](http://127.0.0.1:4310/api/health) 应返回 ok。如果本树 `.env` 使用了其他端口，请以终端输出的 Local 与 Store Core 地址为准。启动时自动迁移当前工作树的 `.local/dev/store.sqlite`，空库仅初始化虚构门店、菜单及桌台。无须单独建表或手动播种。按 Ctrl+C 停止，重新启动可核对历史。每个新 PowerShell 窗口先激活工具链。

分开启动时，后端源码监听用 `pnpm dev:core`，前端用 `pnpm dev:pos`。端口冲突时在当前窗口设置 `$env:STORE_PORT='4311'` 和 `$env:POS_PORT='5174'`，两个应用用同一组值。也可以复制 .env.example 到根目录 .env。没有登录或设备认证，请保持本机回环访问。

**M3.8 质量收尾 · 本机演示**　[手动核验](docs/development/m3-8-review.md) · [规格](docs/specs/m3-8.md) · [验收](docs/specs/m3-8-acceptance.md) · [分步实施计划](docs/development/m3-8-plan.md)

当前开发版将已有 M1 至 M4.7 库按顺序自动迁移至 `018_identity`。升级后须另行保管[联系方式密钥](docs/development/local.md#预约联系方式)。原有未送份默认未暂缓。首次升级前停服并保留一致备份，旧版不支持直接使用升级后的库。迁移与恢复见[开发指南](docs/development/local.md#迁移与恢复)。

**M4.5 共享分摊与均分 · 本机开发版**　[试用步骤](docs/development/m4-shares.md) · 在「分账 → 均分与分摊」选择整桌、指定账单、选中菜品、剩余未付或跨桌共同账单。可以按人、按账、按比例或指定金额分配。预览时可调整尾差，应用后须保存或确认。确认后可以按账收款。

**M4.6 分别付现与付款后操作 · 本机开发版**　[试用步骤](docs/development/m4-settlements.md) · 在「按账收款」勾选一张或多张账，核对桌号、交入和找零。部分付款后可继续收款、续点或重新分配未付余额。按流水查询每账原份、优惠、税和实收。

**M4.4 拆并账与进度恢复 · 本机开发版**　[试用步骤](docs/development/m4-splits.md) · 堂食送厨后点「分账」，可按座、按菜或按份拆分，也能跨桌合账。保存后可换终端继续。未确认时禁止收款，跨桌合账需先解除才能按原单整单收现。

**M4.3 合桌与部分腾桌 · 本机开发版**　[试用步骤](docs/development/m4-groups.md) · 在「堂食」选择「合桌」，核对原账和负责人。任一关联桌都能进入原单续点。腾出一桌后可保留共同会话，手动模式须先清台才能再开桌。

**M4.2 转桌与服务员交接 · 本机开发版**　[试用步骤](docs/development/m4-service.md) · 在「堂食」选「转桌」或「服务员交接」。右上角可切换演示操作人。在「设置 → 营业设置」配置交接审批、协助权限及业绩归属。原厨房任务和付款保留当时桌号。

**M4.1 桌图、人数与清台 · 本机开发版**　[升级与复跑](docs/development/local.md#m40-升级与复跑) · [桌台走查](docs/development/m4-floor.md) · 堂食开桌必填人数。整单收现后默认待清台，可继续加菜或确认离店。可在「设置 → 营业设置」切换自动清台。

**M4 桌台与分账 · 本机开发版**　[版本说明](docs/development/m4-release.md) · [90 项试用记录](docs/development/m4-walkthrough.md) · [后续回归](docs/development/ai-workflow.md#跨阶段回归)

**试用**　运行 `pnpm trial:m4` 打开独立的四人晚市样单，或用 `pnpm trial:m4 --open` 从开桌开始。[试用与签收](docs/development/m4-review.md) · [恢复演练](docs/development/m4-recovery.md)

**M4.7 日结、恢复与整体验收 · 本机开发版**　[四人晚市试用清单](docs/development/m4-closing.md) · 从「营业 → 日结」处理待办，核实收款回执及已付未取单，确认顾客离店后批量清台并封存。展开批次明细可追查原单、份、收款及桌台变更。

**M4 桌台与分账 · [验收证据](docs/development/m4-coverage.md)**　[总体规格](docs/specs/m4.md) · [90 项验收场景](docs/specs/m4-acceptance.md) · [分阶段实施计划及 Orca 协作建议](docs/development/m4-plan.md)

## 试用 M2.7 暂缓与叫起

1. 开启营业日并开一张空桌。加 T01 茉莉花茶，再给 2 号座加 C12 蛋花汤、白饭。点订单中第 2 份，选「暂缓送厨」。预计 $15.45，提交厨房只送茶，应收 $2.50。
2. 刷新或在另一标签页打开同桌。桌台和订单明细可见暂缓数量和等待时间。再加 A01 素春卷，全选未送并确认，只有春卷进入第 2 批。应收 $7.45，现金结账仍禁用。
3. 「恢复到待送」只解除暂缓，可按常规勾选送厨。也可在暂缓时直接点「立即叫起」，核对桌号、份号、座位、选项和金额后「确认叫起」。该份单独进入第 3 批，应收 $20.40，可以结账。余量不足时保留暂缓，可继续核对或撤销。

## 操作一笔堂食

1. 右侧「开启营业日」→ A03 → 填写 4 人 →「确认开桌」。误开且尚未加菜时可「撤销空桌」。
2. 默认「全桌共享」。切换到「1 号座」，C12 选蛋花汤，保留白饭，加入 $12.95。切换到「2 号座」，C12 选酸辣汤和炒饭，加入 $14.45。点右侧第二份，换白饭并保存，预计总额从 $27.40 降至 $25.90。再改回炒饭，恢复 $27.40。可加 T01 试「撤销此份」，确认后总额回到 $27.40。
3. 确认两份 C12 都已勾选。「提交厨房」→「确认提交」。首批应收 $27.40。「查看厨房任务」可核对两项任务。当前只模拟排队，不连接实际打印机。回到「堂食」→ A03。
4. 选择「全桌共享」并加一杯 T01 茉莉花茶。预计总额 $29.90，正式应收 $27.40，现金结账暂不可用。再次提交厨房，确认第 2 批只有茶。应收更新为 $29.90。
5. 「现金结账」→ $30 → 确认找零 $0.10 →「确认收款」。默认 A03 显示待清台，点 A03 核对最后一笔付款，顾客离店后「确认清台」恢复空闲。在「订单」展开两批明细，在「审计」核对送厨与现金记录。
6. 「营业」→「日结」→「确认日结」。独立空库本批次净收 $29.90。重启 Store Core 后再查订单、厨房、审计与营业报表。

**试用分批选择**　订单明细默认勾选全部未送份。取消勾选要稍后制作的菜，确认页只列本批。未送份可继续改配或撤销。已送份可点「已送厨 · 改退」。

**试用已送改退**　在第 3 步送出两份 C12 后，先不结账，改走以下分支。

1. 点第 2 份，改成全桌共享并保存。再进入第 2 份，将酸辣汤换成蛋花汤，点「核对改配」，填「客人换汤」，确认改配。应收仍为 $27.40。改座不出票，换汤只发一张改菜票。
2. 第 2 份点「退菜」，填原因。默认不返还库存。仅厨房已确认未制作时，勾选申请返还，另填返还原因并勾选演示经理批准返还。确认退菜后应收 $12.95。厨房保留原制作任务和改菜票，撤销票显示最新蛋花汤配炒饭。
3. 退掉第 1 份后应收归零，A03 仍占用。可加茶再送厨，原账单变为 $2.50。也可以在未加茶时点「撤销已送订单并关桌」，填写原因并由演示经理批准，账单关闭且无收款。

**双端改配冲突**　在同一地址新开两个标签页，进入同一桌、同一份已送套餐。两边先分别选择换汤和换饭，进入「核对改配」。第一边确认换汤后，另一边应看到最新选配。点「返回订单核对」，重新打开该份再换饭，保留第一边选好的汤。请使用虚构订单，避免重复提交结果待查的命令。

**审批模式**　默认宽松。如需试用分级或严格模式，停服后在启动窗口设置 `$env:DINEHALO_APPROVAL_MODE='tiered'` 或 `'strict'` 再运行 `pnpm dev`。设为 `'relaxed'` 恢复宽松。经理勾选仅模拟审批，权限规则见 [Q2](docs/specs/m2.md#q2--改退菜权限与审计)。

**演示余量**　C12 套餐和 D12 左宗鸡单点（$14.95）共用初始 20 份主菜，其他商品各有 20 份。送出两份 C12 后两款均显示余 18 份。任一库存池不足时整批不送，关闭确认窗调整勾选后再提交。余量跨重启、日结保留，当前没有补货界面。

要从空白演示库重来，先停止本工作树的演示服务，处理完未决请求，再执行下列命令。重置只切换独立演示库指针，保留旧文件。新窗口默认回到开发库。

```powershell
$env:DINEHALO_ENV='demo'
pnpm demo:reset
pnpm dev
```

## 检查与目录

```powershell
pnpm test
pnpm build
pnpm test:e2e
pnpm check
```

以上命令独立使用。按[分级验证](docs/development/ai-workflow.md#分级验证)选择集成检查 `pnpm check:integration` 或全量 `pnpm check`。后者包含类型、ESLint、依赖边界、Prettier、Node 检查、Vitest、正式构建、四档 Playwright 和恢复演练。单项检查与故障处理见[本地开发](docs/development/local.md)。

| 位置 | 职责 |
| --- | --- |
| apps/store-core | 门店核心服务。Fastify、WebSocket、数据库 Worker、Kysely 与 better-sqlite3。模块处理营业日、堂食、订单、厨房和现金账单 |
| apps/pos | 收银终端。React、Vite、TanStack Query、Zustand、Tailwind CSS、Radix 触屏终端 |
| packages/domain-primitives | ID、金额、份数、营业日期和版本 |
| packages/pricing | 纯 TypeScript 逐份计价，只依赖基础类型 |
| packages/contracts | TypeBox 命令校验及查询、回执与错误类型。引用基础类型和计价类型 |
| tooling | 隔离环境、依赖检查、演示重置和端到端验收 |
| docs、prototypes | 决策、规格、产品设计与独立离线原型 |

## 设计资料与离线原型

[Chowbus 调研与 DineHalo 分阶段验收](docs/product/chowbus-research.md)记录已认可的增强方向、优先级与故障场景。现有版本能力见[项目状态](docs/project-status.md)。

[已确认的工程基线](docs/decisions/0001-engineering-baseline.md) · [领域模型与代码组织](docs/architecture/domain-model.md) · [AI 协作开发规范](docs/development/ai-workflow.md)

[具体技术选型与 Windows 兼容性试验](docs/architecture/tech-stack.md)

**[整体技术架构讨论稿](docs/architecture/system-design.md)** · 门店与云端分工、数据归属、并发交易、断网与恢复演练。

以下原型使用模拟数据，不连接正式服务。

**[打开松庭 AI 点餐原型](prototypes/online/index.html)** · [三套交互试用指南](docs/product/online-interaction.md) · [离线单文件版](prototypes/online/DineHalo.html)

**[打开营业管理原型](prototypes/operations/index.html)** · [现有 POS 代码分析与试用步骤](docs/product/operations.md) · 用跨午夜样例核对现金、员工小费、未决支付及日结快照。

**[打开厨房与打包台](prototypes/kitchen/index.html)** · [旧项目调研、厨房设计与试用步骤](docs/product/kitchen.md) · 用 #108 验证异常转印、差异票与出餐核对。

**[试用分账与支付](prototypes/terminal/index.html#payment)** · [支付设计与试用步骤](docs/product/payments.md) · 在 A03 桌试按菜分摊、混付、超时查单及退款。

**[试用订单中心](prototypes/terminal/index.html#orders)** · [失败接单与审计设计](docs/product/order-center.md) · 用 WEB-8241 测试已付未建单、人工处理和重复推送。

**[打开收银终端交互原型](prototypes/terminal/index.html)** · [试用步骤与截图](docs/product/terminal-interaction.md)

在浏览器中直接打开原型即可切换堂食、打包、电话和取餐，菜品右上角的“···”可查看余量及编辑菜单。全部使用模拟数据，刷新会重置。

[订单中心与履约方式](docs/product/order-center.md) · [品牌候选](docs/product/brand-shortlist.md) · [Agent 项目上下文](AGENTS.md)

[Bites 与 AI 直连点餐调研](docs/product/bites-research.md)梳理顾客入口、POS 对接、收费分歧和配送关系，附 DineHalo 单店验证方案及合作问题清单。

从[产品功能地图 v0.1](docs/product/feature-map.md)开始。先选取一家目标餐厅，按开店、接单、出餐、收款、交班和复盘走完一个营业日。凡是离开旧 POS 就无法处理的必要业务，都要在切换前解决。

首个专题为[菜单与商品体系讨论稿](docs/product/menu-and-items.md)，用午餐、单点和家庭套餐演示同一道菜的不同卖法、改配和核价。

[门店版本、升级与远程诊断讨论稿](docs/product/store-operations.md)用改价争议和厨房漏单说明怎样定位问题，并列出门店在线升级前后的检查项。

- **收银终端** 供前台、服务员点单和结账。厨房显示器、打包台和顾客副屏属于收银系统的配套终端。
- **餐厅自营网页** 供顾客用手机查看中英文菜单、选套餐、提交订单与查看取餐进度。
- **Manager** 供店长维护菜单、员工、设备和经营配置。
- **Owner** 供老板查看经营结果、追查差异并确认建议。
- **Platform** 供产品方、实施人员和授权代理商开通门店及提供支持。

各端自主开发。产品规则、验收案例和界面独立设计，不在本仓库保存雇主代码、客户凭据或真实交易明细。
