# Bites 在 ChatGPT 里怎样被找到和使用

2026-12-26 · 美国市场 · [Bites 商业模式与 POS 对接](bites-research.md) · [功能地图](feature-map.md)

## 一个从未听过 Bites 的人怎样开始

[OpenAI 的插件帮助文档](https://help.openai.com/en/articles/20001256-plugins-in-chatgpt)区分发现、安装、连接和调用。顾客可逛插件目录，也可能在对话中看到与任务相关的插件建议。推荐会参考相关性、活跃使用、留存以及看到后实际使用的情况。平台没有承诺某个插件的展示量。可用性还受地区、账户和工作区限制。

[Bites 官网](https://withbites.com/)有[直达 ChatGPT 的链接](https://link.dcli.io/bitesgpt)，也建议顾客直接点名 Bites。打开详情后，按界面提示安装和连接，需要时登录授权。已安装的插件可由 ChatGPT 在相关任务中调用，也能由用户通过 @ 指定。顾客无须手工配置服务器。官网链接能带回已有访客，不能证明陌生顾客会在对话里自然发现它。

[Bites 发布稿](https://www.prnewswire.com/news-releases/bites-launches-on-chatgpt-unlocking-ai-powered-direct-ordering-for-restaurants-and-pos-platforms-302742535.html)举例用普通找餐需求开始。[创始人访谈](https://www.premjiinvest.com/blog/ceo-series-bites-food-delivery)说明其自有应用和 AI 助手都可带单。尚未查到 ChatGPT 主动推荐曝光、首次授权转化、成交占比或复购率的公开拆分。不能由可下单门店数推算流量。

## 组件如何配合

按 [OpenAI 插件架构](https://developers.openai.com/plugins/concepts/plugins)，插件是用户安装的功能包，可以包含技能说明、MCP 服务以及可选界面。MCP 是 AI 客户端发现和调用工具的通信协议。顾客看到插件，模型使用工具，餐厅通过业务接口收单。三者可以独立演进。

[Agent Ready 收录的 Bites 工具](https://agentready.co/connectors/bites)列出 `https://mcp.withbites.com` 和 OAuth。这是第三方记录，未登录实测，也未取得 Bites 私有接口文档。依据这份记录还原的流程如下。

| 阶段 | 工具或系统 | 需要区分的状态 |
| --- | --- | --- |
| 找店与选菜 | `searchRestaurants`、`getRestaurant` | 有搜索结果不保证当前时段可接单 |
| 核对选项 | `getItemModifiers`、`getCart` | 购物车有菜品时仍可能缺少必选项 |
| 结账 | `getCheckoutLink` | 在 Bites 网页完成付款，生成链接不等于扣款成功 |
| 传单 | Bites 与餐厅点餐系统或 [Stream 等合作方](https://www.streamorders.com/blog/stream-and-bites-bring-conversational-restaurant-ordering-to-chatgpt) | 付款和门店接单分别确认，不能据此推断餐厅实现了 MCP |
| 售后与复购 | `getOrderStatus`、`reorder` | 复购时仍应核对现价与可售情况 |

## DineHalo 已采纳的方向

- **合作与自建并行**。评估接入 Bites，同时自建对话点餐能力。尚未达成合作。跨店市场暂缓。
- **先做自营菜单**。第一版打通传统网页菜单、报价、确认、幂等提交和查单。第二阶段再做对话入口，复用同一套交易规则。首个 AI 演示仍为双语菜单迁移与试算。
- **产品和技术定位**。面向餐厅整合收银、支付、自营点餐、AI 点餐和顾客复购。长期让外部助手也能调用已授权的交易能力。

## 验证顺序

1. 测试发现。用美国可用地区的未安装账户，分别尝试普通找餐、明确要求下单、点名 Bites。记录网页搜索结果、插件建议和实际调用，三类分开统计。安装后另测自动调用与 @ 指定。记录地区、日期和账户状态。
2. 测试价值。用同一家店的同一份订单，比较熟客单品复购和四人复杂套餐。记录最终应付、完成时长、改错次数、授权与付款页流失。没有真实试点前只做模拟，付款前退出。
3. 测试增量。区分餐厅链接带来的熟客、Bites 自有渠道和可证实的 ChatGPT 自然发现。无法归因时记未知。向合作方索取来源字段、漏斗数据和结算样本。以新增成交、每单净收入和复购判断价值。
