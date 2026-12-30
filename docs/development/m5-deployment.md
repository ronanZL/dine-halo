# M5 · 门店主机与离线预检

## 可信连接

默认仅监听 127.0.0.1。只有营业模式 `DINEHALO_ENV=store` 接受 `DINEHALO_TLS_HOST`，值限明确的私网 IPv4 或 127.0.0.1。Store Core 从本树 `.local/store/server.crt` 与 `server.key` 加载证书链和私钥，启动时核对有效期、地址和密钥。终端使用与证书 IP 一致的 HTTPS 地址，须由终端已信任的机构签发。缺件、地址不符或不受信任时停止，不绕过浏览器警告。禁止开放演示服务、开发代理和公网入口。店主初始化和恢复要求请求来自主机自身。

在激活本树工具链后，`pnpm shared` 再运行 `node tooling/m5/tls-probe.mjs`，可在参数中指定本机 OpenSSL 程序。只在回环地址上测试临时证书、不受信任连接、异址初始化和 Secure Cookie，不改系统证书库。不能替代真实双机验证。

[实施计划](m5-plan.md) · [验收 D08、L04–L09](../specs/m5-acceptance.md) · [客户安装规划](../product/store-operations.md#客户安装与运行)

## Windows 独立运行包与服务包

本树演练以 Windows x64、Node 26.15.1 和现有 pnpm 锁文件为准。激活本树工具链，安装锁定依赖并完成 `pnpm build` 后，可离线执行以下命令。只在本树创建包，不安装或启动 Windows 服务，不修改证书库或防火墙。M4 演示身份不可开放局域网。

```powershell
node --test tooling/m5/service.test.ts tooling/m5/bundle.test.mjs
node tooling/m5/bundle.mjs 51423 --probe
node tooling/m5/bundle.mjs 51423 --runtime-only
```

- `--probe` 每次使用新的 `.local/m5-bundle-*` 目录，执行包内 Node 与 Store Core，临时监听 127.0.0.1。进程使用独立环境，新建演练库和本地密钥。探测健康、初始化状态、匿名业务拒绝和收银页面及引用资源后结束进程。测试设置了 Node 文件读写范围。Worker、原生模块需要额外许可，Node 会打印权限警告。不得把演练目录当作可信沙箱或交付包。
- `--runtime-only` 生成 `.local/m5-runtime/`，不含 WinSW，保留 XML 供检查。输出目录已存在时拒绝覆盖。反复运行验证请使用 `--probe`。
- 服务和运行包都包含 `runtime/node.exe`、Store Core 及 Worker、收银终端静态资源、共享包与后端生产依赖，包括 better-sqlite3 13.2.0 的 Windows x64 原生模块。`bundle.json` 记录 Node 版本、摘要、依赖清单和可选的 WinSW 摘要。不得将开发库、`.env`、证书、私钥或客户数据混入包内。

### WinSW 服务预检

从 [WinSW v2.15.0 官方发布页](https://github.com/winsw/winsw/releases/tag/v2.15.0) 单独准备 `WinSW-x64.exe`，置于本树 `.tools/`。构建器核对 [GitHub 发布资产记录](https://api.github.com/repos/winsw/winsw/releases/tags/v2.15.0) 的 SHA-256 值 `224bc2a25e9a7897cd465fa77e1e042d8fe317e48ab45c6f8ae1f15452f8f99a`。缺件或摘要不符时停止，可单独生成运行包。

```powershell
node tooling/m5/bundle.mjs 51423 --service
node tooling/m5/service.ts 51423
```

第一条生成 `.local/m5-lab/`，已有目录不覆盖。包内 `DineHaloLab.exe` 与 `DineHaloLab.xml` 同名配套。第二条预检首次启动前的文件并输出 XML，端口限定在 49152–65535，未探测占用。包根已有 `.env` 或 `.local`、关键入口或原生模块缺失、空文件或链接时拒绝预检。

XML 使用包内 Node，按 `DINEHALO_ENV=store` 和默认宽松审批 `DINEHALO_APPROVAL_MODE=relaxed` 启动，默认仅监听回环地址，启动模式为自动。Store Core 按包根定位 `.local/store/` 中的数据和日志。部署时须限制服务账户的写入和密钥读取权限，单独配置可信连接。不得让交互用户替换服务程序或配置。

### 验证范围

2026-12-30 本树重新生成独立运行包 `.local/m5-runtime/` 和 Windows 服务包 `.local/m5-lab/`，各含 69 个生产包（含 Store Core）。按 SHA-256 比对两个应用及三个共享包的运行文件，均与本次构建一致。清单保存在 `.local/test/m5-*-sha256.json`，不入库。独立包隔离启动、SQLite 工作线程、匿名拒绝、前端资源、回环 HTTPS 和 Electron 隐藏窗口重开通过。PowerShell 已解析 XML，预检输出与生成文件逐行一致。WinSW 文件摘要匹配，Windows Authenticode 状态为 `NotSigned`。发布前仍需核准来源、签名及再分发条件。

未执行 WinSW。L05 仍需隔离主机验证服务账户、无人登录 Windows 自启、退出 Electron 后副收银机继续交易、服务停启后核对原库和回执、阻止双实例。另按 L04、L06–L09 复核迁移、匹配密钥、双机断公网、实体触控键盘、受控断电和换机重配。软件探测不能替代现场证据。
