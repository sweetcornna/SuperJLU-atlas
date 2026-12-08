# Windows 宿主桥

## 前端接入

入口是 `https://app.superjlu.invalid/`。WebView2 通过 `WebResourceRequested` 从 exe 资源读取页面和脚本。构建优先使用 `packages/ui/dist/index.html` 所在目录。独立构建还可以用自带占位页。页面脚本使用单独文件，CSP 只允许同源脚本，禁止直接发网络请求。通知正文由前端在无脚本的沙箱 iframe 中渲染。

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

`on(listener)` 由前端注册，同一个消息监听器分发 `data.event`。窗口发出 `resume`、`pause`、`network`、`colorScheme`、`deepLink` 和 `command`。`ui.ready` 后宿主显示 WebView，并发送初始联网状态。托盘命令包括 `open-tab:schedule` 和 `sync`。MSIX 注册 `superjlu://` 协议。同时运行多个桌面启动命令会激活已有窗口。

| 操作 | Windows 行为 |
| --- | --- |
| `info` | 报告系统版本、环境、主题、动效偏好和可用能力。桌面为 `windows`，CLI 和 MCP 为 `headless`。 |
| `http.request` | 系统 WinHTTP 和证书库。关闭 Cookie 管理和自动重定向。WinHTTP 无客户端 HTTP 响应缓存。头名小写，同名头各为一项，保留同名值的顺序。不同名称的头使用 WinHTTP 导出的顺序。整体超时涵盖传输及读取响应体。 |
| `store.get/set/delete/list` | 加密 KV，支持 `null`、布尔、字符串、数值、数组和对象。键名按契约校验。 |
| `prefs.get/set` | 键和值的格式与 `store` 一致，偏好文件以明文 JSON 保存。 |
| `legacy.list/read` | 使用相对于旧数据根目录的斜杠路径。读普通文件为 base64 字节，读 `.enc` 为解密后的 base64 字节。缺失返回 `null`。 |
| `image.decodeGray` | WIC 解 JPEG 或 PNG。像素为每行连续的 8 位灰度。 |
| `open.url` | 打开 HTTP 或 HTTPS 的系统浏览器。`preferInApp: true` 返回 `unsupported`。 |
| `file.save/pick` | 使用系统保存和打开对话框。取消分别返回 `cancelled` 和 `null`。选择器支持扩展名、常见 MIME 与系统注册 MIME，并在读入前检查 `maxBytes`。 |
| `clipboard.write/read/clear` | Unicode 文本。敏感写入标记不进入 Windows 剪贴板历史、云同步和监控处理。到期时按剪贴板序列号核对，原写入内容仍在时才清空。计时由进程负责。 |
| `notify.permission/show/schedule` | Windows 托盘气泡接入系统通知。`permission` 报告气泡接口可用性，实际提醒由系统通知设置决定。批量重排替换旧计划，运行期间投递，遵循本地时间或 ISO 时区偏移。通知点击可以发出 `deepLink`。 |
| `widget.publish` | 托盘接收 v2、上海时区的快照，显示今日课表和下一节课。`tray` 表示这项能力。`widgets` 留给桌面小组件。 |
| `ui.setChrome/ready/setBadge` | 更新原生底色、标题栏和任务栏角标。颜色接受 `#RGB` 与 `#RRGGBB`。首次就绪记录启动毫秒数。 |
| `ui.haptic`、`back.handled` | 返回 `unsupported`。 |

无窗口模式提供 HTTP、存储、迁移、图像、剪贴板和就绪操作。文件对话框、外链、托盘、通知和任务栏角标只在桌面可用。

## WinHTTP 响应头顺序

同一个 Windows 模拟器响应依次发送 `Set-Cookie: a=1`、`Location` 和 `Set-Cookie: b=2`。Windows CI 上，`WinHttpQueryHeaders` 的 CRLF 文本、线缆编码格式和 `WinHttpQueryHeadersEx` 都返回 `Location` 在两个 Cookie 之前。同名 Cookie 的两条记录及其先后顺序都在。这里保留冻结契约的响应结构，跨名称的原始顺序仍需主 Agent 决定是否允许 Windows 平台差异。详见 [Windows 对照运行](https://github.com/sweetcornna/SuperJLU-atlas/actions/runs/48011470263)。

## 凭据和迁移

- Atlas 写入 `%LOCALAPPDATA%\SuperJLU\Atlas`。加密记录使用独立的 Credential Manager 服务名 `SuperJLU.Atlas`，用户名 `storage-key`。Windows 系统生成 32 字节密钥和每次写入的 12 字节 nonce。
- 旧版目录为 `%USERPROFILE%\.config\jlu-toolkit`。`XDG_CONFIG_HOME` 有值时读取其下的 `jlu-toolkit`。迁移仅打开旧数据用于读取。
- 已读本机 UV 缓存的 keyring 25.7.0 源码 `keyring/backends/Windows.py` 和仓库的 `jlu_toolkit/secure_store.py`。keyring 用 `CRED_TYPE_GENERIC`，主条目 `TargetName=jlu-toolkit`、`UserName=storage-key`。服务同名凭据冲突时，`_resolve_credential` 查找 `TargetName=storage-key@jlu-toolkit`。值是 32 字节密钥的 base64 文本。Windows 后端写 UTF-16 字节，旧条目读取兼容 UTF-8；写入数据长度按 UTF-16 code unit 计算。Atlas 以同种编码写入自己的服务名。
- `JLUT1` 文件为 `"JLUT1" + nonce[12] + ciphertext + tag[16]`。AES-256-GCM 的 AAD 是 UTF-8 编码的 `jlu-toolkit:<name>`，旧文件使用不带扩展名的记录名。测试向量由 Python `cryptography` 生成，使用固定公开测试密钥。

## CLI 与 MCP

`superjlu.exe mcp` 通过隐藏 WebView2 读取 UTF-8，每行一个 JSON-RPC 消息，回复各占一行，诊断走 stderr。其余参数传给 `core.cli.run(argv, io)`，支持 `out`、`err`、`prompt` 和退出码。Windows GUI 子系统允许启动时没有控制台窗口。使用 MCP 客户端或程序化调用时传入 stdio 管道。PowerShell 交互调用若要等待程序退出，可用 `Start-Process -NoNewWindow -Wait`。

`packages/core/dist/core.iife.js` 应导出 `globalThis.SuperJLU.createSuperJLU`，也识别全局 `createSuperJLU`。隐藏页加载脚本和桥接实现，提供 `globalThis.host`，再调用核心工厂。核心缺失时进程从 stderr 提示并以状态 2 退出。开发测试构建使用 `apps/windows/tests/core-fixture.js` 驱动同一调用路径。

## 构建与测试

```powershell
cmake -S apps/windows -B build/windows-release -A x64 -DBUILD_TESTING=OFF
cmake --build build/windows-release --config Release --parallel
apps/windows/packaging/package.ps1 -Exe build/windows-release/Release/superjlu.exe -Output build/windows-package
```

CMake 从 NuGet 下载并验证固定 SHA-256 的 WebView2 SDK，链接静态 loader。MSVC Release 使用静态 CRT、面向大小的优化、全程序优化和链接裁剪。运行需要系统 Evergreen WebView2 Runtime。MSIX 默认未签名，Store Identity 和 Publisher 在注入发布值后使用。签名可设置 `SIGN_TOOL` 与 `SignPath`。打包同时输出两个产物的 SHA-256。

合并核心后，构建自动从 `packages/core/src/allowlist.ts` 的 `HOST_ALLOWLIST` 生成 C++ 表。单独构建使用同规则的 JSON 快照，也可用 `ATLAS_ALLOWLIST` 指定核心导出的 JSON。只有 `ATLAS_DEBUG_BRIDGE=ON` 允许 WinHTTP 连接 `127.0.0.1`，并嵌入 `apps/windows/testpage/index.html`。

Windows Actions 使用本机模拟器运行原生测试和 WebView2 测试页，上传截图和测试结果。可本机用同一脚本运行整条自测。

```powershell
python -m pip install cryptography keyring==25.7.0
cmake -S apps/windows -B build/windows-debug-bridge -A x64 -DATLAS_DEBUG_BRIDGE=ON "-DATLAS_CORE_IIFE=$PWD/apps/windows/tests/core-fixture.js"
cmake --build build/windows-debug-bridge --config Release --parallel
ctest --test-dir build/windows-debug-bridge -C Release --output-on-failure
python apps/windows/tests/interop.py build/windows-debug-bridge/Release/atlas-native-tests.exe build/windows-debug-bridge/generated/interop
python apps/windows/tests/smoke.py build/windows-debug-bridge/Release/superjlu.exe build/windows-evidence
```

普通启动日志为 `%LOCALAPPDATA%\SuperJLU\Atlas\startup.log`。CLI 和 MCP 使用同目录的 `startup-headless.log`。测试页使用自测输出目录的 `startup.log`。日志字段 `process_start_to_ui_ready_ms` 从 Windows 进程创建时间计时，止于宿主收到首次 `ui.ready`。测量包含新建 WebView2 配置所需时间，和正式核心及 UI 集成后的时间分开记录。
