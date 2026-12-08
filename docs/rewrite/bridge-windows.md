# Windows 宿主桥

## 前端接入

入口是 `https://app.superjlu.invalid/`。WebView2 通过 `WebResourceRequested` 从 exe 资源读取页面和脚本。CMake 构建时从共享前端和真实核心生成资源，再编入 exe。Windows 编译适配器接入共享设计令牌，去掉浏览器的 mock 宿主。页面脚本使用单独文件，CSP 只允许同源脚本，禁止直接发网络请求。通知正文由前端在无脚本的沙箱 iframe 中渲染。宿主只处理当前运行模式的内嵌主文档发来的桥消息。主框、子框和弹窗尝试打开外部 HTTP(S) 地址时，宿主把地址交给系统浏览器，并取消 WebView2 内的导航。

`window.chrome.webview` 由 WebView2 注入。发送 JavaScript **对象**，回复读取 `message` 事件的 `data`。每个请求使用独立数字或字符串 ID。参数按 `host.ts` 的方法声明放在 `args` 数组里。可选参数可以省略。二进制为标准 base64，成功的无返回值操作回复 `result: null`。

```js
chrome.webview.postMessage({ id: 1, op: 'info', args: [] })
chrome.webview.postMessage({ id: 2, op: 'store.set', args: ['session', { example: true }] })
chrome.webview.postMessage({ id: 3, op: 'ui.ready', args: [] })
```

```json
{"id":2,"ok":true,"result":null}
{"id":4,"ok":false,"error":{"code":"denied","message":"HTTP 目标不在允许名单中"}}
{"event":{"type":"command","name":"open-tab:schedule"}}
```

`on(listener)` 由前端注册，同一个消息监听器分发 `data.event`。窗口发出 `resume`、`pause`、`network`、`colorScheme`、`deepLink` 和 `command`。`ui.ready` 后宿主撤去启动遮罩，并发送初始联网状态、待处理深链接和托盘命令。托盘的「打开课表」与「同步」会唤醒已有窗口或重建 WebView。MSIX 注册 `superjlu://` 协议。同时运行多个桌面启动命令会激活已有窗口。

| 操作 | Windows 行为 |
| --- | --- |
| `info` | 报告系统版本、环境、主题、动效偏好和可用能力。桌面为 `windows`，CLI 和 MCP 为 `headless`。 |
| `http.request` | 系统 WinHTTP 和证书库。关闭 Cookie 管理和自动重定向。WinHTTP 无客户端 HTTP 响应缓存。头名小写，同名头各为一项，保留同名值的顺序。不同名称的头使用 WinHTTP 导出的顺序。整体超时涵盖传输及读取响应体。WinHTTP 解压 gzip/deflate，按解压后字节数检查 `maxBytes`，缺省 24 MiB。Brotli 等未解码响应及超限响应均返回 `io`。 |
| `store.get/set/delete/list` | 加密 KV，支持 `null`、布尔、字符串、数值、数组和对象。键名按契约校验。 |
| `prefs.get/set` | 键和值的格式与 `store` 一致，偏好文件以明文 JSON 保存。 |
| `legacy.list/read` | 使用相对于旧数据根目录的斜杠路径。读普通文件为 base64 字节，读 `.enc` 为解密后的 base64 字节。缺失返回 `null`。 |
| `image.decodeGray` | WIC 解 JPEG 或 PNG。像素为每行连续的 8 位灰度。传入 `{mask: "rgb-lt-50"}` 时按未预乘的三个颜色通道取值，全部小于 50 输出 0，其余输出 255。 |
| `open.url` | 打开 HTTP 或 HTTPS 的系统浏览器。`preferInApp: true` 返回 `unsupported`。 |
| `file.save/pick` | 使用系统保存和打开对话框。取消分别返回 `cancelled` 和 `null`。选择器支持扩展名、常见 MIME 与系统注册 MIME，并在读入前检查 `maxBytes`。 |
| `clipboard.write/read/clear` | Unicode 文本。敏感写入标记不进入 Windows 剪贴板历史、云同步和监控处理。到期时按剪贴板序列号核对，原写入内容仍在时才清空。其他进程暂时占用剪贴板时，宿主保留该次清除任务。计时由进程负责。 |
| `notify.permission/show/schedule` | MSIX 使用 Windows Toast，便携版使用带应用图标的 Shell 通知。批量重排保存加密计划，托盘进程运行期间投递。无偏移的 ISO 时间按北京时间解释，显式偏移按传入值解释。通知点击可以发出 `deepLink`。 |
| `widget.publish` | 托盘接收 v2、上海时区的快照，保存加密副本，显示今日课表和下一节课。`widgets` 启用共享核心的快照发布。`tray` 声明托盘入口。 |
| `ui.setChrome/ready/setBadge` | 更新原生底色、标题栏和任务栏角标。颜色接受 `#RGB` 与 `#RRGGBB`。首次就绪记录启动毫秒数。 |
| `ui.haptic`、`back.handled` | 返回 `unsupported`。 |

无窗口模式提供 HTTP、存储、迁移、图像、剪贴板和就绪操作。文件对话框、外链、托盘、通知和任务栏角标只在桌面可用。

## WinHTTP 响应头顺序

同一个 Windows 模拟器响应依次发送 `Set-Cookie: a=1`、`Location` 和 `Set-Cookie: b=2`。Windows CI 上，`WinHttpQueryHeaders` 的 CRLF 文本、线缆编码格式和 `WinHttpQueryHeadersEx` 都返回 `Location` 在两个 Cookie 之前。同名 Cookie 的两条记录及其先后顺序都在。这里保留冻结契约的响应结构，宿主契约 v1.1 允许采用 WinHTTP 导出的异名头顺序。详见 [Windows 对照运行](https://github.com/sweetcornna/SuperJLU-atlas/actions/runs/48011470263)。

## 启动与托盘

窗口和 WebView2 环境异步启动。应用、CLI 与 MCP 共用持久的 `webview2` 用户数据目录。任务栏最小化或关闭窗口时，WebView2 进入低内存状态并尝试挂起。托盘菜单的「仅保留托盘」彻底释放 WebView2，之后继续从原生课表快照显示课程并投递提醒。

到下一个学期边界或快照生成日起第 14 天的北京时间零点，托盘临时启动隐藏核心，从本地数据重新生成快照和提醒，再关闭 WebView2。启动时独立读取两份加密缓存，损坏的文件留到下次成功发布时替换。

定时提醒的待投递内容和已投递 ID 一起加密保存。系统暂时无法接收时，到点后 10 分钟内可以补发。便携版逐条提交气泡，Shell 报告气泡已显示后才接受对应的点击链接。

默认关闭登录时启动。便携版在托盘点「开机启动」切换，MSIX 的「开机启动设置」打开系统设置。两种方式启用后都从仅有托盘的状态开始。

托盘菜单按系统主题取设计系统颜色，文字、间距和圆角来自生成的令牌。系统 Toast 负责系统主题、文字布局和无障碍呈现，应用提供品牌图标、文案与跳转地址。

## 凭据和迁移

- Atlas 写入 `%LOCALAPPDATA%\SuperJLU\Atlas`。加密记录使用独立的 Credential Manager 服务名 `SuperJLU.Atlas`，用户名 `storage-key`。Windows 系统生成 32 字节密钥和每次写入的 12 字节 nonce。
- 旧版目录为 `%USERPROFILE%\.config\jlu-toolkit`。`XDG_CONFIG_HOME` 有值时读取其下的 `jlu-toolkit`。迁移仅打开旧数据用于读取。
- 已读本机 UV 缓存的 keyring 25.7.0 源码 `keyring/backends/Windows.py` 和仓库的 `jlu_toolkit/secure_store.py`。keyring 用 `CRED_TYPE_GENERIC`，主条目 `TargetName=jlu-toolkit`、`UserName=storage-key`。服务同名凭据冲突时，`_resolve_credential` 查找 `TargetName=storage-key@jlu-toolkit`。值是 32 字节密钥的 base64 文本。Windows 后端写 UTF-16 字节，旧条目读取兼容 UTF-8；写入数据长度按 UTF-16 code unit 计算。Atlas 以同种编码写入自己的服务名。
- `JLUT1` 文件为 `"JLUT1" + nonce[12] + ciphertext + tag[16]`。AES-256-GCM 的 AAD 是 UTF-8 编码的 `jlu-toolkit:<name>`，旧文件使用不带扩展名的记录名。测试向量由 Python `cryptography` 生成，使用固定公开测试密钥。

## CLI 与 MCP

`superjlu.exe mcp` 通过隐藏 WebView2 读取 UTF-8，每行一个 JSON-RPC 消息，回复各占一行，诊断走 stderr。其余参数传给 `core.cli.run(argv, io)`，支持 `out`、`err`、`prompt` 和退出码。Windows GUI 子系统允许启动时没有控制台窗口。使用 MCP 客户端或程序化调用时传入 stdio 管道。PowerShell 交互调用若要等待程序退出，可用 `Start-Process -NoNewWindow -Wait`。

CMake 将 `packages/core/dist/core.iife.js` 编入隐藏页。页面先建立 `globalThis.host`，再调用 `globalThis.SuperJLUCore.createSuperJLU`，初始化后运行 CLI 或 MCP。Windows CI 对同一份 IIFE 发起真实 CLI 帮助以及 MCP 初始化、工具列表请求。

Windows 记录核心存档读入时的文件标识和最后写入时间。CLI 和 MCP 写入后发出窗口消息，GUI 核对磁盘版本，再重建核心并读入新存档。提交时在进程间锁内比较版本，冲突以 `io` 返回，避免旧快照覆盖已提交的数据。原子替换前先刷新临时文件内容。冻结契约目前只支持整份存档写入，同时修改时需要核心提供合并与重新提交。

## 构建与测试

```powershell
cmake -S apps/windows -B build/windows-release -A x64 -DBUILD_TESTING=OFF
cmake --build build/windows-release --config Release --parallel
apps/windows/packaging/package.ps1 -Exe build/windows-release/Release/superjlu.exe -Output build/windows-package
```

需要 Node 26。CMake 从仓库根目录运行 `npm ci` 和核心构建，再用共享 UI 的真实核心构建配置生成 Windows 资源。构建调用系统 LZMS 压缩资源，WebView2 请求单个资源时才展开。CMake 从 NuGet 下载并验证固定 SHA-256 的 WebView2 SDK，链接静态 loader。MSVC Release 使用静态 CRT、面向大小的优化、全程序优化和链接裁剪。运行需要系统 Evergreen WebView2 Runtime。MSIX 默认未签名，Store Identity 和 Publisher 在注入发布值后使用。签名可设置 `SIGN_TOOL` 与 `SignPath`。打包脚本先核验 EXE 发布标记，再输出两个产物的 SHA-256。

构建从 `packages/core/src/allowlist.ts` 的 `HOST_ALLOWLIST` 生成 C++ 表。使用 `ATLAS_DEBUG_BRIDGE=ON` 构建后，可显式传入 `--simulator <数据目录> <端口>`。这时所有原生 HTTP 请求只允许 `http://127.0.0.1:<端口>`，并由真实核心将学校请求映射到该端口。普通启动继续使用核心生成的白名单。发布版去掉测试页面、模拟器入口和测试脚本。

Windows Actions 运行原生测试、WebView2 桥接自测、真实核心模拟器验收与内存启动对照，并上传截图和测试结果。浏览器参数对照以不同文件名启动同一 EXE，通过 runner 的机器策略给该文件配置实验参数，并从 WebView2 实际命令行记录生效项。

```powershell
python -m pip install cryptography keyring==25.7.0 psutil
cmake -S apps/windows -B build/windows-debug-bridge -A x64 -DATLAS_DEBUG_BRIDGE=ON
cmake --build build/windows-debug-bridge --config Release --parallel
ctest --test-dir build/windows-debug-bridge -C Release --output-on-failure
python apps/windows/tests/interop.py build/windows-debug-bridge/Release/atlas-native-tests.exe build/windows-debug-bridge/generated/interop
python apps/windows/tests/smoke.py build/windows-debug-bridge/Release/superjlu.exe build/windows-evidence
node apps/windows/tests/acceptance.mjs build/windows-debug-bridge/Release/superjlu.exe build/windows-evidence
python apps/windows/tests/local-flow.py build/windows-debug-bridge/Release/superjlu.exe
```

迁移验收用 v1 Python 写出合成资料，由 Windows Credential Manager 提供测试专用的主密钥。脚本通过 `XDG_CONFIG_HOME` 隔离旧目录，检查首启、重启与旧文件 SHA-256，并清理测试凭据。

普通启动日志为 `%LOCALAPPDATA%\SuperJLU\Atlas\startup.log`。CLI 和 MCP 使用同目录的 `startup-headless.log`。测试页使用自测输出目录的 `startup.log`。日志字段 `process_start_to_ui_ready_ms` 从 Windows 进程创建时间计时，止于宿主收到首次 `ui.ready`。同时记录环境创建、控制器创建与页面就绪的耗时，并分别测量首次创建数据目录和复用数据目录的冷启动。
