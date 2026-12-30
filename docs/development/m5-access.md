# M5.0 · 身份接入检查表

[总体规格](../specs/m5.md) · [验收](../specs/m5-acceptance.md) · [分阶段计划](m5-plan.md)

2026-12-30 · [营业试用](m5-accounts.md)与旧演示库分离。M5.2 已接入版本校验、设备、会话和岗位过滤。默认开发模式仍是 M4 本机演示，不得将开发代理暴露到局域网。

## 营业接口

Store Core 用设备 HttpOnly Cookie 和内存 Bearer 令牌识别操作员。身份请求使用 v1，营业 HTTP 发送 `X-Store-Version: 1`，事件连接使用 `/api/events?v=1`，首帧提交令牌。未通过验证不发送刷新提示。锁屏或撤销后撤回订阅。只接收不含身份和批准人的原始业务字段。

批准在原设备向 `POST /api/approval` 依次提交 begin、verify，确认后才以 `X-Approval-Id` 携原命令调用业务接口。cancel 放弃本次验证。申请等待 120 秒，验证通过后 15 秒内有效。申请绑定发起员工、会话、终端、操作类型和完整请求。每项批准写入 identity_audit，和业务结果同事务。批准人身份不参与原号重放的业务指纹。查看和复制分别验证。审计查询 `POST /api/audit` 仅店主和经理可用。

### 结果未知时

通过 `POST /api/receipt` 只读核对 commandId。原操作员可附带 input 核对原始业务参数。同号异参拒绝，已失权不能读取。经理或店主可核对其他员工的回执，收银员可核对付款回执。成功结果保留原操作员和终端。未提交时须由原员工核对后手动原号重试，重新授权。失联或证据不完整时维持待核。营业模式的现金交易由服务端强制登记待核，回执查询不会收款或确认现金。

## 已核对的接口和调用端

| 边界 | 当前调用端与数据 | 接入要求 |
| --- | --- | --- |
| GET /api/health | Store Core 启动探测 | 只返回存活状态。演示版本仍仅回环访问 |
| GET /api/state | apps/pos/src/api.ts，TanStack Query 缓存 | 先配对再登录。按岗过滤状态和历史，换人时隔离查询缓存，拒绝旧会话晚到响应 |
| GET /api/settings/history | Settings.tsx | 经理和店主可查，锁屏或失权时清理历史视图 |
| GET /api/events | useIdentity.ts 维护营业连接，api.ts 保留演示订阅 | 认证后用 `refresh` 提示刷新。换机成功向已验证的原连接发送 `session-replaced`，其他失效发送 `session-revoked`，随后断开。消息不含凭据或人员信息，重连重新验证 |
| POST /api/contact | Contact.tsx，platform/contacts.ts | 按动作校验，查看和复制独立批准。号码禁止进入常规命令、业务日志或重试缓存 |
| POST /api/commands | api.ts，含收现后的 confirmCash | 45 个命令逐项校验。操作人、终端及批准人须来自服务端，不接纳客户端演示身份。重试先核对原回执可见范围，不能因新登录而代发 |
| 登录请求 | [共享契约](../../packages/contracts/src/identity.ts) | 仅接收字符串 PIN，服务端再校验门店长度。会话展示字段不能当作认证凭据。身份模式已注册独立路由 |

演示身份替换涉及收银终端的 Approval、Contact、Groups、Menu、Order、PortionEditor、Records、Service、Settings 和 api。Store Core 涉及 dining、inventory、menu、ordering、settings、contacts、commands、queries 和历史投影。旧迁移原样保留。

## 业务命令与批准

[命令表](../../packages/contracts/src/command-roles.ts)按 Command 的 kind 穷举，新增命令必须分配最低岗位。[服务端](../../apps/store-core/src/modules/access/index.ts)逐次校验当前身份、岗位、业务对象和批准。收银终端沿用同一岗位表隔离降权前的待核记录，前端判断不能授予权限。

| 最低岗位 | 命令 |
| --- | --- |
| 服务员 | seat、guests、continueDining、clearTables、moveTable、handoff、mergeTables、unmergeTables、vacateTable、clearVacancy、resolveShared、add、addOn、editPortion、cancelPortion、cancelSent、cancelDraft、holdPortion、resumePortion、firePortion、send、cancelEmpty、discount、endSwap |
| 收银员 | openDay、quick、pickup、changeMode、saveSplit、resetSplit、assignPending、payBills、cash、confirmCash、notePaid |
| 经理、店主 | closeDay、changeLimit、splitMode、servicePolicy、clearMode、settings、saveMenu、activate、override、adjust |

岗位允许发起后仍须核对归属和批准。例如服务员发起折扣仍须通过既有折扣授权。退菜和返还虽可共用一次身份验证，必须分别校验及留痕。当前批准规则仅校验发起会话、设备、命令、内容、时间和批准人现有身份。一次性消费与批准范围须在真实事务内实现。

## M5.0 接口冻结 · 2026-12-30

本机账号验证使用单独模式和独立数据库。POST /api/identity 的 v=1 输入、会话、响应和错误见[身份契约](../../packages/contracts/src/identity.ts)。客户端只持有服务端签发的设备 Cookie 和内存中的会话 Bearer 令牌。状态查询不续期，只有主动交互才能续期。未配对、未登录、无权限、冲突、限流、版本不兼容分别返回 UNPAIRED、UNAUTHENTICATED、FORBIDDEN、CONFLICT、BLOCKED、UPGRADE_REQUIRED。旧交易入口在此模式拒绝访问。旧演示模式不提供身份接口。

018_identity 追加配置、员工、设备、会话、保留 PIN、配对申请和身份审计，沿用平台迁移事务。017 夹具保留原交易与回执，失败注入只用测试副本。新收银终端测试用独立预览服务、随机端口、临时库和独立浏览器上下文。D01、A03、A05 先验证纯入口判定和协议拒绝，M5.2–M5.3 再验证真实交易接线。

## 接线顺序与回归夹具

1. 从 017_settlements 一致副本和空库分别启动，在 platform/database.ts 顺序追加迁移。先建门店初始化、员工和凭据版本，再建配对、限流、会话和批准记录。禁止将历史 Demo 人员自动转换为可登录账号，禁止首次启用门店自动注入演示账号。018_identity 已接入，批准消费待 M5.3。
2. 使用独立临时库、本机动态端口、两套浏览器上下文。首次配对要覆盖新门店无已授权终端和换机后旧端全部失效两种情形，先由主机本地店主完成首台设备授权，再走 Q7。切换 PIN 长度的临时码不得写入日志或普通命令回执。
3. 后续在 Store Core Worker 串行队列内读取当前权限并在写事务中复核。已失效请求拒绝，业务冲突、结果未知与认证失败分开处理。新客户端不发送 actor、terminal、approvedBy、assistedBy、confirmedBy 或 restock.approvedBy 作为身份证明。旧客户端不得回退到演示模式。
4. 先适配 apps/store-core/test/harness.ts 和 tooling/e2e 各准备入口，再校验原始价税、账单、任务、审批及重启断言。双端争抢用两名同权限员工，同一员工跨机验证旧端失权。演示阶段原断言保留。

## M5.0 首批证据范围（历史）

| 场景 | 证据 | 尚缺 |
| --- | --- | --- |
| D01 | [演示边界](../../apps/store-core/test/m5-boundary.test.ts)、[登录请求](../../packages/contracts/test/identity.test.ts) | 业务接口真实设备校验和撤销后断开订阅 |
| I04 | [PIN 规则](../../apps/store-core/test/m5-pin.test.ts)、[键盘交互](../../tooling/e2e/m5-pin.spec.ts) | 账号页已验证限流、告警、改密和解限，交易联动待测 |
| A01–A03、A05、A10 | [岗位与批准规则](../../apps/store-core/test/m5-access.test.ts) | 交易内复验、撤权竞态、逐项批准与回滚、HTTP 拒绝审计 |
| L05 | [离线部署预检](m5-deployment.md) | WinSW 服务和 Electron 实际安装运行 |

独立账号入口使用真实 Store Core。单独键盘测试使用虚构回调检查满位提交、错误不外泄、重复输入与点击批准。M5.2–M5.4 已接入真实交易、设备撤销、逐笔批准与回执恢复。后续结果见[实施计划](m5-plan.md)。
