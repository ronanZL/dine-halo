# 收银终端（POS Terminal）

本应用对应[项目术语表](../../docs/architecture/system-design.md#项目术语)中的收银终端。主收银机和副收银机是运行它的岗位设备。M5 由 Store Core 托管营业网页，Electron 外壳在 tooling/m5。

- src/api.ts 用 TanStack Query 获取 Store Core 的业务快照，WebSocket 触发刷新或通知锁屏，HTTP 轮询兜底。Zustand 只维护导航，选配与收款输入是临时草稿。不得另建订单副本或直接连接数据库。
- 计价预览复用 pricing，服务端重验。失联暂停操作，结果未知保留原命令，重试不得换号。新增动作检查键盘、触控、重复点击和丢回执。
- 按[分级验证](../../docs/development/ai-workflow.md#分级验证)选择浏览器用例。局部修改核对受影响屏幕，L3 由主 Agent 在根运行 `pnpm check`，界面变更抽查 test-results 内四档关键截图。同步验收与规格。
