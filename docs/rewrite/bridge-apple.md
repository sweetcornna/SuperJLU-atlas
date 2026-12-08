# Apple 宿主桥

## 前端接入

iOS 与 macOS 从 `superjlu-app://bundle/index.html` 加载包内界面。Xcode 构建复制 `packages/ui/dist/` 和 `packages/core/dist/core.iife.js`，两者分别缺失时各用自己的占位资源。界面资源使用同源路径、独立模块脚本。自定义 scheme 由 WKURLSchemeHandler 提供，支持 ES 模块、动态导入和 WebCrypto。响应 CSP 只允许同源脚本，宿主拒绝远端页面进入主 frame。通知正文使用无脚本的沙箱 iframe。WebView 不依赖本机 HTTP 服务。关于 scheme 的安全上下文判定，见 [WebKit SecurityOrigin](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/page/SecurityOrigin.cpp)。

WKScriptMessageHandlerWithReply 在 page world 暴露 `window.webkit.messageHandlers.superjlu`。发送对象，等待同一次 `postMessage` 返回的 Promise。桥只接受内置界面主 frame 的调用。

```js
const bridge = window.webkit.messageHandlers.superjlu
const { id, ok, result, error } = await bridge.postMessage({
  id: 1, op: 'store.set', args: ['example', { value: 'sample' }],
})
if (!ok) throw Object.assign(new Error(error.message), { code: error.code })
```

请求 ID 使用数字或字符串。操作名采用 `host.ts` 的点分名称。参数按声明位置放在数组中，方法没有参数时传 `[]`。二进制统一用标准 base64。成功返回 `{id, ok: true, result}`。没有返回值时 `result` 是 `null`。失败返回 `{id, ok: false, error: {code, message}}`。

`on(listener)` 在前端通过 `window.addEventListener('superjlu:host-event', callback)` 实现，`event.detail` 是 `HostEvent`。解绑使用同一个 callback。Apple 原生发送 `resume`、`pause`、`network`、`colorScheme`、`deepLink` 和 `command`。首次 `ui.ready` 前，事件由宿主暂存。安全区的初始值在 `info().safeArea`，后续变化通过 `superjlu:safe-area` DOM 事件发送，`detail` 是同样的四边数值。页面也可使用 `viewport-fit=cover` 和 CSS `env(safe-area-inset-*)`。

| 操作 | iOS | macOS |
| --- | --- | --- |
| `info` | 平台 `ios`，含实际系统主题、安全区、动效设置与能力 | 平台 `macos`，其余字段相同 |
| `http.request` | 临时 URLSession 字节流，按到达顺序返回响应头 | 同左 |
| `store.get/set/delete/list` | 共享钥匙串访问组保存主密钥，加密文件在 App 私有目录 | 登录钥匙串保存主密钥，App 与 CLI 共享加密目录 |
| `prefs.get/set` | 明文 JSON，键名同加密存储 | 同左 |
| `legacy.list/read` | `unsupported` | `~/.config/jlu-toolkit` 或 `$XDG_CONFIG_HOME/jlu-toolkit`。相对路径、只读。普通文件返回原始字节，`.enc` 返回解密后字节，统一 base64。文件缺失返回 `null` |
| `image.decodeGray` | ImageIO 读 PNG/JPEG，输出按行连续的 8 位灰度 | 同左 |
| `open.url` | 系统默认浏览器。HTTP(S) 带 `preferInApp` 时用 Safari 视图 | 系统默认处理程序 |
| `file.save/pick` | 系统分享表单或文稿选择器 | 系统保存或打开面板 |
| `clipboard.write/read/clear` | 敏感写入用 `localOnly` 和到期时间 | 敏感文本带 ConcealedType / TransientType 标记，进程用写入序号校验后清除过期项 |
| `notify.permission/schedule/show` | UserNotifications。调度替换原计划，按时间保留未来最早 64 条 | 同左 |
| `widget.publish` | 校验 v2，更新共享钥匙串中的快照，再通知 WidgetKit 刷新 | 写入应用数据目录，向菜单栏发送快照变更通知 |
| `ui.setChrome` | 背景用 `#RRGGBB`，`statusBar` 表示状态栏文字颜色 | 更新窗口外观与底色 |
| `ui.haptic` | UIKit 触感 | `unsupported` |
| `ui.setBadge` | UserNotifications 系统角标权限 | Dock 角标 |
| `ui.ready` | 显示 WebView，记录首次就绪时间 | 同左 |
| `back.handled` | `unsupported` | `unsupported` |

`file.save` 的返回值是 `saved`、`shared` 或 `cancelled`。文件选择器取消时返回 `null`。

macOS 导航栏快捷键 ⌘1 至 ⌘7 分别发出 `open-tab:schedule`、`open-tab:grades`、`open-tab:academic`、`open-tab:rooms`、`open-tab:exams`、`open-tab:notices`、`open-tab:more`。⌘R 发出 `sync`，⌘, 发出 `open-tab:settings`。菜单常驻，关闭主窗口后仍可打开。同一用户再次启动时，进程锁让已有进程激活主窗口。

## HTTP、存储和课表快照

临时 URLSession 禁用 Cookie、URL 缓存与凭据缓存，重定向委托返回 `nil`。实际请求用 URLSession 的 stream task 发 HTTP/1.1，HTTPS 走系统 TLS 和证书验证。宿主解析响应头行，保留顺序、同名项与 Cookie 的逗号，头名转为小写。每次请求使用独立流，重定向决策和 Cookie 由核心处理。默认请求 `Accept-Encoding: identity`，响应体保留内容编码，只移除 HTTP 分块边界。包内的白名单与核心 `HOST_ALLOWLIST` 对齐，核心合并后可在仓库根运行 `node apps/apple/scripts/generate-allowlist.mjs` 刷新。只有 Debug 放行 `127.0.0.1`。响应头字典与流接口见 [HTTPURLResponse.allHeaderFields](https://developer.apple.com/documentation/foundation/httpurlresponse/allheaderfields) 和 [URLSessionStreamTask](https://developer.apple.com/documentation/foundation/urlsessionstreamtask)。

`JLUT1` 文件依次为 5 字节标识、12 字节 nonce、密文、16 字节认证标签。AES-256-GCM 的 AAD 是 UTF-8 `jlu-toolkit:<name>`。Atlas 使用服务 `io.github.sweetcornna.superjlu` 和账户 `storage-key`。macOS 旧版从 `jlu-toolkit/storage-key` 读取 Python keyring 保存的 base64 主密钥，`.enc` 的 AAD 名称取文件名去掉扩展名。旧版钥匙串可能弹出 macOS 授权。应用的 v2 登录钥匙串访问控制信任 App 主程序和其内置 CLI。

iOS App 和 Widget 都将 `$(AppIdentifierPrefix)io.github.sweetcornna.superjlu.shared` 声明为首个钥匙串访问组。系统将两个通用密码条目写入这个默认组，账户分别是 `storage-key` 和 `widget-snapshot`，保护级别都是 `AfterFirstUnlockThisDeviceOnly`。App Store 描述文件的团队通配权限覆盖该组。签名流程可省去 App Group 的注册。覆盖安装采用旧 App Group 的开发包时，旧主密钥对新版不可见。 [Apple 钥匙串共享说明](https://developer.apple.com/documentation/security/sharing-access-to-keychain-items-among-a-collection-of-apps)

快照必须是 v2 和上海时区。大于 32 KiB 的 JSON 使用 LZFSE 压缩，宿主记录原始和存储字节数。写入成功后调用 `WidgetCenter.shared.reloadAllTimelines()`。Widget 读取失败或遇到未知版本时显示占位。没有时区后缀的时间按上海解析。课程开始、结束和今日列表换日形成时间线，WidgetKit 负责调度。macOS 菜单从应用数据目录读取同一模型的 JSON，展示当前或下一节及今日课程。

## CLI 与 MCP

发布包中的命令位于 `SuperJLU.app/Contents/Helpers/superjlu`。若需终端入口，在自己的 PATH 目录内建立符号链接。示例假设应用装在 `/Applications`。

```sh
mkdir -p ~/.local/bin
ln -s /Applications/SuperJLU.app/Contents/Helpers/superjlu ~/.local/bin/superjlu
~/.local/bin/superjlu today
```

JavaScriptCore 加载 `Contents/Resources/core.iife.js`。工厂使用 `globalThis.SuperJLU.createSuperJLU`，也识别 `SuperJLUCore.createSuperJLU` 和全局 `createSuperJLU`。宿主同时注入全局 `HostBridge`，并将它作为工厂参数。初始化后普通命令交给 `core.cli.run(argv, io)`。支持 stdout、stderr、提示和命令退出码。密码提示由终端关闭回显。

以 `argv: ["mcp"]` 启动命令时，每行输入一个 UTF-8 JSON-RPC 消息。每条响应各占 stdout 一行，诊断走 stderr，通知可无响应。协议方法由核心 `mcp.handle` 处理。无窗口模式支持 HTTP、加密和偏好、旧版导入、灰度以及快照写入。界面、通知、剪贴板、文件选择等窗口相关操作返回 `unsupported`。单建 `superjlu` target 用于开发，运行时使用 App 包内的副本以找到核心。

## 构建与验证

Xcode 本地开发可复制 `apps/apple/Config/Signing.example.xcconfig` 到同目录的 `Signing.local.xcconfig` 并设置团队 ID。这个本地配置被 Git 忽略。

```sh
xcodegen generate --spec apps/apple/project.yml
xcodebuild -project apps/apple/SuperJLU.xcodeproj -scheme SuperJLU-macOS \
  -destination 'platform=macOS' -derivedDataPath apps/apple/build CODE_SIGNING_ALLOWED=NO test
xcrun simctl list runtimes
xcodebuild -project apps/apple/SuperJLU.xcodeproj -scheme SuperJLU-iOS \
  -destination "id=$SIMULATOR_ID" -derivedDataPath apps/apple/build-sim CODE_SIGN_IDENTITY=- test
```

### 发布脚本

两个脚本读取 `ASC_KEY_PATH`、`ASC_KEY_ID`、`ASC_ISSUER_ID` 和 `APPLE_TEAM_ID`，使用 XcodeGen 生成项目。CI 先将对应的签名身份导入钥匙串。macOS 靠团队 ID 选择 Developer ID Application 证书。iOS 编译时使用 Xcode 自动签名，导出后检查 App 和 Widget 的签名及 App Store 描述文件。指定 `APPLE_UPLOAD=1` 可让 Xcode 将归档上传至 App Store Connect，默认值 `0` 导出到本地。Mac DMG 提交公证后装订票据，再检查 Gatekeeper 和代码签名。 [Apple 公证说明](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution)

```sh
export ASC_KEY_PATH ASC_KEY_ID ASC_ISSUER_ID APPLE_TEAM_ID
export APPLE_VERSION=2.0.0 APPLE_BUILD_NUMBER=2
APPLE_UPLOAD=0 apps/apple/scripts/release-ios.sh "$SCRATCH/ios"
apps/apple/scripts/release-macos.sh "$SCRATCH/macos"
```

版本和构建号省略时采用项目默认值。iOS 产物路径为 `SuperJLU.xcarchive` 和 `export/SuperJLU.ipa`，macOS 产物路径为 `SuperJLU-macOS-universal.dmg`，均相对于对应输出目录。两个脚本在 `TMPDIR` 下创建构建目录，验收时可把 `TMPDIR` 指向工作区外的临时目录。

跨语言向量的固定密钥只供测试。生成及反向验证用以下命令。把 `XcodeBuild` 测试的 `TEST_RUNNER_SUPERJLU_SWIFT_VECTORS` 环境变量设为可写输出路径，即可取到 Swift 产生的记录。

```sh
uv tool run --from cryptography python apps/apple/tests/generate-vectors.py
uv tool run --from cryptography python apps/apple/tests/generate-vectors.py "$SCRATCH/swift-vectors.json"
```

在单独终端用 `python3 apps/apple/tests/http-fixture.py` 启动回环样例。Debug App 加 `--bridge-test` 载入自测页，自动模式再加 `--automatic`，保存与打开面板按取消结束。通知未获授权时，测试页检查系统拒绝行为。外链操作使用非法地址验证拦截。正常样例不会访问学校。macOS 加环境变量 `SUPERJLU_TEST_CAPTURE` 可输出页面 PNG，iOS 用 `xcrun simctl io "$SIMULATOR_ID" screenshot "$SCRATCH/ios-testpage.png"`。CLI 自测在一次临时复制的 App 内装入合成核心，使用 `python3 apps/apple/tests/test-cli.py "$MAC_APP" "$SCRATCH"`。

日志子系统是 `io.github.sweetcornna.superjlu`。在 macOS 用 `/usr/bin/log stream --predicate 'subsystem == "io.github.sweetcornna.superjlu"'`，在模拟器把同样的命令交给 `xcrun simctl spawn "$SIMULATOR_ID"`。启动消息 `ui.ready elapsed_ms=...` 计到首次就绪。优先取系统进程创建时间，系统不可读时从原生启动构造函数计时。自测结束另有 `Bridge complete` 日志。Release 采用 `-Osize`、全模块优化和链接裁剪。应用打包大小按包内文件字节之和计，IPA 报告压缩后的字节数。

### 初版外壳验收记录

使用 Xcode 27.2、macOS 27.0.1 和 iPhone 17 Pro 的 iOS 27.2 模拟器。macOS 的 XCTest 共 10 项，iOS 共 9 项，全部通过。两端 WebView 自测均为 28/28。Python 与 CryptoKit 双向确认 3 条记录。CLI 合成核心通过回环 HTTP、提示、退出码与 MCP 标准输入输出检查。

| Release 产物 | 字节 |
| --- | ---: |
| macOS 通用 `.app`，内含 arm64 与 x86_64 | 1,355,029 |
| 内置通用 CLI，可执行文件 | 588,648 |
| iOS 设备版 `.app` | 703,114 |
| Widget 可执行文件 | 153,576 |
| iOS 未签名 `.ipa` | 328,985 |

以上构建打包的是占位 UI 和占位核心。各启动 5 个新进程，首次 `ui.ready` 的中位数为 macOS 323.9 ms，iOS 模拟器 1,624.4 ms。用同一套 Swift 代码解析 70 门模拟课程并生成 156 个时间点，本机中位数 0.407 ms，P95 0.544 ms。该项测量覆盖快照解析及时间点计算。正式 UI、核心和真机发布签名等待集成验收。

### BA2 真签名验收记录

2026-12-08 使用 Xcode 27.2 本机签名，版本 2.0.0，构建号 2。两端 XCTest 各通过 10 项，WebView 自测各通过 28 项。iOS 模拟器中，36,332 字节的样例快照压成 423 字节，320 字节的小快照原样存储。

| 签名产物 | 字节 | SHA-256 |
| --- | ---: | --- |
| App Store IPA | 519,577 | `a1f837bbe78c9f82331b3032cb9c130c032cb2b4687549b713bd357d34f64142` |
| 公证后 DMG | 637,676 | `16036fea8d8152767005a5a56e2534200f5dc40784051ee14c0779f3ae9ce05b` |

iOS 归档用时 12.19 秒，App Store 导出用时 18.51 秒。App 与 Widget 分别通过 `codesign` 检查，签名使用同一共享钥匙串访问组。两个描述文件均为 App Store 类型。

macOS 通用构建用时 13.02 秒，公证提交并等待结果用时 27.01 秒。公证编号为 `7539bc04-3b5c-4fe0-a5ec-5ce08fa717f4`，状态 `Accepted`，公证报告有 0 项问题。App 与 CLI 均包含 arm64 和 x86_64、hardened runtime 和安全时间戳。`stapler validate`、DMG 的 `spctl -a -vvv -t install`、App 的 `spctl -a -vvv` 和 `codesign --verify --deep --strict -vvvv` 均通过。

这次 Release 签名使用占位 UI 与占位核心，iOS 采用本地导出。正式资源、真机 Widget 和 TestFlight 交由集成验收。
