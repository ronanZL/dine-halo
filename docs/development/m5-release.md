# M5 身份与局域网部署 · 验收与发布记录

[总体规格](../specs/m5.md) · [35 项验收原文](../specs/m5-acceptance.md) · [实施计划](m5-plan.md) · [部署预检](m5-deployment.md) · [M4 现场清单](m4-release.md#现场验证)

**暂缓门店发布。** 2026-12-30 用户已完成人工审核，确认不做设备用途模板，保留逐台配置及按首页恢复默认。审核后补测发现降权时待核收款可能阻塞点单，修复后已补自动化验证。人工审核未按 35 项逐条签收。未在客户机器安装服务、操作真实交易或执行物理断电，未验证远端 CI。

## 证据口径

2026-12-30，基于 ffb3b47 的 M5 归档版本，Windows x64、Node 26.15.1、pnpm 10.34.10。[全检](../../tooling/check.mjs)用时 435.3 秒，16 项 Node、58 个文件 380 项 Vitest、四档 Edge 348 项、[M4 恢复](../../tooling/m4-recovery.mjs)和 [M5 恢复](../../tooling/m5/restore.mjs)各四组、[日结进程中断](../../tooling/m5/dinner.mjs)两组通过。日志 `.local/test/m5-close.log` 未入库。另跑 [Electron 隐藏窗口](../../tooling/m5/electron-probe.mjs)和[独立运行包与服务包预检](m5-deployment.md)通过。

下表链接到可复查的测试。**本机**表示列出的路径在本机通过，**部分**表示另有业务分支未完整复现，**待现场**表示缺少目标设备或网络环境。所有编号都以验收原文为准，含 I04、I05、I06 各子项。模块断言不能替代完整页面流程。旧阶段测试只证明原有交易规则。复测时每项重建独立数据，拒绝路径逐项比对订单版本、余额、付款、库存、任务、成功审计与回执均不变，另查脱敏失败审计。

本机证据覆盖 19 项，另有 8 项部分覆盖、8 项待现场。部分覆盖包括恢复和凭据遗失、实体 PIN 输入、换班草稿和跨日、断网中的批准及审计对照、断公网配对与撤销、局域网信任链。现场用隔离的 Windows 主机、第二台终端和虚构门店副本复核，提前确认服务安装权限、可信证书及受控断电和恢复条件。

### 账号与会话

| 编号 | 状态与本机证据 | 复测重点 |
| --- | --- | --- |
| I01 | 本机 · [本地单次启用](../../apps/store-core/test/m51-session.test.ts)、[异址拒绝](../../tooling/m5/tls-probe.mjs)、[重启](../../tooling/e2e/m5-accounts.spec.ts) | 私网乙不能先占店主，重启无入口 |
| I02 | 本机 · [同名、晋升与管理边界](../../apps/store-core/test/m5-employees.test.ts)、[重置、停用与审计回滚](../../apps/store-core/test/m51-session.test.ts) | 两种管理岗位逐项复核，保留最后管理入口 |
| I03 | 部分 · [异址拒绝及旧码失效](../../tooling/m5/tls-probe.mjs)、[本地凭码恢复、旧码与旧会话](../../apps/store-core/test/m51-session.test.ts)、[恢复页面](../../tooling/e2e/m5-accounts.spec.ts) | 实际断公网、双重遗失及恢复前后经营数据对照 |
| I04 | 部分 · [强度和限流时钟](../../apps/store-core/test/m5-pin.test.ts)、[位数切换和保留期](../../apps/store-core/test/m5-employees.test.ts)、[跨端告警](../../apps/store-core/test/m51-session.test.ts)、[键盘和触摸模拟](../../tooling/e2e/m5-pin.spec.ts) | 实体键盘与触屏分别试 4 和 6 位，逐档解限、临时码与到期边界 |
| I05 | 部分 · [倒计时续用及换人](../../tooling/e2e/m54-recovery.spec.ts)、[草稿隔离、送厨与找零](../../tooling/e2e/m5-store.spec.ts)、[叫起、转并桌与取餐](../../tooling/e2e/m54-lock.spec.ts)、[锁屏清空实收](../../tooling/e2e/m54-recovery.spec.ts) | 三种换人入口、10 秒续用、冲突草稿、跨重启和日结、全部动作开关 |
| I06 | 本机 · [推送、轮询和失联换机](../../tooling/e2e/m54-recovery.spec.ts)、[会话切换和过期](../../apps/store-core/test/m51-session.test.ts)、[强退](../../apps/store-core/test/m5-employees.test.ts)、[订阅关闭](../../apps/store-core/test/m52-boundary.test.ts) | 两端同时登录、失联换机、临时批准不续乙会话、在途收款 |
| I07 | 本机 · [停用后冻结业绩与批准记录](../../apps/store-core/test/m52-boundary.test.ts)、[停用后交接](../../apps/store-core/test/m5-handoff.test.ts)、[收款和服务归属](../../apps/store-core/test/m51-principal.test.ts) | 停用历史批准人后逐笔核对批准记录、姓名和冻结业绩 |

### 岗位与批准

| 编号 | 状态与本机证据 | 复测重点 |
| --- | --- | --- |
| A01 | 本机 · [命令岗位表](../../apps/store-core/test/m5-access.test.ts)、[送厨和收款授权](../../apps/store-core/test/m52-boundary.test.ts)、[员工归属](../../apps/store-core/test/m51-principal.test.ts) | 周点菜、陈接手拆账，核收款人及原业绩 |
| A02 | 本机 · [开日、封存和报表隔离](../../apps/store-core/test/m52-boundary.test.ts)、[取餐交付](../../tooling/e2e/m54-lock.spec.ts) | 收银员逐个试管理入口与直调，再由经理封存 |
| A03 | 本机 · [撤权后旧页提交与重登入口](../../tooling/e2e/m54-recovery.spec.ts)、[交易时复验岗位](../../apps/store-core/test/m52-boundary.test.ts)、[旧会话拒绝](../../apps/store-core/test/m51-principal.test.ts) | 实机停在确认页降权，查付款为零和重登入口 |
| A04 | 本机 · [三模式改退与库存](../../apps/store-core/test/m52-boundary.test.ts)、[三种改退模式](../../apps/store-core/test/m53-approval.test.ts)、[双授权与提交](../../apps/store-core/test/m53-grants.test.ts)、[原改退规则](../../apps/store-core/test/adjustments.test.ts) | 触屏核两项明细、缺返还拒绝、只验证未执行及库存一次变化 |
| A05 | 本机 · [异机拒绝和过时午餐](../../apps/store-core/test/m52-boundary.test.ts)、[错端、改参和过期](../../apps/store-core/test/m53-grants.test.ts)、[原终端确认与取消](../../tooling/e2e/m5-store.spec.ts) | 用超时午餐原价复跑甲乙，核发起人与批准人 |
| A06 | 本机 · [经理全退逐笔自批](../../apps/store-core/test/m52-boundary.test.ts)、[本人复验与明确执行](../../apps/store-core/test/m53-approval.test.ts)、[命令绑定](../../apps/store-core/test/m53-grants.test.ts) | 经理本人全退撤单，15 秒内第二笔重新验证 |
| A07 | 本机 · [三种策略和独立退改批准](../../apps/store-core/test/m52-boundary.test.ts)、[交接与协助](../../apps/store-core/test/m5-handoff.test.ts)、[指定接收人](../../apps/store-core/test/m53-grants.test.ts)、[交接原规则](../../apps/store-core/test/m42-transfer.test.ts) | 三种策略、冒名接收、协助后另做退菜 |
| A08 | 本机 · [取餐快照隔离](../../apps/store-core/test/m52-boundary.test.ts)、[查看与复制独立批准、脱敏](../../apps/store-core/test/m53-approval.test.ts)、[联系方式原规则](../../apps/store-core/test/contact.test.ts)、[禁用直接复制及模拟剪贴板失败](../../tooling/e2e/m54-lock.spec.ts) | 实际拒绝剪贴板权限，查失败提示及日志 |
| A09 | 本机 · [双岗位生效时点与旧版本](../../apps/store-core/test/m52-boundary.test.ts)、[设置复验与追查](../../tooling/e2e/m5-store.spec.ts)、[模式变更](../../apps/store-core/test/m53-approval.test.ts)、[原设置规则](../../apps/store-core/test/settings.test.ts) | 店主、经理逐类测试生效时点、版本冲突与语言偏好 |
| A10 | 部分 · [倒计时、触屏与换人](../../tooling/e2e/m54-recovery.spec.ts)、[120 秒、15 秒与降权](../../apps/store-core/test/m53-grants.test.ts)、[事务回滚](../../apps/store-core/test/m53-approval.test.ts)、[重启失效](../../tooling/m5/restore.mjs) | 批准期间空闲、输入、换人和断网，核原号 |
| A11 | 部分 · [双岗位查询与历史冻结](../../apps/store-core/test/m52-boundary.test.ts)、[多维筛选与隐藏明细](../../apps/store-core/test/m53-audit.test.ts)、[人员操作](../../apps/store-core/test/m51-session.test.ts)、[日志脱敏与按订单查拒绝](../../apps/store-core/test/m53-approval.test.ts) | 两种管理角色逐项核员工变更前后值、原因、历史报表及失败日志 |

### 设备与重试

| 编号 | 状态与本机证据 | 复测重点 |
| --- | --- | --- |
| D01 | 本机 · [入口授权表](../../apps/store-core/test/m5-access.test.ts)、[HTTP 与订阅](../../apps/store-core/test/m52-boundary.test.ts)、[隔离演示](../../apps/store-core/test/m5-boundary.test.ts) | 两端分别清凭据后试所有入口，健康接口无店铺数据 |
| D02 | 部分 · [配对竞争、取消与五分钟边界](../../apps/store-core/test/m51-session.test.ts)、[配对页](../../tooling/e2e/m5-store.spec.ts) | 断公网，跨店试码，分别由店主及经理发码 |
| D03 | 部分 · [旧版衔接、撤销及失败回滚](../../apps/store-core/test/m51-session.test.ts)、[主副机跨年续期和到期](../../apps/store-core/test/m5-renewal.test.ts)、[设备页](../../tooling/e2e/m5-store.spec.ts)、[桌面重开](../../tooling/m5/electron-hidden.mjs) | 浏览器清站点数据、在线撤销、旧流水设备名 |
| D04 | 本机 · [六档时长、事件与语言](../../tooling/e2e/m54-recovery.spec.ts)、[策略隔离和持久化](../../apps/store-core/test/m51-session.test.ts)、[设备设置](../../tooling/e2e/m5-store.spec.ts) | 按本机首页恢复默认，复核各档计时和动作开关，伪造管理标识拒绝 |
| D05 | 本机 · [重启原号重放](../../apps/store-core/test/m54-race.test.ts)、[库存、任务、审计和异参](../../tooling/m5/restore.mjs) | 现场丢响应后登录原号复核，不再批准 |
| D06 | 本机 · [降权与撤机后原号核实](../../apps/store-core/test/m54-race.test.ts)、[换人只核实](../../tooling/e2e/m54-recovery.spec.ts)、[失效会话与回执](../../tooling/m5/restore.mjs) | 在途撤设备和降权分支，核实人与原收款人分开记 |
| D07 | 本机 · [提交前中断与手动重试](../../apps/store-core/test/m54-race.test.ts)、[重新批准](../../tooling/m5/restore.mjs) | 确认未写入前不重发，复核只成功一次 |
| D08 | 部分 · [证书和来源](../../apps/store-core/test/m52-entry.test.ts)、[版本及订阅](../../apps/store-core/test/m52-boundary.test.ts)、[回环 HTTPS](../../tooling/m5/tls-probe.mjs)、[静态入口](../../apps/store-core/test/m55-web.test.ts) | 实际信任链、旧版提示、错误目标与拒绝明文回退 |

### 协作、部署与恢复

| 编号 | 状态与本机证据 | 复测重点 |
| --- | --- | --- |
| L01 | 待现场 · [末份及并发叫起](../../apps/store-core/test/m54-race.test.ts)、[暂缓原规则](../../apps/store-core/test/holds.test.ts) | 双机按 H1–H5 重跑，核应收与任务 |
| L02 | 待现场 · [实收、争收与丢响应](../../tooling/e2e/m54-recovery.spec.ts)、[重启核实](../../apps/store-core/test/m54-race.test.ts) | 胜方锁屏重启，原号核一笔现金与找零 |
| L03 | 待现场 · [仅断订阅、乙离线与重登](../../tooling/e2e/m54-recovery.spec.ts) | 物理断乙局域网，甲保持可写 |
| L04 | 本机 · [017 升级、登记故障回滚、匹配密钥与旧账](../../apps/store-core/test/m5-upgrade.test.ts) | 用临时副本留存升级前后清单及旧版恢复结果 |
| L05 | 待现场 · [独立包](../../tooling/m5/bundle-probe.mjs)、[单实例与强退](../../apps/store-core/test/m55-instance.test.ts)、[隐藏窗口退出](../../tooling/m5/electron-probe.mjs)、[双端暂停及重启后乙收款](../../tooling/e2e/m54-recovery.spec.ts) | WinSW 服务未运行，须无人登录自启、可见桌面退出后乙交易及停启 |
| L06 | 待现场 · [M4 晚市回归](../../tooling/e2e/dinner.spec.ts)、[四档双端营业](../../tooling/e2e/m56-dinner.spec.ts)及[进程日结](../../tooling/m5/dinner.mjs) | 断公网两端实收、日结及重启对账 |
| L07 | 待现场 · [模拟输入](../../tooling/e2e/m5-pin.spec.ts)、[四档晚市](../../tooling/e2e/m4-trial.spec.ts) | 实体触摸、键盘、焦点、重复点击与跨桌尾差 |
| L08 | 待现场 · [日结原子性](../../apps/store-core/test/m47-closing.test.ts)、[进程强退恢复](../../tooling/m4-recovery.mjs) | 实机分测断网和受控断电，按原号核对 |
| L09 | 待现场 · [错密钥、恢复中断](../../apps/store-core/test/m54-restore.test.ts)、[隔离副本及重配](../../tooling/m5/restore.mjs) | 模拟识别备份后 1 笔 2740 分，仍须真实换机、隔离及人工对账 |

## 双机签收顺序

1. **准备。** 使用获授权的隔离 Windows 主机与主收银机甲、副收银机乙，记录主机是否与甲共机。仅用虚构松庭小馆数据，准备店主、经理林、服务员周与吴、收银员陈。登记构建号、包摘要、操作系统、证书有效期、终端版本、时区和网络拓扑。用已核准的服务包、最小权限账户及受保护数据目录。当前 WinSW 摘要已核，Authenticode 未签名，安装和分发须另行核准。不得开放 M4 演示入口。
2. **冷启动与退出。** 在批准安装后确认 Windows 服务自动启动，重启主机且无人登录 Windows，从乙用可信 HTTPS 核实服务可达。首次启用仅由主机本地创建店主。分别配对登录，关闭甲的可见 Electron，乙继续开单送厨。检查第二实例无法打开同库。记录服务状态、时间和乙的原命令号。
3. **停启。** 重新打开甲，先登记在途命令和待核现金。由获授权人员通过 Windows 服务管理器停止目标服务，观察两端暂停并禁止提交。启动同一服务，核对库、版本、配对和原订单。重新验证身份并先查原号，已成功只核实，未写入由原操作人重新鉴权后手动重试，仍未知则保持待核。记录停机、恢复时间与唯一流水。
4. **故障分段。** 先复位数据再争最后一份、叫起暂缓份和并发收款。单独阻断订阅，核 HTTP 刷新。再仅断乙的局域网，甲继续开单，乙明确显示旧数据且不可写。恢复乙，先核在途结果再刷新。另断公网保留局域网，甲乙重新登录，完成配对、批准、撤销和换人。
5. **晚市。** 零税 C12 白饭与炒饭各一份，甲送厨产生两项制作任务，乙核应收 2740 分、实收 3000 分、找零 260 分。确认收款后清台日结，重启查原批次净收 2740 分。另跑 [M4 晚市](m4-release.md)，复核同号座、跨桌分摊、尾差及四档截图，实体触屏与键盘各做一轮。
6. **日结中断。** 独立轮次在封存期间断网。受控断电仅由获授权现场人员在有可恢复备份的隔离设备上按现场安全规程执行。恢复后核对原号、桌台、现金、任务及批次，要求清台和封存全成或全无、封存快照最多一份。任何不一致均停止签收。

## 回退与换机

1. 先核待查交易，停服确认唯一写入进程退出。保存升级前一致副本、匹配的身份和联系方式密钥、配置与原版本。记录备份截止时间、审计序号和最后已核命令。密钥与证据分开保管。禁止仅复制正在写入的 SQLite 主文件。
2. 升级异常或密钥缺失、错配时关闭营业。无新增业务才可还原原版本及同一截止点的匹配副本，在隔离环境比对营业日、金额、库存、任务、审计、回执和联系方式。不可让旧版直接写入已升级的库，不得生成替代密钥绕过检查。
3. 有新增业务时保留新旧两份，先隔离旧主机并阻止重新上线。按备份截止点至停机区间逐笔核现金、付款、退款、订单和厨房任务。不得以旧库覆盖或自动补收。由店主和收银员共同登记差异、处理依据和结果。
4. 在隔离替代机核实一致性、菜单、桌台、岗位、金额与审计，保留设备名称和策略，废止所有会话、旧配对与待用配对码。甲乙分别验证旧凭据拒绝，再由店主在新主机本地恢复并逐台重配。核唯一主机可写后才可恢复营业。[模拟工具](../../tooling/m5/restore.mjs)仅支持本树虚构库，不能用于客户换机。

## 签收单与放行

每项按编号登记日期、构建、执行人岗位、设备、前提、故障时点、预期与实际、脱敏证据位置、差异、负责人及复测结果。保留必要的业务编号和时间，禁止附 PIN、恢复码、令牌、配对码、密钥或完整顾客资料。店主签恢复与对账，经理签授权和审计，服务员签桌台与协助，收银员签现金与日结，部署人员签服务启停、网络和回退。当前各岗位均未现场签收。

M5.6 在两个浏览器上下文中阻断外部请求，按服务员、收银员及店主分别操作，核对两项任务、收款 3000 分、找零 260 分、净收 2740 分。另在日结执行前及已提交回执未送达时分别强退进程，重启核对唯一封存批次。现场逐项记录缺口处理与复测，另列 M4 延续项 F04、F05、F06、F09 和试点 C05。未签收、存在重复交易风险、授权绕过、备份不可恢复或差异未核清时继续暂停发布。证据齐备后由发布负责人另行作出决定。
