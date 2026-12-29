# Apple 宿主桥

## 前端接入

`AppInfo.textScale` 在 iOS 按当前 Dynamic Type 计算，每次调用重新读取。macOS 返回 1。Apple 构建使用共享 UI 脚本的 `injectPreload`，将启动时用到的核心模块写入 `modulepreload`。

iOS 与 macOS 从 `superjlu-app://bundle/index.html` 加载包内界面。Xcode 使用 Node 26 和仓库根已安装的依赖，直接从源码构建 Apple 专用资源。构建输出位于 Xcode 的目标目录。Apple 构建移除浏览器模拟宿主，保留前端原有的代码分包和同源资源。macOS 包另带 CLI 所用的 `core.iife.js`，iOS 只带 WebView 使用的核心。自定义 scheme 由 WKURLSchemeHandler 提供，支持 ES 模块、动态导入和 WebCrypto。响应 CSP 只允许同源脚本，宿主拦截主框、子框及新窗口的外部导航，把 HTTP(S) 交给系统浏览器。iOS 的 WebKit 侧滑历史保持关闭。通知正文使用无脚本的沙箱 iframe。WebView 不依赖本机 HTTP 服务。关于 scheme 的安全上下文判定，见 [WebKit SecurityOrigin](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/page/SecurityOrigin.cpp)。

WKScriptMessageHandlerWithReply 在 page world 暴露 `window.webkit.messageHandlers.superjlu`。发送对象，等待同一次 `postMessage` 返回的 Promise。桥检查消息处理器所属的 frame 和当前包内来源。宿主只允许主框导航至包内页面，子框只允许 `about:srcdoc` 或 `about:blank`。通知子框依靠无脚本的沙箱隔离，正文图片仍可使用 `blob:`。

```js
const bridge = window.webkit.messageHandlers.superjlu
const { id, ok, result, error } = await bridge.postMessage({
  id: 1, op: 'store.set', args: ['example', { value: 'sample' }],
})
if (!ok) throw Object.assign(new Error(error.message), { code: error.code })
```

请求 ID 使用数字或字符串。操作名采用 `host.ts` 的点分名称。参数按声明位置放在数组中，方法没有参数时传 `[]`。二进制统一用标准 base64。成功返回 `{id, ok: true, result}`。没有返回值时 `result` 是 `null`。失败返回 `{id, ok: false, error: {code, message}}`。

`on(listener)` 在前端通过 `window.addEventListener('superjlu:host-event', callback)` 实现，`event.detail` 是 `HostEvent`。Apple 原生发送 `resume`、`pause`、`network`、`colorScheme`、`deepLink`、`command`、`storeChanged` 和 `storageReset`。初始化时，宿主在核心开始读取 `core_state` 后派发待处理的 `storageReset`，再回复存储请求。核心持久化重置提示后，宿主清除待处理标记。其他暂存事件在 `ui.ready` 后派发。WebContent 终止时，宿主重新载入包内首页。

前端画好启动失败页后发送 `ui.failed(code, reason?)`。宿主撤下遮罩，在日志记录阶段和可选的错误短码，保留 WebView 内的重启和诊断按钮。页面执行 `location.reload()` 时重新显示遮罩，等待下一次 `ui.ready` 或 `ui.failed`。主页面载入后 8 秒仍未就绪时也撤下遮罩，有页面内容则直接显示，无内容则显示本机启动错误。

安全区的初始值在 `info().safeArea`，后续变化通过 `superjlu:safe-area` DOM 事件发送，`detail` 是同样的四边数值。页面也可使用 `viewport-fit=cover` 和 CSS `env(safe-area-inset-*)`。

| 操作 | iOS | macOS |
| --- | --- | --- |
| `info` | 平台 `ios`，含实际系统主题、安全区、动效设置与能力 | 平台 `macos`，其余字段相同 |
| `http.request` | Network.framework 字节流。保留同名响应头顺序，限制解压后体积 | 同左 |
| `store.get/set/delete/list` | App 私有钥匙串组保存主密钥，密文目录排除出备份 | 登录钥匙串保存主密钥，App 与 CLI 共享加密目录 |
| `store.clearAll` | 用户确认后清空档案、隔离归档、快照与提醒计划，提升档案代次 | 同左，CLI 也接入 |
| `prefs.get/set` | 明文 JSON，键名同加密存储 | 同左 |
| `legacy.list/read` | `unsupported` | 按 v1 约定探测旧目录，在后台读取相对路径。普通文件返回原始字节，`.enc` 返回解密后字节，统一 base64。文件缺失返回 `null` |
| `image.decodeGray` | 输出 8 位灰度。验证码模式按原始 RGB 三个通道是否均小于 50 生成掩码 | 同左 |
| `open.url` | 系统默认浏览器。HTTP(S) 带 `preferInApp` 时用 Safari 视图 | 系统默认处理程序 |
| `file.save/pick` | 系统分享表单或文稿选择器 | 系统保存或打开面板 |
| `clipboard.write/read/clear` | 敏感写入用 `localOnly` 和到期时间 | 敏感文本带 ConcealedType / TransientType 标记，到期或退出时按写入序号清除敏感内容 |
| `notify.permission/schedule/show` | 加密保存完整计划，按系统可用名额登记最早的课程提醒，前台及后台任务续排 | 加密保存完整计划并续排 |
| `widget.publish` | 校验 v2，更新共享容器中的快照，再通知 WidgetKit 刷新 | 写入应用数据目录，向菜单栏发送快照变更通知 |
| `ui.setChrome` | 背景用 `#RRGGBB`，`statusBar` 表示状态栏文字颜色 | 更新窗口外观与底色 |
| `ui.haptic` | UIKit 触感 | `unsupported` |
| `ui.setBadge` | UserNotifications 系统角标权限 | Dock 课表角标由菜单栏快照更新 |
| `ui.ready` | 显示 WebView，记录首次就绪时间 | 同左 |
| `ui.setTabBar` | iOS 26 起声明 `native-tabbar`：UITabBar 加独立的玻璃搜索钮，返回占用高度 | 不声明 |
| `ui.menu` / `ui.confirm` | iOS 17.4 起声明 `native-menu`：UIMenu 与 UIAlertController | NSMenu 与 NSAlert（窗口工作表） |
| `ui.dragWindow` | 不声明 | `native-sidebar`：拖动窗口，双击按系统设置缩放或最小化 |
| `back.handled` | `unsupported` | `unsupported` |

`file.save` 的返回值是 `saved`、`shared` 或 `cancelled`。iOS 声明 `file-save` 与 `share`，课表及考试导出经系统分享面板交付 `.ics` 文件。文件选择器取消时返回 `null`。

macOS 导航栏快捷键 ⌘1 至 ⌘7 分别发出 `open-tab:schedule`、`open-tab:grades`、`open-tab:exams`、`open-tab:academic`、`open-tab:rooms`、`open-tab:notices`、`open-tab:more`。⌘R 发出 `sync`，⌘, 发出 `settings`。窗口位置和大小由 AppKit 保存。Dock 徽标显示有效快照中今天尚未结束的课数。菜单栏在唤醒、时钟变更及日期变更时重算。菜单常驻，关闭主窗口后仍可打开。

系统控件在 `iOS/NativeChrome.swift` 与 `macOS/NativeChrome.swift`，只用系统框架，外观由系统版本决定：iOS 26 / macOS 26 起是 Liquid Glass，更早的 macOS 侧栏用 `NSVisualEffectView` 的 sidebar 材质，更早的 iOS 用页面自己的标签栏。界面图标名到 SF Symbols 的对应在 `Shared/NativeSymbols.swift`，新增菜单图标时补一行。iOS 的 WebView 固定 `contentOffset`，键盘弹出时由页面自己让位（`platform/ios.ts`）。macOS 的 `safeArea.top` 恒为 0，标题栏那一行由界面令牌 `layout.titleBar` 让出。

## HTTP、存储和课表快照

宿主用 Network.framework 的 TCP 字节流发送 HTTP/1.1，HTTPS 使用系统证书验证，最低 TLS 1.2。字节流不使用 Cookie 或缓存，不自动跟随重定向。宿主保留同名响应头顺序，头名转小写，响应头和 trailers 的累计上限为 64 KiB，按增量扫描。gzip 和 deflate 使用系统 zlib 流式解压，并移除原编码和压缩长度响应头。解压后超过 `maxBytes` 返回 `io`，缺省上限 24 MiB。DNS 和连接失败返回 `network`，总时限返回 `timeout`，TLS 握手或证书错误返回 `tls`。构建时用 `node apps/apple/scripts/generate-allowlist.mjs` 从核心生成白名单。Debug 设置 `SUPERJLU_SCHOOL_SIMULATOR=http://127.0.0.1:<port>` 后，核心和宿主使用该回环端口并按端口隔离档案。Release 编译时移除该入口。 [Apple Network.framework 文档](https://developer.apple.com/documentation/network/nwconnection)

`JLUT1` 文件依次为 5 字节标识、12 字节 nonce、密文、16 字节认证标签。AES-256-GCM 的 AAD 是 UTF-8 `jlu-toolkit:<name>`。Atlas 使用服务 `io.github.sweetcornna.superjlu` 和账户 `storage-key`。macOS 旧版从 `jlu-toolkit/storage-key` 读取 Python keyring 保存的 base64 主密钥，`.enc` 的 AAD 名称取文件名去掉扩展名。旧版钥匙串可能弹出 macOS 授权。应用的 v2 登录钥匙串访问控制信任 App 主程序和其内置 CLI。

iOS 主密钥使用 `AfterFirstUnlockThisDeviceOnly`。从共享钥匙串组迁移时，宿主在写锁内核对活动档案能被哪把密钥解密。读回私有组密钥并验证原密文后，记录源访问组、服务名和账户，再清理旧条目。两把密钥分别用于不同活动记录时保留两把密钥并返回 `crypto`。旧版导入目录只读。活动档案目录排除出备份。

macOS 在钥匙串条目中保存档案 ID，并在 `store-keychain` 中记录该 ID 和路径线索。用户主目录内的钥匙串使用相对主目录的路径。路径失效、路径对应的钥匙串确认缺少密钥，或该处密钥未通过认证时，从当前用户域的默认钥匙串和搜索列表检查其他同 ID 候选。通过原密文认证后才更新路径。早期只有路径或没有绑定的档案也用原密文确认密钥。其他候选存在暂时性读取错误时，先保留数据并返回 `crypto`。钥匙串查询按状态有限退避，宿主查询关闭交互。

macOS 用户可以在原生菜单选择「SuperJLU → 允许访问钥匙串…」，让系统解锁并请求读取本机档案密钥。交互期间不持有档案文件锁，不创建、替换或删除密钥，不写入档案。常规读写、后台提醒、命令行和 MCP 继续静默访问。

两端声明 `store-cas`，写入及发布使用 `store.lock` 的 `flock`。正常读取使用原子提交的密文，识别代次和清理提交变化后重读。`SJRV1` 把修订号和密文一起提交，修订号参与 AES-GCM 认证。代次占 21 位，记录序号占 32 位，JavaScript 可用安全整数传输。旧 `JLUT1` 记录从修订号 0 读起。删除写入带修订号的空记录，`store.list()` 跳过空记录。

`store-generation` 是 36 字节的独立高水位，包含 4 字节代次和 SHA-256 校验。`store.clearAll` 用它分配新代次，坏的档案状态或钥匙串路径文件移入隔离目录。已有正常档案在首次写入或读取到旧元数据时补记高水位。早期档案已损坏且从未写过高水位时，宿主也检查尚存的记录头。

`store-cleanup.json` 先提交清理意图，再作废快照、隔离或删除档案、清理指定目录及撤回通知。显式重置也清除待送达提示和钥匙串路径文件，保留包装密钥。忘记账号时，意图包含待提交的新加密记录，并作废这份资料产生的课表和提醒。它保持档案代次，更新 `core_state` 修订号。续跑和首次完成都会写清理完成标识。Darwin 通知、父目录与记录目录监视都能驱动 `storeChanged`，空档案重置也会通知其他实例。

快照包含来源修订和档案代次。两端在锁内核对 `basis`，相同才提交。`basis` 缺省按旧宿主行为处理。发布完成后，同代次的其他写入保留快照与提醒。macOS 在菜单更新时持锁读取最新快照。iOS App 和 Widget 通过共享钥匙串访问组读写快照，条目在首次解锁后可读。签名校验拒绝 App Group entitlement。

iOS 整档重置先提交新代次，清除活动档案、隔离归档、待送达提示和提醒计划。快照删除失败时，`store-cleanup.json` 保留待删除步骤，其他清理和正常读写照常完成。App 下次启动、回到前台或收到受保护数据可用的通知时续跑删除。App 维护快照时发现代次落后会立即删除，未标记代次的旧版快照按第 0 代处理。新快照发布前也会处理待删除步骤，再写入本代快照。极少数情况下，如果重置时钥匙串不可用，App 随后退出，小组件可能短暂显示仍在钥匙串里的旧快照，直到 App 恢复清理并请求刷新。

快照使用 v2 和上海时区。iOS 对大于 32 KiB 的 JSON 使用 LZFSE。`coveredThrough` 当天结束后，或该字段缺省、为 `null` 时，空状态提示“打开 SuperJLU 更新课表”。锁屏圆形组件用“待更新”。iOS 小组件和 macOS 菜单栏按快照中的实际课次和学期边界选课与刷新，假期之后已经同步的新学期课程照常显示。WidgetKit 在首次解锁前暂不可读时请求 15 分钟后刷新。

提醒计划保存在加密档案。宿主按可用名额登记最早的提醒，最多 64 条，先保存系统 ID，再提交登记。登记返回后复核计划，撤回已被取代的登记并重放当前计划。启动、回到前台、档案变化、后台唤醒及桌面时钟变化都会续排。返回的 `{coveredThrough, scheduled, remaining}` 来自系统确认的请求，时间使用上海时区。图形进程在清理时向系统撤回；CLI 保存撤回清单，运行中的 App 收到变更后继续清理，App 退出时留给下一次启动。系统已接管的后台通知和 WidgetKit 缓存受操作系统调度。 [Apple 后台任务文档](https://developer.apple.com/documentation/uikit/using-background-tasks-to-update-your-app)

macOS 旧版导入优先读取当前进程的 `$XDG_CONFIG_HOME/jlu-toolkit`，Finder 启动时探测 `~/.config/jlu-toolkit` 和 `~/Library/Application Support/jlu-toolkit`。Finder 启动的进程通常没有终端 shell 的变量。自定义目录可在 `~/.config/jlu-toolkit` 使用指向实际目录的符号链接，宿主只解析目录根的链接。目录探测、文件读取和钥匙串授权在后台串行执行，同一进程只读取一次旧密钥。

iOS App、Widget 和 macOS App 各自打包隐私清单。三者用系统单调时间测量本机操作耗时，声明 `35F9.1`。iOS App 读取容器内档案的文件元数据，声明 `C617.1`。导出核验读取 IPA 的 Mach-O 导入符号和 Objective-C 选择器，并逐个检查 App、Widget 及随包库使用的必填用途 API。清单声明无追踪及开发者数据收集。凭据只在本机持久化，登录请求直接发给学校认证系统。 [Apple Required Reason API 说明](https://developer.apple.com/documentation/bundleresources/app-privacy-configuration/nsprivacyaccessedapitypes/nsprivacyaccessedapitype)

## 各端共用的存储和小组件约定

- S1 仅在档案绑定的钥匙串、Keystore 或凭据库经有限退避重试确认缺少密钥，或者密文认证失败时隔离，并发出 `storageReset`。服务暂不可用、搜索列表变动、设备锁定或 IPC 失败等暂时问题经有限退避仍失败时，保留数据并返回 `crypto`。
- S2 保留包装密钥。迁移数据密钥时先从目标位置读回密钥并解密现有密文，验证成功后清理旧条目。
- S3 在记录头以外持久化档案代次。修订号由代次和记录序号组成，重置使之前读取的修订号全部失效。
- S4 隔离时持久化待送达提示。等核心确认已经收到提示或用户确认后清除。进程中途退出时，下次启动继续送达。
- S5 隔离档案保留 30 天。“忘记账号”和用户主动重置同时清理隔离档案。
- S6 `WidgetSnapshot.coveredThrough` 为 `null` 或缺省表示从今天起没有已确认覆盖。继续显示已知的个人课程，空状态使用“打开 SuperJLU 更新课表”。
- S7 接收进程同时监听文件和父目录变化，可发现原子替换及目录隔离，写方的主动通知作为补充。
- S8 `widget.publish` 和 `notify.schedule` 可带 `store.getVersioned("core_state")` 的 `rev` 作为 `basis`。宿主在写锁内比较，过期时返回 `conflict`，两种桥均保留错误码。相等时随产物保存 `basis`，缺省按 v1.3 处理。后来写入的同代资料不会让已提交产物过期。系统登记以持久计划为准，登记后复查，替换时撤回并重放。启动和 `storeChanged` 都对账。
- S9 `clearAll` 无需解密活动档案，也无需读取凭据服务。独立、原子更新且带校验的高水位为损坏的档案元数据分配新代次，旧 CAS 读数失效。iOS 钥匙串不可用时，整档重置仍成功。
- S10 重置、忘记账号、隔离和迁移在删除前提交意图。记录清理对象、目标、来源和系统通知 ID，按实际操作的各个删除阶段注入进程中断，重开后从磁盘恢复。iOS 整档重置提交后再删共享快照，恢复这一阶段只处理快照。
- S11 清理续跑完成后通知其他实例，同代次操作也发 `storeChanged`。系统通知 ID 在登记前持久化，用于恢复时撤回。
- S12 临时文件、坏快照和过期隔离归档属于维护。维护错误记日志，后续启动或正常维护时重试。用户主动重置或忘记账号时，删除失败经桥返回给用户。iOS 整档重置中的共享钥匙串快照删除按上文续跑。
- S13 提交系统通知、处理通知回调和请求小组件刷新时核对当前档案代次，计划提醒也核对当前计划。托盘和 WidgetKit 提供时间线时重新读取快照。iOS App 按档案代次清理旧快照，钥匙串不可用时按上文续跑。
- S14 XCTest 通过正式 WebKit 桥加载构建出的正式界面，触发不可解密时的启动失败，点击“确认重置”，确认旧资料与提醒清除并打开新页面。
- S15 核心用下课时间填入课程提醒的 `expiresAt`。Apple 宿主将下课时间存入 `userInfo`，在对账时撤下已到期的待投递和已投递提醒。应用在前台收到到期提醒时抑制展示。 [Apple 本地通知请求](https://developer.apple.com/documentation/usernotifications/unnotificationrequest)
- S16 课程提醒以 `NotificationSpec.id` 登记。重发计划时，已到点但仍有效的提醒只有同时出现在磁盘登记记录和系统待投递列表，才会继续由系统投递。已显示且仍在新计划内的有效提醒留在通知中心。取消课程、关闭提醒或到期的请求会被撤下。较早构建登记的有效请求保留原系统 ID，仍未到点的请求按新 ID 登记。


## CLI 与 MCP

发布包中的命令位于 `SuperJLU.app/Contents/Helpers/superjlu`。CLI 用 macOS 提供的可执行文件路径解析符号链接，再定位包内核心。通过绝对路径、符号链接或 PATH 中的 `superjlu` 启动均可。示例假设应用装在 `/Applications`。

```sh
mkdir -p ~/.local/bin
ln -s /Applications/SuperJLU.app/Contents/Helpers/superjlu ~/.local/bin/superjlu
~/.local/bin/superjlu today
```

macOS App、CLI 和长驻 MCP 可同时读取同一档案。App 和普通 CLI 通过档案修订号提交改动。JavaScriptCore 加载 `Contents/Resources/core.iife.js`。工厂使用 `globalThis.SuperJLUCore.createSuperJLU`。宿主同时注入全局 `HostBridge`，并将它作为工厂参数。普通命令先调用 `core.init()`，再交给 `core.cli.run(argv, io)`。支持 stdout、stderr、提示和命令退出码。密码提示由终端关闭回显。

CLI 接受显式文件路径与标准输入 `-`，原样读取 CSV 字节，输出用 UTF-8 原子写入普通文件。路径以启动 CLI 的工作目录解析，支持 `~`。禁止向 Atlas 档案、旧版档案、`~/.ssh` 和用户钥匙串目录写入，检查以解析符号链接后的路径为准。MCP 通过 `JLU_SCHEDULE_CSV`、`JLU_GRADES_CSV`、`JLU_EXAMS_CSV` 读取启动者指定的普通文件。

以 `argv: ["mcp"]` 启动命令时，外壳构造核心后将每行 UTF-8 JSON-RPC 消息交给 `core.mcp.handle`。每条响应各占 stdout 一行，诊断走 stderr，通知可无响应。MCP 只读路径不创建锁文件，也不迁移、隔离或重写档案。普通 CLI 的无窗口宿主支持 HTTP、加密和偏好、旧版导入、灰度以及快照写入。界面、通知、剪贴板、文件选择等窗口相关操作返回 `unsupported`。单建 `superjlu` target 用于开发，运行时使用 App 包内的副本以找到核心。

## 构建与验证

在仓库根先用 Node 26 执行一次 `npm ci`。Xcode 本地开发可复制 `apps/apple/Config/Signing.example.xcconfig` 到同目录的 `Signing.local.xcconfig` 并设置团队 ID。这个本地配置被 Git 忽略。

```sh
xcodegen generate --spec apps/apple/project.yml
xcodebuild -project apps/apple/SuperJLU.xcodeproj -scheme SuperJLU-macOS \
  -destination 'platform=macOS' -derivedDataPath apps/apple/build CODE_SIGNING_ALLOWED=NO test
xcrun simctl list runtimes
xcodebuild -project apps/apple/SuperJLU.xcodeproj -scheme SuperJLU-iOS \
  -destination "id=$SIMULATOR_ID" -derivedDataPath apps/apple/build-sim CODE_SIGN_IDENTITY=- test
```

### 学校模拟器验收

先启动仓库内的 `packages/sim`。用 `--school-simulator-acceptance` 启动 Debug App 时，验收脚本在实际 WKWebView 中操作登录表单、微信码、七页导航和外观选项。图形码走应用的自动识别流程。通过同步状态检查十项全量同步，并记录启动、登录、同步、七页往返耗时、刷新发布和应用进程的物理内存。也统计 WebView 控制台错误与外部资源。启用 `SUPERJLU_ACCEPTANCE_SHOTS=1` 后，每页保存一份浅色与深色截图。iOS 默认写进应用的 `Documents/acceptance`，macOS 可通过 `SUPERJLU_ACCEPTANCE_OUTPUT` 指定输出目录。

独立的 `SimulatorFlow` 继续验证提醒授权与主屏幕 WidgetKit 实例，其中 `NativeChromeFlow` 点击系统标签栏、菜单、搜索钮与提醒框，检查界面跟着变化、键盘不遮挡输入框（需要 iOS 26 以上的模拟器）。

```sh
node packages/sim/src/cli.ts --rtt 30 --vpn-rtt 80 --cert-dir "$SCRATCH/sim-certs"
TEST_RUNNER_SUPERJLU_SCHOOL_SIMULATOR="$SIM_URL" xcodebuild test \
  -project apps/apple/SuperJLU.xcodeproj -scheme SimulatorFlow \
  -destination "id=$SIMULATOR_ID" -derivedDataPath "$SCRATCH/ios" \
  -parallel-testing-enabled NO CODE_SIGN_IDENTITY=-
SIMCTL_CHILD_SUPERJLU_SCHOOL_SIMULATOR="$SIM_URL" SIMCTL_CHILD_SUPERJLU_ACCEPTANCE_SHOTS=1 \
  xcrun simctl launch "$SIMULATOR_ID" io.github.sweetcornna.superjlu --school-simulator-acceptance
SUPERJLU_SCHOOL_SIMULATOR="$SIM_URL" SUPERJLU_ACCEPTANCE_OUTPUT="$SCRATCH/mac" SUPERJLU_ACCEPTANCE_SHOTS=1 \
  "$MAC_APP/Contents/MacOS/SuperJLU" --school-simulator-acceptance

SUPERJLU_SCHOOL_SIMULATOR="$SIM_URL" "$MAC_APP/Contents/Helpers/superjlu" today --json
```

`apps/apple/scripts/verify-release-assets.sh <app>` 校验正式资源和 Release 包内的测试入口。macOS Release 的 `HTTPTests/testLoopbackRequiresExplicitDebugPort` 另验证即使传入端口，宿主也拒绝回环请求。

### CI 接线

Apple Xcode 阶段已包含正式资源构建。主 Agent 可在 `.github/workflows/ci.yml` 的 `jobs.apple.steps` 和 `.github/workflows/release.yml` 的 `jobs.macos.steps`、`jobs.ios.steps` 中，在检出后加同一段 Node 26 安装。

```yaml
      - uses: actions/setup-node@v6
        with:
          node-version: '26'
          cache: npm
- run: npm ci
```

主发布脚本如需校验各自打包的 App，可在 `scripts/release/build-macos.sh` 的 `ditto` 后加 `bash apps/apple/scripts/verify-release-assets.sh "$app"`，在 `scripts/release/build-ios.sh` 的归档检查后加 `bash apps/apple/scripts/verify-release-assets.sh "$archive/Products/Applications/SuperJLU.app"`。Apple 自有发布脚本已调用该检查。

### 发布脚本

两个脚本读取 `ASC_KEY_PATH`、`ASC_KEY_ID`、`ASC_ISSUER_ID` 和 `APPLE_TEAM_ID`，使用 XcodeGen 生成项目。CI 先将对应的签名身份导入钥匙串。macOS 靠团队 ID 选择 Developer ID Application 证书。iOS 编译时使用 Xcode 自动签名，导出后检查 App 和 Widget 的签名及 App Store 描述文件，并核验 IPA 内的隐私清单与实际用到的 API。指定 `APPLE_UPLOAD=1` 可让 Xcode 将归档上传至 App Store Connect，默认值 `0` 导出到本地。Mac DMG 提交公证后装订票据，再检查 Gatekeeper 和代码签名。 [Apple 公证说明](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution)

```sh
export ASC_KEY_PATH ASC_KEY_ID ASC_ISSUER_ID APPLE_TEAM_ID
export APPLE_VERSION=2.0.0 APPLE_BUILD_NUMBER=2
APPLE_UPLOAD=0 apps/apple/scripts/release-ios.sh "$SCRATCH/ios"
apps/apple/scripts/release-macos.sh "$SCRATCH/macos"
```

版本和构建号省略时采用项目默认值。iOS 产物路径为 `SuperJLU.xcarchive` 和 `export/SuperJLU.ipa`，macOS 产物路径为 `SuperJLU-macOS-universal.dmg`，均相对于对应输出目录。两个脚本在 `TMPDIR` 下创建构建目录。macOS 的 DMG 只放裁剪后的 App 和 Applications 链接。

跨语言向量的固定密钥只供测试。生成及反向验证用以下命令。把 `XcodeBuild` 测试的 `TEST_RUNNER_SUPERJLU_SWIFT_VECTORS` 环境变量设为可写输出路径，即可取到 Swift 产生的记录。

```sh
uv tool run --from cryptography python apps/apple/tests/generate-vectors.py
uv tool run --from cryptography python apps/apple/tests/generate-vectors.py "$SCRATCH/swift-vectors.json"
```

在单独终端用 `python3 apps/apple/tests/http-fixture.py` 启动回环样例。Debug App 加 `--bridge-test` 载入自测页，自动模式再加 `--automatic`，保存与打开面板按取消结束。通知未获授权时，测试页检查系统拒绝行为。外链操作使用非法地址验证拦截。正常样例不会访问学校。macOS 加环境变量 `SUPERJLU_TEST_CAPTURE` 可输出页面 PNG，iOS 用 `xcrun simctl io "$SIMULATOR_ID" screenshot "$SCRATCH/ios-testpage.png"`。macOS 的 `StorageTests/testStandaloneCLIAndMCPInIsolatedStorage` 调用 `test-cli.py`。脚本在临时复制的 App 内替换测试核心，使用 XCTest 提供的临时钥匙串，并禁用交互。

日志子系统是 `io.github.sweetcornna.superjlu`。在 macOS 用 `/usr/bin/log stream --predicate 'subsystem == "io.github.sweetcornna.superjlu"'`，在模拟器把同样的命令交给 `xcrun simctl spawn "$SIMULATOR_ID"`。启动消息 `ui.ready elapsed_ms=...` 计到首次就绪。优先取系统进程创建时间，系统不可读时从原生启动构造函数计时。自测结束另有 `Bridge complete` 日志。Release 采用 `-Osize`、全模块优化和链接裁剪。应用打包大小按包内文件字节之和计，IPA 报告压缩后的字节数。

### Atlas 正式资源验收

2026-12-08，使用 Xcode 27.2、macOS 27.0.1 和 iPhone 17 Pro 模拟器（iOS 27.2）。构建来自 Apple 分支起点 `2dad70c` 上的核心和 UI。两端 XCTest 各 15 项通过。iOS 界面测试 1 项通过，覆盖通知授权及 WidgetKit 课程显示。macOS Release 的回环拒绝测试 1 项通过。正式 CLI 读出两节当天课程，MCP 初始化后列出 12 个工具，`courses_today` 返回同两节课程。

| 指标 | macOS | iOS 模拟器 |
| --- | ---: | ---: |
| 5 次进程冷启动到 `ui.ready` 中位数 | 408.5 ms | 2,031.0 ms |
| 登录加 10 模块同步，直连模拟器 RTT 30 ms | 635 ms | 687 ms |
| 稳态 App 及 WebKit 的物理内存占用 | 149.7 MiB | 78.5 MiB |
| 稳态 RSS 合计 / 私有驻留页 | 76.2 / 14.9 MiB | 见模拟器 footprint |
| 签名安装包 | 947,987 B（本地 Developer ID DMG） | 845,618 B（本地 App Store IPA） |

内存采集使用 `footprint`，RSS 使用 `ps`，macOS 私有驻留页使用 `vmmap -pages` 的 `SM=PRV` 驻留页合计。两端调试 App 启动时读取已同步的 37 条课程安排，课表页展示 12 个本周课程块。签名 macOS App 的包内文件共 2,469,725 B，内置 CLI 为 690,224 B。正式 UI 含核心共 452,396 B，逐文件 Brotli 合计 150,501 B。CLI 独立 IIFE 为 351,788 B。

iOS 接受 25 条提醒，最后登记时间为 2026-12-21 09:50（上海）。WidgetKit 实际读取到 26 个课次并生成 60 个时间点，观测到多次重新生成时间线。签名 IPA 的 App、Widget 和 App Store 描述文件通过验证。macOS App、CLI 和 DMG 的 Developer ID 签名以及镜像校验和通过本地验证，公证尚待授权。macOS 调试 App 已完成登录、同步和快照更新，系统拒绝了通知授权。后台自然唤醒及其他 Widget 尺寸的实机显示待验证。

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
