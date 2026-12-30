# M5.5 主收银机 Electron 终端

本入口用于 Windows x64 隔离验证。门店核心服务独立运行并提供同版本收银网页。终端不创建服务，不打开 SQLite，也不在退出时停止门店主机。测试命令和日常启动入口分开，所有命令在本工作树根目录运行。

## 准备运行时

使用 [Electron 45.8.3 官方发布页](https://github.com/electron/electron/releases/tag/v45.8.3) 的 Windows x64 压缩包及 [SHA-256 清单](https://github.com/electron/electron/releases/download/v45.8.3/SHASUMS256.txt)。本树实测压缩包 SHA-256 为 `ecd177071a451c969516cc945187ea1c9dcd5c95804c852081e8d36a994c7600`。安装到空的本地目录，无需更新工作区依赖。不要覆盖运行中的文件。

```powershell
. .\tooling\activate.ps1
$dir = '.local/electron-45.8.3'
$zip = 'electron-v45.8.3-win32-x64.zip'
if (Test-Path -LiteralPath $dir) { throw 'Use an empty runtime directory' }
New-Item -ItemType Directory -Path $dir
Invoke-WebRequest -Uri "https://github.com/electron/electron/releases/download/v45.8.3/$zip" -OutFile "$dir/$zip"
$expected = 'ecd177071a451c969516cc945187ea1c9dcd5c95804c852081e8d36a994c7600'
if ((Get-FileHash -Algorithm SHA256 -LiteralPath "$dir/$zip").Hash -ne $expected) { throw 'SHA-256 mismatch' }
Expand-Archive -LiteralPath "$dir/$zip" -DestinationPath "$dir/runtime"
```

若本树已有上述已验证运行时，可直接运行下面的检查。Windows 的 `Get-AuthenticodeSignature` 对此次官方原版 `electron.exe` 返回 `NotSigned`。校验和只核对下载内容。发行签名、受控安装和升级仍需单独验收。

## 独立验证

```powershell
. .\tooling\activate.ps1
node --test tooling/m5/electron.test.mjs
node tooling/m5/electron-probe.mjs
```

第一条 Node 命令不依赖桌面运行时。第二条要求本树已按开发指南执行过 `pnpm build`，使用 `apps/store-core/dist` 和 `apps/pos/dist`。探针在 `.local/test/electron-*` 创建独立虚构门店、临时配置及浏览器资料，随机分配回环端口。不要直接运行 `electron-hidden.mjs`。

探针先用隐藏窗口初始化虚构店主，再关闭窗口，另起进程复用同一配置。第二次必须保留设备配对，重新登录后能获取授权快照和 WebSocket 刷新通知。两次都检查渲染器无 Node 全局对象、无法切换到账号试用页面或打开新窗口、未授权资源被拒绝。每次关闭后从独立的 Node 进程查询主机健康状态，最后才由测试清理流程关闭该临时服务。测试不会注册服务或修改证书信任。

## 启动主收银机

启动前确认门店核心服务已经以营业模式提供网页，核对具体主机地址和端口。下面的端口仅为示例。

```powershell
. .\tooling\activate.ps1
node tooling/m5/electron-start.mjs http://127.0.0.1:51423
```

异机示例为 `node tooling/m5/electron-start.mjs https://192.168.1.20:51423`。输入只含协议、规范 IPv4 地址和非默认端口，不带末尾斜线或路径。默认端口省略。仅 `127.0.0.1` 可走 HTTP。HTTPS 限于该回环地址及 `10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`。须核对门店主机和证书 IP，证书不可信时停止并检查配置，不退回明文。

终端固定打开该来源的 `/?store=1`，限制静态资源、业务 API 和事件地址，拒绝新窗口、重定向、下载及额外权限。渲染器使用沙箱和上下文隔离，禁用 Node、开发工具和 webview。相关设计依据见 [Electron 安全指南](https://www.electronjs.org/docs/latest/tutorial/security)、[导航事件](https://www.electronjs.org/docs/latest/api/web-contents)及[请求拦截接口](https://www.electronjs.org/docs/latest/api/web-request)。

正式入口将本机资料放在本树 `.local/electron-terminal`，各来源使用不同持久分区。改协议、主机、端口或清站点资料后不能沿用原配对。关闭前锁屏，核对待查交易。重开仍需登录。重复启动或地址、证书异常时先核对原窗口、主机健康和信任配置，勿自行启动第二个门店核心服务。

## 验收边界

2026-12-30 本树通过 3 项策略测试和 Windows 隐藏窗口探针。此次使用回环 HTTP、独立进程和虚构门店。未验证 Windows 无人登录自启、真实 WinSW 服务停止与恢复、私网现场证书、物理双机、可见窗口的触控和剪贴板、签名安装与实际断电。按 [L05–L09](../specs/m5-acceptance.md) 另行签收。
