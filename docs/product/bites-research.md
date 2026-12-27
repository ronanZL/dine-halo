# Bites 如何让 AI 订单进入餐厅 POS

后续专题见 [Bites 在 ChatGPT 里怎样被找到和使用](bites-chatgpt.md)，含 DineHalo 已采纳的渠道策略。

**DineHalo 产品调研 · 2026-12-26 · 美国市场**　[项目首页](../../README.md) · [订单中心](order-center.md) · [菜单设计](menu-and-items.md)

**结论**　Bites 将顾客找店、组单的入口接到餐厅现有的直接订餐渠道。餐厅有机会避开传统外卖市场的按比例佣金，仍要考虑引流、收款、售后和履约成本。对 DineHalo，优先建设餐厅自营网页与外部渠道共用的菜单、报价、订单确认和进度查询能力。Bites 值得作为未来渠道伙伴评估，首店上线不依赖它。

本文依据公开资料。未登录商户后台、未实付下单、未取得合作合同或私有接口文档。案例中的 DineHalo 接口及流程是设计建议。

## 1. 公司与产品

| 问题 | 查证结果 |
| --- | --- |
| 具体是哪家公司 | 美国旧金山湾区的 [Bites](https://withbites.com/)，[服务条款](https://withbites.com/terms-of-service)列出 Delivery Collective Inc.，美国 [App Store](https://apps.apple.com/us/app/bites-food-delivery/id6478029920) 的开发方为 Delivery Collective。产品同时有网页、移动应用和 AI 入口。 |
| 创始团队 | 据 [TechCrunch 专访](https://techcrunch.com/2026/12/08/grubhub-co-founders-ai-native-food-ordering-startup-bites-raises-6-million/)，公司创立于 2024 年。Bala Subramaniam 与 Deepak Tirumalasetty 有 Instacart 产品及工程背景，Grubhub 联合创始人兼前 CEO Matt Maloney 后加入创始团队。[投资方 Premji Invest](https://www.premjiinvest.com/blog/why-premji-invest-invested-in-bites-food-delivery)说明 Maloney 负责市场拓展、餐厅关系及 POS 合作。 |
| 关键进展 | 2026 年 4 月 15 日[发布 ChatGPT 点餐](https://www.prnewswire.com/news-releases/bites-launches-on-chatgpt-unlocking-ai-powered-direct-ordering-for-restaurants-and-pos-platforms-302742535.html)。5 月 14 日 [Stream 公布合作](https://www.streamorders.com/blog/stream-and-bites-bring-conversational-restaurant-ordering-to-chatgpt)。12 月 8 日[Bites 宣布](https://www.prnewswire.com/news-releases/bites-founded-by-grubhubs-former-ceo-and-instacart-alums-reaches-130-000-restaurants-nationwide-and-secures-new-funding-led-by-gv-302960700.html)完成 GV 领投的 600 万美元种子轮。 |
| 覆盖范围 | 12 月公告称美国可下单的门店超过 13 万家。该数字来自公司，不能推算逐店签约数、直接 API 接入数、付费商户数或每月有订单的活跃门店数。 |
| 中餐及加拿大 | 官网提供 [Chinese 分类](https://withbites.com/merchants?q=Chinese)。本轮资料没有给出北美独立中餐门店数量、中文做法识别准确率或加拿大全国可用性。 |

**入口核验**　[Bites 官网](https://withbites.com/)明确标记 ChatGPT 已上线，其他助手列为后续计划。[PAR 的伙伴页](https://partech.com/partner-ecosystem/partner/bites-ai)提到 Claude 等平台，不能据此认定所有入口都已普遍开放。也未找到可核验的按入口订单占比，无法判断 ChatGPT 是否为其主要流量来源。

## 2. 绕过了什么

传统外卖市场将发现餐厅、交易处理、顾客关系与配送放在一起。Bites 重新组合这几项服务。这个思路也体现在[投资方的商业分析](https://www.premjiinvest.com/blog/why-premji-invest-invested-in-bites-food-delivery)中，投资方对增长的判断需要与运营数据分开评估。

| 环节 | Bites 路径 | 餐厅仍需确认 |
| --- | --- | --- |
| 找店 | 顾客从 Bites 自有入口或 ChatGPT 搜索附近餐厅，也可直接指定常吃的店 | 谁决定曝光和排序，新客究竟来自哪里 |
| 点菜 | 读取菜单、价格、可选做法、可售状态，维护购物车 | 菜品和选项映射、时段价与售罄生效延迟 |
| 付款 | 顾客核对费用后结账。不同合作方式可能使用不同支付通道 | 谁是收款主体，谁承担手续费、拒付、退款及客服 |
| 接单 | 通过 POS 或既有订餐渠道送达门店，可经中间服务同步状态 | 何时视为门店确认，谁处理重复、断网、拒单 |
| 履约 | 顾客自取，或协调现有配送运力 | 司机费用、超时、赔付、售后归属 |
| 复购 | Bites 宣传商户和 POS 能保留直接顾客关系 | 实际回传字段、授权用途、留存及删除机制 |

订单可以不经过 DoorDash 或 Uber Eats 的交易市场，同时仍使用第三方司机。独立购买配送是真实存在的商业模式，例如 [DoorDash Drive On-Demand](https://merchants.doordash.com/en-us/products/drive-on-demand) 支持商户自有渠道按次购买配送。这不证明 Bites 的每一笔配送都使用 DoorDash。根据 [Pizza Marketplace 的采访](https://www.pizzamarketplace.com/articles/how-bites-is-looking-to-rewrite-the-economics-of-online-food-ordering/)，湾区有自有运力，也会调用第三方司机。

**最有说服力的场景是熟客复购。** 已知道餐厅名字的顾客只需说出上次的订单及本次改动，双方都可能减少重复获客的开支。首次尝试陌生餐厅的用户仍看重选择、评价、优惠及履约保障。[The Verge 的报道](https://www.theverge.com/ai-artificial-intelligence/1005726/doordash-ai-agentic-food-delivery-bites)也记录了 CEO 对指定餐厅场景的偏好。

## 3. 从 AI 对话到真实交易

### 顾客侧能查到什么

[第三方目录 Agent Ready](https://agentready.co/connectors/bites)记录的 Bites MCP 工具说明展示了一条具体路径。MCP 是让 AI 客户端调用外部工具的协议。下表用于理解顾客端交互，不能当作面向 POS 厂商开放的接口合同。

| 动作 | 目录中可见的工具 | 关键区别 |
| --- | --- | --- |
| 找店、读菜单 | `searchRestaurants`、`getRestaurant` | 指定实际分店后再核价 |
| 读取选项、查看购物车 | `getItemModifiers`、`getCart` | 单品、规格、加料和数量应保留结构 |
| 建立购物车并取得结账链接 | `getCheckoutLink` | 目录所述路径跳转 Bites 网页付款，生成链接不表示付款成功 |
| 查询与复购 | `getOrderStatus`、`reorder` | 复购要再验证今天的价格与可售状态 |

[公司发布稿](https://www.prnewswire.com/news-releases/bites-launches-on-chatgpt-unlocking-ai-powered-direct-ordering-for-restaurants-and-pos-platforms-302742535.html)强调在 ChatGPT 内完成点餐体验。第三方目录显示过网页结账流程，因此不能承诺当前每种客户端都在对话框内扣款。还应区分 AI 已生成购物车、顾客已付款、门店已接单和厨房已出餐。

### POS 侧有哪些证据

- [Stream 官方说明](https://www.streamorders.com/blog/stream-and-bites-bring-conversational-restaurant-ordering-to-chatgpt)明确列出实时菜单同步、Modifier 和价格支持、向支持的 POS 写入订单及门店配置。合作可以经过一家已连通多款 POS 的中间服务。
- [Deliverect 美国集成页](https://www.deliverect.com/en-us/integrations/bites)说明其 Bites 对接支持菜单同步、接入 POS 和订单状态回传，且该路径要求订阅双方服务。需要单独核算连接成本。
- [PAR Technology 合作目录](https://partech.com/partner-ecosystem/partner/bites-ai)列出了 Bites AI。目录能证明有合作入口，门店的实际版本、渠道、支付方式仍要核实。
- [TechCrunch](https://techcrunch.com/2026/12/08/grubhub-co-founders-ai-native-food-ordering-startup-bites-raises-6-million/)提到餐厅网站和 POS 两类入口。[12 月公司公告](https://www.prnewswire.com/news-releases/bites-founded-by-grubhubs-former-ceo-and-instacart-alums-reaches-130-000-restaurants-nationwide-and-secures-new-funding-led-by-gv-302960700.html)同时提到 POS 直连与 AI 自动化。公开信息没有给出各路径占比，也没有证据表明每家店都通过相同 API 接入。

[Bites 的 POS 合作页](https://withbites.com/pos-partners)主打订单走商户现有交易渠道、支付收入和顾客资料。页面提供申请表及 contact@withbites.com，没有列出公开分成公式或可直接使用的完整接入规范。[服务条款](https://withbites.com/terms-of-service)标注更新于 2023 年，提到 Stripe 等支付服务商。不能据此认定所有 2026 年交易均由同一主体收款，或 DineHalo 必然能获得支付分润。

## 4. 谁付钱，商家能省多少

**最需要向商务方核实的分歧是商户侧固定费用。** 公开材料没有一致答案。

| 证据 | 收费描述 |
| --- | --- |
| [12 月 8 日公司公告](https://www.prnewswire.com/news-releases/bites-founded-by-grubhubs-former-ceo-and-instacart-alums-reaches-130-000-restaurants-nationwide-and-secures-new-funding-led-by-gv-302960700.html)及[美国 App Store 介绍](https://apps.apple.com/us/app/bites-food-delivery/id6478029920) | 顾客每单付 Bites $1，商户接单免费。税、小费和配送另计。公司称不对餐厅直销菜单加价。 |
| [Bites 餐厅合作页](https://withbites.com/restaurants)和 [PAR 伙伴页](https://partech.com/partner-ecosystem/partner/bites-ai) | 面向餐厅展示 $1 固定单费，PAR 明确写为餐厅承担。 |
| [TechCrunch 同日采访报道](https://techcrunch.com/2026/12/08/grubhub-co-founders-ai-native-food-ordering-startup-bites-raises-6-million/) | 写作餐厅与顾客各付 $1。 |
| [The Verge 10 月采访](https://www.theverge.com/ai-artificial-intelligence/1005726/doordash-ai-agentic-food-delivery-bites) | 通常由顾客承担 $1，也有餐厅代付。 |
| [Food On Demand 更正说明](https://foodondemand.com/12082026/bites-raises-6m-to-expand-commission-free-ordering-model-nationwide/) | 报道中的 $6.99 配送总费用已经包含 $1 Bites 费，不能在该例上重复加收。 |

可能有定价调整、商户补贴或渠道差异，原因未证实。评估时分别索取顾客结账页、商户结算单和 POS 合作条款。不能把“零比例佣金”直接计为“零成本”。

### 用一张 $30 的餐单比较

[DoorDash 美国公开价](https://merchants.doordash.com/en-us/pricing)适用于符合条件、在美国有 75 家或更少门店的相关计划。自取 6% 要求遵守含店内同价在内的条件。以下为美元演算，以相同菜品小计比较，暂不计税和小费。

| 渠道 | 自取 | 配送 |
| --- | ---: | ---: |
| DoorDash Marketplace 商户佣金 | $1.80（6%） | $4.50 / $7.50 / $9.00（15% / 25% / 30%） |
| Bites 商户固定费情景 | $0 或 $1 | $0 或 $1 |
| 仅比较上述收费时的差额 | $0.80 至 $1.80 | $3.50 至 $9.00 |

DoorDash 表示市场佣金已覆盖信用卡处理、获客展示、客服及相关配送服务。上表最后一行只是费用差额。假如一笔自取订单由餐厅付 $1，再另付假设的 $1 支付或接入成本，总计 $2，已比 $1.80 多 $0.20。若配送由顾客另付，餐厅也要看最终到手价是否影响购买意愿。DoorDash 自身也提供免佣但收支付处理费的自营在线点餐产品，应一并比较。

**独立媒体样本**　[The Verge](https://www.theverge.com/ai-artificial-intelligence/1005726/doordash-ai-agentic-food-delivery-bites)用 ChatGPT 的 Bites 入口测试披萨和饮料，含税费、小费与配送的总价为 $56.73，DoorDash 同单为 $70.29。差额 $13.56，约 19.3%。其中披萨本身相差 $11。顾客节省的金额不能当作餐厅多赚的利润，更不能外推为全部餐厅的平均值。

## 5. 规模与风险

- **入网和活跃要分开。** 10 月 [The Verge](https://www.theverge.com/ai-artificial-intelligence/1005726/doordash-ai-agentic-food-delivery-bites) 报道湾区约 300 家签约餐厅，12 月初 [Pizza Marketplace](https://www.pizzamarketplace.com/articles/how-bites-is-looking-to-rewrite-the-economics-of-online-food-ordering/) 提到约 10 万家已索引餐厅，12 月 8 日公司宣布逾 13 万家可下单门店。地域、时间和定义不同，不宜据此绘制签约增速曲线。
- **授权和下架。** [The Verge](https://www.theverge.com/ai-artificial-intelligence/1005726/doordash-ai-agentic-food-delivery-bites)报道 DoorDash 曾提醒部分商家核查是否被列入 Bites。Bites 称有部分下架请求来自早期演示遗留条目。这是双方说法。DineHalo 可要求每店主动启用、随时暂停，记录门店、授权范围和生效时间。
- **顾客资料。** 个别受访商户称能直接联系顾客。[Bites 隐私政策](https://withbites.com/privacy-policy)也描述了平台收集和使用数据的情况。合作前要确认履约数据与营销同意各自的范围。
- **验证空白。** 未核实每店订单密度、AI 入口成交比例、退款率、实际毛利、门店获客成本和对中餐套餐的准确率。融资和目录覆盖均不能回答这些问题。

## 6. DineHalo 的产品选择

**建议选择合作与自建并行，先后有别。** 首版继续做完整堂食与自营网页。把渠道接入需要的规则验证、报价、订单确认做成共用能力。先用一个门店的自取订单验证，之后评估 Bites 或其他 AI 渠道。没有试点和真实流量前，暂缓跨餐厅搜索市场、广告排序和自建骑手网络。

| 路线 | 价值 | 首次验证 |
| --- | --- | --- |
| 自营网页提供对话点餐 | 先服务知道店名的熟客，使用餐厅自己的菜单、支付与订单记录 | 同一单用网页手点和自然语言录入，核对价格和厨房票 |
| DineHalo 作为 Bites 的 POS 合作方 | 有机会接触外部流量，门店保留现有操作习惯 | 获取门店准入条件、技术文档、结算样本和测试环境后再排期 |
| 将同一能力开放给其他 AI 助手 | 降低对单一入口的依赖 | 单店完成授权、价格校验、支付确认和查单后再扩展 |

### 建议的门店交易流程

1. 店长主动启用渠道，指定菜单版本、销售时段、取餐方式、备餐时间和可售商品。
2. AI 根据门店返回的菜号与选项生成草稿。缺必选项先追问。没有明确依据的价格、做法和过敏原信息交给门店确认。
3. 云端使用与收银端相同的计价规则生成可过期报价。列清菜价、加价、税费、渠道费、取餐时间，顾客确认后才提交。价格变更或售罄需要重新征得确认。
4. DineHalo 云端用渠道订单号防止重复提交。本地 Windows Store Core 主动接收订单，复查可售份数、时段与门店状态，确认落单后才生成厨房任务。
5. 收款和接单分别保存结果。预付订单核验支付结果，不再收一次。门店失联时停止承诺新单。已扣款但门店未接单时，进入待查、撤销或退款流程，恢复联网不盲目补做。
6. 将出齐、交付及异常回传。取餐台按履约方式展示，订单中心另存顾客入口、接入方、原始单号、费用承担方、支付引用和审计记录。没有来源证据时标记未知，避免将所有 Bites 订单计为 ChatGPT 订单。

### 用一笔中餐订单做演示

顾客要求两份 C12 左宗鸡午餐，一份换炒饭、免葱，另一份白饭，两份酱另放，20 分钟后自取。按[项目菜单样例](menu-and-items.md)，两份汤都必选但顾客还没说。系统先追问每份的汤，确认后再报价。

| 核对项 | 期望 |
| --- | --- |
| 第一份 | 炒饭、免葱、蛋花汤、酱另放，$12.95 + $1.50 |
| 第二份 | 白饭、酸辣汤、酱另放，$12.95 |
| 折前未税小计 | $27.40。模拟数据，Bites 的实际收费不计入菜品小计 |
| 异常 | 剩一份时拒绝整批直接送厨。重复通知不多做，门店未接单时不向顾客声称已接单 |
| 经营报表 | 分别比较同店自营网页、Bites、传统市场的净收入、复购、退款、人工纠错和履约成本 |

### 合作前值得向 Bites 核实的七件事

1. 小型或尚未规模化的 POS 厂商能否接入？首批门店数量、美国地区、加拿大计划及认证周期是什么？
2. 能否提供测试门店、菜单与订单规范、事件回调样例及签约前的测试环境？是否必须经过收费中间商？
3. 复杂中餐套餐、逐份做法、中英文别名、付费替换、限量售罄和渠道时段价如何映射？
4. 顾客、餐厅、POS 厂商各付哪些费用？能否给出一笔自取和一笔配送的实际脱敏结算单？
5. 谁收款、谁结算、谁处理拒付和退款？能否沿用 POS 的线上收单关系？门店已有的线下读卡器接入不能替代此验证。
6. 断网、超时、拒单、重复通知、骑手延迟如何分责？能否区分原始 AI 入口、Bites App 和网站？
7. 门店如何启用和退出？顾客联系信息、营销授权、数据删除与订单导出各有哪些约束？

**建议决策标准**　对比同一门店、相近时段、相似客单的真实结算单。分别记录新客与熟客、自取与配送。扣除餐厅承担的支付、渠道、配送补贴、退款和人工处理成本后，再判断每笔订单是否值得迁移。优先验证厨房收到的内容是否正确，随后看增量订单及复购。
