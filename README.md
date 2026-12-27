# DineHalo · 北美中餐 POS

面向北美中餐馆的本地优先收银系统。[M1](docs/specs/m1.md) 已在 Windows 上用真实 API 与 SQLite 验证松庭小馆 Pine Garden 的堂食现金闭环，仅供本机开发演示。下一步是 [M2 堂食改菜与分批送厨](docs/specs/m2.md)。入口见[项目状态](docs/project-status.md)、[研发里程碑与首店验收](docs/roadmap.md)、[开发指南](docs/development/local.md)。

[项目术语表](docs/architecture/system-design.md#项目术语) · [客户安装与后台进程规划](docs/product/store-operations.md#客户安装与运行)

DineHalo 是整套收银系统。主收银机可兼作门店主机，承担门店服务器角色，同时运行收银终端（POS Terminal）和门店核心服务（Store Core）。副收银机计划连接同一套 Store Core。云端核心服务（Cloud Core）部署在云端。

## M1 开发环境首次启动

当前没有客户安装包。以下步骤适用于开发工作树。

Windows x64、PowerShell、可用的 npm 和网络即可准备隔离工具链。需要 Microsoft Edge 运行端到端测试。已有 Node 26.15.1 和 pnpm 10.34.10 时可省略第一行。

```powershell
. .\tooling\activate.ps1
pnpm install --frozen-lockfile
pnpm dev
```

打开[收银终端](http://127.0.0.1:5173)，[Store Core 健康检查](http://127.0.0.1:4310/api/health) 应返回 ok。启动时自动迁移当前工作树的 `.local/dev/store.sqlite`，空库仅初始化虚构门店、菜单及桌台。无须单独建表或手动播种。按 Ctrl+C 停止，重新启动可核对历史。每个新 PowerShell 窗口先激活工具链。

单独启动用 `pnpm dev:store` 或 `pnpm dev:pos`。端口冲突时在当前窗口设置 `$env:STORE_PORT='4311'` 和 `$env:POS_PORT='5174'`，两个应用用同一组值。也可以复制 .env.example 到根目录 .env。没有登录或设备认证，请保持本机回环访问。

## 操作一笔堂食

1. 右侧「开启营业日」→ A03 →「确认开桌」。误开且尚未加菜时可「撤销空桌」。
2. C12 选蛋花汤，保留白饭，加入 $12.95。再点 C12，选酸辣汤和炒饭，加入 $14.45。核对应收 $27.40。
3. 「提交厨房」→「确认提交」。查看厨房的两个待处理任务。当前没有打印机或厨房执行器。回「堂食」重新选择 A03。
4. 「现金结账」→ $30 → 确认找零 $2.60 →「确认收款」。A03 恢复空闲。在「订单」和「审计」展开明细。
5. 「营业」→「日结」→「确认日结」。独立空库本批次净收 $27.40。重启 Store Core 后再查订单、厨房、审计与营业报表。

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

`check` 包含类型、ESLint、依赖边界、Prettier、Vitest、正式构建和 Playwright。单项检查与故障处理见[本地开发](docs/development/local.md)。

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
