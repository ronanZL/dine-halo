# 收银终端（POS Terminal）

本应用对应[项目术语表](../../docs/architecture/system-design.md#项目术语)中的收银终端。主收银机和副收银机是运行它的岗位设备。M1 使用浏览器，Electron 桌面应用属于交付规划。

- src/api.ts 用 TanStack Query 获取 Store Core 的业务快照，WebSocket 触发刷新，轮询兜底。Zustand 只维护导航，选配与收款输入是临时草稿。不得另建订单副本或直接连接数据库。
- 计价预览复用 pricing，服务端重验。失联暂停操作，结果未知保留原命令，重试不得换号。新增动作检查键盘、触控、重复点击和丢回执。
- 在仓库根运行 `pnpm test:e2e`，检查 test-results 内四种横屏的关键截图，界面改变同步验收与规格。
