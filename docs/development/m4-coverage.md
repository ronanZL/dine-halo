# M4 验收证据与待核项目

按[验收场景](../specs/m4-acceptance.md)的编号逐项查找自动化断言。下表记录测试范围，实际运行结果见[本机执行记录](../specs/m4-acceptance.md#执行记录)。多份脚本可以分段验证一项规则，不能推断整条业务路径已在同一次操作中跑通。

## 复跑与判断

- 从仓库根目录按[本地开发指南](local.md)准备 Node、pnpm 和 Edge。运行 `pnpm test` 验证 Store Core 与定价，运行 `pnpm test:e2e` 验证收银终端。完整门禁为 `pnpm check`，含编号及引用检查、全部回归和进程中断恢复。M5 及后续日常改动可用 `pnpm test:m4` 先跑晚市与恢复。
- 表中 `m4…` 和 `pickup.test` 链接到 Store Core 的临时库测试，`shares.test` 链接到定价测试，`recovery` 为独立子进程演练，其余链接到 Playwright 脚本。按链接打开文件，结合场景编号和断言内容定位。相邻阶段的测试标题不一定重复本行编号。
- 复跑某个场景可在共享包构建后运行 `pnpm exec vitest run apps/store-core/test/m47-closing.test.ts -t D08`。终端构建后可运行 `pnpm exec playwright test dinner.spec.ts`。四档视口为 1024×768、1280×800、1366×768 和 1920×1080，见[配置](../../playwright.config.ts)。
- 共 90 项，其中 5 项列出了差异或补验建议。末列的「—」表示核心预期有对应断言。替代金额、分段验证、模拟故障和需实体设备核验的范围见各行。金额以美元表示，接口用整数美分。

## 晚市贯穿样例

| 编号 | 可运行证据 | 自动化核对内容 | 差异或补验建议 |
| --- | --- | --- | --- |
| E01 | [m43-groups][]、[dinner][]、[trial-pos][]、[freeze-dining][] | 取消后重合、并发同号及重启后复验双入口。两账 21/25 美元，客流 4、厨票 4。 | — |
| E02 | [m45-sharing][]、[dinner][] | 核对三账 22、17.01、19 美元，12.01 美元只制作一份。 | — |
| E03 | [m46-settlements][]、[dinner][] | 首账交 25 找 3，重启余 36.01，拒绝解桌和日结。 | — |
| E04 | [m46-settlements][]、[dinner][] | 三笔交入 64、找零 5.99、净收 58.01，清台后封存。 | — |

## 桌台与合桌

| 编号 | 可运行证据 | 自动化核对内容 | 差异或补验建议 |
| --- | --- | --- | --- |
| T01 | [floor][] | 桌图六种视图、待叫起提示和切换前后交易状态。 | — |
| T02 | [floor][]、[m41-floor][]、[m45-sharing][]、[m47-dining][] | 3 人更正为 4 人，拒绝 0，拆两账仍为 4 人。 | — |
| T03 | [m41-floor][]、[m43-groups][] | 迁移旧桌不补造人数，合桌已知 2 人，补录后 5 人。 | — |
| T04 | [m42-transfer][]、[handoff][] | 转桌保留暂缓、座位、余额和原厨票，新任务指向目标桌。 | — |
| T05 | [m42-transfer][]、[pickup.test][]、[handoff][] | 同桌、占用、并发抢占、快单及预约直接操作均拒绝。 | — |
| T06 | [m43-groups][]、[merge][]、[review-dining][] | 两桌合前都有共享份和 1 号座，原份保留，两入口仍占用，桌图汇总一次。 | — |
| T07 | [m43-groups][]、[terminals][]、[review-dining][] | 转桌、合桌并交接，常规送厨跳过暂缓份，核对等待起点、叫起任务和位置。 | — |
| T08 | [m46-settlements][]、[m42-transfer][]、[m47-dining][] | 10 和 15 美元分账，收首账、转桌、复用及重启后续茶，余 17.50。 | — |
| T09 | [m43-groups][]、[m46-settlements][]、[m47-dining][] | 50 已付 20，合入另桌 80，只允许重分 110。 | — |
| T10 | [m43-groups][]、[merge][]、[m47-dining][]、[review-dining][] | 两桌独立部分付款后两次合解，从 A05 进入 A03·1 号座加茶，原付款不变，新增一份任务。 | — |
| T11 | [m43-groups][]、[m44-splits][]、[freeze-dining][] | 共享菜归属、跨桌分账分别阻止解除。同桌原单与续单合账不阻塞。 | — |
| T12 | [m46-settlements][] | E03 真正跨桌收款后重启，禁止解除，已收与剩余守恒。 | — |

## 服务员交接

| 编号 | 可运行证据 | 自动化核对内容 | 差异或补验建议 |
| --- | --- | --- | --- |
| H01 | [m43-groups][]、[merge][] | 合桌两入口与独立桌批量交接，重复目标去重。 | — |
| H02 | [m43-groups][]、[merge][] | 默认主桌、手选负责人、解除恢复及指定替代人。 | — |
| H03 | [m42-transfer][]、[handoff][] | 直接、接收人确认、经理批准，验证拒绝与审计。 | — |
| H04 | [m42-transfer][]、[handoff][]、[review-dining][] | 前台代录并收 80，按份归林 50、陈 30，另两种口径各归一人 80，原交易不变。 | — |
| H05 | [m42-transfer][]、[handoff][]、[m46-settlements][]、[handoff-review][] | 同桌有暂缓、已付与未付账、优惠审批及待核实流水，交接后付款、厨票和库存不变。 | — |
| H06 | [m42-transfer][]、[handoff][] | 代录、仅本人、逐笔授权、退菜另需审批，交接后旧授权失效。 | — |

## 拆并账与分摊

| 编号 | 可运行证据 | 自动化核对内容 | 差异或补验建议 |
| --- | --- | --- | --- |
| B01 | [m44-splits][]、[split][] | 白饭与炒饭按份移动，撤销后价款、厨票可核对。 | — |
| B02 | [m44-splits][]、[split][] | 漏分可保存不可收款，重复、伪造或越界份被拒。 | — |
| B03 | [m44-splits][]、[m46-settlements][]、[m47-dining][] | 三账付一合二，拒绝并入已结账。 | — |
| B04 | [m45-sharing][]、[m46-settlements][] | 27.40 均分为 9.14、9.13、9.13，首账收后两账保留。 | — |
| B05 | [m45-sharing][]、[shares][] | 茶对半分，奇数分保持固定承担顺序，重启保留。 | — |
| B06 | [m45-sharing][]、[m46-settlements][] | 折前 27.40、优惠 2、税 2.10，变更现价税后三账仍共 27.50。 | — |
| B07 | [m45-sharing][]、[shares.test][]、[trial-cash][] | 拒绝零应收独立成账、重复承担者、负数、超额和错误座位。合账保留全额优惠。 | — |
| B08 | [m46-settlements][]、[m46-adjustments][]、[shares.test][] | 重分仅用余款，已付菜价税锁定，等价改配例外。 | — |
| B09 | [m44-splits][]、[split][] | 首次送厨冻结整桌或按座模式，后续批次累加。 | — |
| B10 | [m44-splits][]、[split][]、[review-dining][] | 三份相同炒饭，点击、拖拽和键盘结果相同，跨座多选、整座与整账移动后核对份号和制作记录。 | — |
| B11 | [m44-splits][]、[m46-settlements][]、[settle][]、[m47-dining][] | 125 与 80 两桌合账、解除、再次合账，收 205。 | — |
| B12 | [m46-settlements][] | 合账后续茶 5，旧预览失效，付 205 后仅一桌结清。 | — |
| B13 | [m44-splits][]、[split][] | 125 中保存 65，交接重启恢复待分 60，未确认禁止收款。 | — |
| B14 | [m44-splits][]、[split][] | 改名转桌保持编号与 ID，拆并留来源账单。 | — |
| B15 | [m44-splits][]、[split][]、[dinner][] | 实收后合账、撤销重做、取消、非空账不可删，另测重置和空账删除。 | — |
| B16 | [m45-sharing][]、[shares][] | 四人三账，按人和按账分 60 后合计均 125。 | — |
| B17 | [m45-sharing][]、[shares.test][] | 指定参与人、比例、份额、指定金额和单人全付。 | — |
| B18 | [m45-sharing][] | 整桌、指定账、两菜、余款及跨桌五种范围，核对人数。 | — |
| B19 | [m45-sharing][]、[shares][] | 先付 50 的分配方案，余额三等分，超额无写入。 | — |
| B20 | [m45-sharing][]、[shares.test][]、[shares][]、[review-dining][] | 最大余数和手动尾差。第二账收 6.01 后重启，已付列只读，余额 6 可重分成 3 和 3。 | — |
| B21 | [m45-sharing][] | 跨桌三税率、免税与原优惠，净收 96 均分两账。 | — |
| B22 | [m45-sharing][]、[shares][] | 48 四等分，仅一份销售、制作和库存扣减。 | — |
| B23 | [m46-settlements][]、[shares.test][]、[trial-cash][] | 12 已付后余款分成 18 和 18，茶独立，另测含税余款 18.33 和全额优惠份重分。 | — |

## 改退与现金收款

| 编号 | 可运行证据 | 自动化核对内容 | 差异或补验建议 |
| --- | --- | --- | --- |
| C01 | [m46-settlements][]、[settle][] | 未送拦截与 9.14 美元交 9 拒绝、交 10 找 0.86 分别验证。 | — |
| C02 | [m46-adjustments][] | 先付后续茶、退未付份、重新确认与差异票。 | — |
| C03 | [m46-adjustments][]、[m47-cash][] | 付款前撤优惠再换饭，付款后冻结原单优惠并另开续单。 | — |
| C04 | [m46-adjustments][]、[m46-settlements][]、[trial-cash][] | 退净未付份或随后撤掉最后暂缓份进入待清台，跨桌余单可继续收款，无零元付款。 | — |
| C05 | [pickup.test][]、[m46-settlements][] | 58.01 加快单 5 和预约 8，模拟纽约时间次日 00:01 日结，跨批取餐不改 4 人、71.01 的旧报表。 | 实际门店跨午夜运行。 |
| C06 | [m46-adjustments][]、[m47-cash][] | 已收 33 后续点 3，分别投原账和新账，改座不出票，加价换饭余额 96.50。 | — |
| C07 | [m46-adjustments][] | 已付 12 后等价改配、单列配料与禁止改价退菜。 | — |
| C08 | [m46-settlements][]、[m46-adjustments][]、[m47-cash][] | 已付份追加备注，保护原座、做法、分配，拒绝退菜、整撤和删除。 | — |
| C09 | [m46-adjustments][] | 有税和免税两例，退未付优惠份只冲该份原税与优惠。 | — |
| C10 | [m46-adjustments][] | 按份和按账优惠排除部分已付，拒绝叠加及跳过审批。 | — |
| C11 | [m46-adjustments][] | 只重算受影响账，自定义分配变更退回待分，已收不变。 | — |
| C12 | [m46-settlements][]、[m47-cash][] | 交接后余款 92 与另一桌 29 合账，拒绝撤销。 | — |
| C13 | [settle][]、[settle-offline][]、[m46-settlements][]、[m47-cash][] | 待核实期间另一终端重收、改退、并入已付账及挪用原份均失败，独立账可收，重放后核实无重复。 | — |
| C14 | [m46-settlements][]、[settle][]、[trial-pos][] | 未归属、多账归属及最后一账受阻。英文触控定位待核份，独立账可付，送厨后指定账需再确认。 | — |
| C15 | [m46-settlements][]、[m45-sharing][]、[m47-cash][] | 31 交 20 拒绝，拆 20 和 11 后只付首账。 | — |
| C16 | [m46-settlements][]、[settle][] | 已付 33 后多选 31 与 29，交 100 找 40，余 32。 | — |
| C17 | [m46-settlements][] | 预选后另一端先付及第二账写入故障，均无部分入账。 | — |
| C18 | [settle][]、[m46-settlements][]、[dinner][]、[m47-cash][] | 阈值 50，31 交 100，找零 69。核对触控、空格、回车、手输和去重快捷键。 | — |
| C19 | [settle][]、[m46-settlements][]、[dinner][]、[m47-cash][] | 先收 33 再收 31，找 9，累计 64 余 61，三处历史入口可查同一流水。 | — |
| C20 | [m46-settlements][] | 并发独立账均成功，重叠单账和多账只有一笔提交。 | — |
| C21 | [m46-settlements][]、[settle][] | 未送归属改变或退菜使旧预览失效，账 ID 未变仍须重核。 | — |

## 清台与营业日

| 编号 | 可运行证据 | 自动化核对内容 | 差异或补验建议 |
| --- | --- | --- | --- |
| D01 | [m41-floor][]、[floor][] | 手动清台模式待清状态持久化，重启后拒绝重复开桌。 | — |
| D02 | [m41-floor][]、[floor][]、[m46-settlements][] | 自动释放、故障回滚、重试和重开。 | — |
| D03 | [m41-floor][]、[floor][]、[m47-dining][] | 4 人付 125 再续点 8，保留原会话，撤销续单仍须清台。 | — |
| D04 | [m43-groups][]、[merge][]、[m47-dining][] | 跨桌付款、6 人离开 3 人、腾桌再开和原菜叫起。 | — |
| D05 | [m43-groups][]、[merge][] | 漏选普通或暂缓份、无有效去处、最后一桌均拒绝。 | — |
| D06 | [m41-floor][]、[floor][] | 增客、离开、更正后累计 5 在座 2，越界拒绝并留痕。 | — |
| D07 | [m47-closing][]、[closing][]、[settle-offline][]、[m47-preview][] | 未结、未送、暂缓、未分和跨桌应收拦截。待核实重启后仍阻止另一端清台和日结，可查原命令。 | — |
| D08 | [m47-closing][]、[closing][] | 三种撤销独立计数，100 已收 60 退 40 后待清台，不新增收款。 | — |
| D09 | [m41-floor][]、[floor][] | 旧单不可续点、旧清台命令不影响重开。 | — |
| D10 | [m47-closing][]、[closing][] | 空桌拦截，确认前无副作用，批清复核已付未取及腾桌位置。 | — |
| D11 | [m46-settlements][] | 两单四账、三笔实收 205，交 210 找 5，客流 6、人均 34.17，草稿和重试不重复计数。 | — |
| D12 | [m46-settlements][]、[freeze-cash][] | 三账交 30、找 2.50。总额相等但原份、税惠、账头或收据行不一致仍阻止封存。 | — |
| D13 | [m47-closing][]、[pickup.test][] | 同日期重开、改配置后原分摊及交接转桌快照不变，跨批取餐不重复入账。 | — |
| D14 | [floor][]、[m41-floor][] | 待清台筛选、继续点餐、单桌和批量核对及失败审计。 | — |

## 并发、故障与恢复

| 编号 | 可运行证据 | 自动化核对内容 | 差异或补验建议 |
| --- | --- | --- | --- |
| F01 | [m46-settlements][]、[m44-splits][]、[merge][]、[m47-dining][]、[freeze-dining][] | 转合解桌、合账解除与共同收款的两种顺序、重分和重叠收款冲突。续单存在时原单变化使旧合桌预览失效。 | — |
| F02 | [m42-transfer][]、[m44-splits][]、[m46-settlements][]、[handoff][]、[split][]、[settle][] | 转桌、保存、跨桌合账与末笔收款丢回执，旧版本原号重放及同号异参。 | — |
| F03 | [m43-groups][]、[m44-splits][]、[m46-settlements][] | 回执、关联写入、第二账、自动清台释放前注入故障，重启核对。 | — |
| F04 | [settle-offline][]、[trial-launch][] | 模拟 HTTP 失联、丢响应与无 WebSocket 通知，重启后核对原结果并重试确认。 | 真实门店网络拔线及主机断电。 |
| F05 | [m40-upgrade][]、[recovery][] | 011 至 017 迁移故障回滚、旧回执、备份恢复、密钥缺失及配对恢复。 | 未测客户设备与真实交易库。 |
| F06 | [dinner][]、[pos][]、[quick][]、[pickup][] | 晚市 E01–E04 与单桌、快单、预约回归脚本。 | 实体触屏、键盘和实际设备分辨率验收。 |
| F07 | [m41-floor][]、[floor][] | 同版本继续点餐和清台竞争，重开后拒绝旧命令。 | — |
| F08 | [m41-floor][] | 过期批清及中途故障回滚，重试无重复释放。 | — |
| F09 | [m47-closing][]、[m47-preview][]、[closing][]、[settle-offline][]、[recovery][] | 旧预览过期、待核实收款阻塞、快照后故障、提交后进程退出、丢回执重试和成功审计。 | 真实门店断网和断电未测。 |
| F10 | [m43-groups][]、[merge][] | 腾桌后清台复用，重启重放不影响新客，同号换桌拒绝。 | — |

[freeze-cash]: ../../apps/store-core/test/m4-freeze-cash.test.ts
[freeze-dining]: ../../apps/store-core/test/m4-freeze.test.ts
[m43-groups]: ../../apps/store-core/test/m43-groups.test.ts
[dinner]: ../../tooling/e2e/dinner.spec.ts
[m45-sharing]: ../../apps/store-core/test/m45-sharing.test.ts
[m46-settlements]: ../../apps/store-core/test/m46-settlements.test.ts
[floor]: ../../tooling/e2e/floor.spec.ts
[m41-floor]: ../../apps/store-core/test/m41-floor.test.ts
[m42-transfer]: ../../apps/store-core/test/m42-transfer.test.ts
[handoff]: ../../tooling/e2e/handoff.spec.ts
[pickup.test]: ../../apps/store-core/test/pickup.test.ts
[merge]: ../../tooling/e2e/merge.spec.ts
[terminals]: ../../tooling/e2e/terminals.spec.ts
[m44-splits]: ../../apps/store-core/test/m44-splits.test.ts
[split]: ../../tooling/e2e/split.spec.ts
[shares]: ../../tooling/e2e/shares.spec.ts
[shares.test]: ../../packages/pricing/test/shares.test.ts
[m46-adjustments]: ../../apps/store-core/test/m46-adjustments.test.ts
[settle]: ../../tooling/e2e/settle.spec.ts
[settle-offline]: ../../tooling/e2e/settle-offline.spec.ts
[m47-closing]: ../../apps/store-core/test/m47-closing.test.ts
[closing]: ../../tooling/e2e/closing.spec.ts
[m40-upgrade]: ../../apps/store-core/test/m40-upgrade.test.ts
[pos]: ../../tooling/e2e/pos.spec.ts
[quick]: ../../tooling/e2e/quick.spec.ts
[pickup]: ../../tooling/e2e/pickup.spec.ts
[m47-preview]: ../../apps/store-core/test/m47-preview.test.ts
[m47-dining]: ../../apps/store-core/test/m47-dining.test.ts
[m47-cash]: ../../apps/store-core/test/m47-cash.test.ts
[handoff-review]: ../../tooling/e2e/handoff-review.spec.ts
[review-dining]: ../../tooling/e2e/review-dining.spec.ts
[trial-cash]: ../../apps/store-core/test/m4-trial-cash.test.ts
[trial-pos]: ../../tooling/e2e/m4-trial.spec.ts
[trial-launch]: ../../tooling/e2e/m4-launch.spec.ts
[recovery]: ../../tooling/m4-recovery.mjs
