# Windows 宿主桥

## 前端接入

入口是 `https://app.superjlu.invalid/`。WebView2 通过 `WebResourceRequested` 从 exe 资源读取页面和脚本。CMake 构建时从共享前端和真实核心生成资源，再编入 exe。Windows 编译适配器接入共享设计令牌，去掉浏览器的 mock 宿主。页面脚本使用单独文件，CSP 只允许同源脚本，禁止直接发网络请求。通知正文由前端在无脚本的沙箱 iframe 中渲染。宿主只处理当前运行模式的内嵌主文档发来的桥消息。主框、子框和弹窗尝试打开外部 HTTP(S) 地址时，宿主把地址交给系统浏览器，并取消 WebView2 内的导航。

`window.chrome.webview` 由 WebView2 注入。发送 JavaScript **对象**，回复读取 `message` 事件的 `data`。每个请求使用独立数字或字符串 ID。参数按 `host.ts` 的方法声明放在 `args` 数组里。可选参数可以省略。二进制为标准 base64，成功的无返回值操作回复 `result: null`。

```js
chrome.webview.postMessage({ id: 1, op: 'info', args: [] })
chrome.webview.postMessage({ id: 2, op: 'store.set', args: ['session', { example: true }] })
chrome.webview.postMessage({ id: 3, op: 'store.getVersioned', args: ['core_state'] })
chrome.webview.postMessage({ id: 5, op: 'ui.ready', args: [] })
```

```json
{"id":2,"ok":true,"result":null}
{"id":3,"ok":true,"before":{"type":"storageReset","reason":"corrupt"},"result":{"value":null,"rev":4294967296}}
{"id":4,"ok":false,"error":{"code":"denied","message":"HTTP 目标不在允许名单中"}}
{"event":{"type":"command","name":"open-tab:schedule"}}
```

`on(listener)` 由前端注册，同一个消息监听器分发 `data.event`。窗口发出 `resume`、`pause`、`network`、`colorScheme`、`deepLink`、`command`、`storeChanged` 和 `storageReset`。档案读取回复可以携带 `before`，桥在兑现读取 Promise 前同步派发其中的事件。`ui.ready` 撤去启动遮罩并发送其他待处理事件。

托盘的「打开课表」与「同步」会唤醒已有窗口或重建 WebView。MSIX 注册 `superjlu://` 协议。深链进程同时等待单实例锁和主窗口就绪。取得锁后用原深链启动，发现就绪窗口时用 `WM_COPYDATA` 转发，收到确认后退出。窗口交接期间继续等待和转发。

| 操作 | Windows 行为 |
| --- | --- |
| `info` | 报告系统版本、环境、主题、动效偏好和可用能力。`textScale` 每次读取 Windows `UISettings.TextScaleFactor`，窗口回到前台或系统文字大小变化时，前端重读。桌面为 `windows`，CLI 和 MCP 为 `headless`。 |
| `http.request` | 系统 WinHTTP 和证书库。关闭 Cookie 管理和自动重定向。WinHTTP 无客户端 HTTP 响应缓存。头名小写，同名头各为一项，保留同名值的顺序。不同名称的头使用 WinHTTP 导出的顺序。整体超时涵盖传输及读取响应体。WinHTTP 解压 gzip/deflate，按解压后字节数检查 `maxBytes`，缺省 24 MiB。Brotli 等未解码响应及超限响应均返回 `io`。 |
| `store.get/set/delete/list` | 加密 KV，支持 `null`、布尔、字符串、数值、数组和对象。键名按契约校验。 |
| `store.getVersioned/compareAndSet` | 声明 `store-cas`。初始档案的空键修订号为 0。重置后空键返回新代次的起点。每个键成功写入和删除各递增 1。CAS 失配返回 `null`。删除保留加密空记录和修订号。 |
| `store.clearAll` | 确认重置时在档案锁内递增代次、清空活动记录与隔离归档、移除托盘课表与提醒缓存并清除待送标记。空档案也递增代次。保留 Atlas 密钥条目。其他实例从目录变更收到 `storeChanged`。 |
| `prefs.get/set` | 键和值的格式与 `store` 一致，偏好文件以明文 JSON 保存。 |
| `legacy.list/read` | 使用相对于旧数据根目录的斜杠路径。读普通文件为 base64 字节，读 `.enc` 为解密后的 base64 字节。缺失返回 `null`。 |
| `image.decodeGray` | WIC 解 JPEG 或 PNG。像素为每行连续的 8 位灰度。传入 `{mask: "rgb-lt-50"}` 时按未预乘的三个颜色通道取值，全部小于 50 输出 0，其余输出 255。 |
| `open.url` | 打开 HTTP 或 HTTPS 的系统浏览器。`preferInApp: true` 返回 `unsupported`。 |
| `file.save/pick` | 使用系统保存和打开对话框。取消分别返回 `cancelled` 和 `null`。选择器支持扩展名、常见 MIME 与系统注册 MIME，并在读入前检查 `maxBytes`。 |
| `clipboard.write/read/clear` | Unicode 文本。敏感写入标记不进入 Windows 剪贴板历史、云同步和监控处理。到期时按剪贴板序列号核对，原写入内容仍在时才清空。其他进程暂时占用剪贴板时，宿主保留该次清除任务。计时由进程负责。 |
| `notify.permission/show/schedule` | MSIX 使用 Windows Toast，便携版使用带应用图标的 Shell 通知。批量重排保存加密计划，托盘进程运行期间投递。无偏移的 ISO 时间按北京时间解释，显式偏移按传入值解释。通知点击可以发出 `deepLink`。 |
| `widget.publish` | 托盘接收 v2、上海时区的快照，保存加密副本，显示今日课表和下一节课。`widgets` 启用共享核心的快照发布。`tray` 声明托盘入口。 |
| `ui.setChrome/ready/setBadge` | 更新原生底色、标题栏和任务栏角标。颜色接受 `#RGB` 与 `#RRGGBB`。首次就绪记录启动毫秒数。 |
| `ui.failed` | 撤去启动遮罩并记录阶段和错误短码。页面重新加载时恢复遮罩并重新等待启动结果。 |
| `ui.haptic`、`back.handled` | 返回 `unsupported`。 |

无窗口模式提供 HTTP、存储、迁移、图像、剪贴板和就绪操作。普通 CLI 可保存快照和提醒计划。桌面进程负责托盘和系统投递，并提供文件对话框、外链和任务栏角标。

## WinHTTP 响应头顺序

同一个 Windows 模拟器响应依次发送 `Set-Cookie: a=1`、`Location` 和 `Set-Cookie: b=2`。Windows CI 上，`WinHttpQueryHeaders` 的 CRLF 文本、线缆编码格式和 `WinHttpQueryHeadersEx` 都返回 `Location` 在两个 Cookie 之前。同名 Cookie 的两条记录及其先后顺序都在。这里保留冻结契约的响应结构，宿主契约 v1.1 允许采用 WinHTTP 导出的异名头顺序。详见 [Windows 对照运行](https://github.com/sweetcornna/SuperJLU-atlas/actions/runs/48011470263)。

## 启动与托盘

窗口和 WebView2 环境异步启动。桌面使用档案目录内的 `webview2`。CLI 与 MCP 在同一 Windows 账户、会话、窗口站和桌面内共用一份 WebView2 配置，保存在档案目录外的 `%LOCALAPPDATA%\SuperJLU\EBWebView-headless` 下。任务栏最小化或关闭窗口时，WebView2 进入低内存状态并尝试挂起。托盘菜单的「仅保留托盘」彻底释放 WebView2，之后继续从原生课表快照显示课程并投递提醒。 [WebView2 用户数据目录](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/user-data-folder#how-many-udfs-are-created)

预约刷新取覆盖末日次日与学期边界中较早的北京时间零点。没有确认覆盖时，从生成日算 14 天或在学期边界刷新，取较早的未来时间。仅托盘启动时，课表快照和提醒计划任一缺失或读失败，就立即启动隐藏核心，从本地档案重建两份缓存。成功发布后关闭 WebView2。

定时提醒的待投递内容和已投递 ID 一起加密保存。上课提醒的 `expiresAt` 是下课时间。到点、唤醒或重试时，仍在上课就补发，到下课时间即丢弃。缺省 `expiresAt` 的提醒没有截止时间。便携版逐条提交气泡，Shell 报告气泡已显示后才接受对应的点击链接。

默认关闭登录时启动。便携版在托盘点「开机启动」切换，MSIX 的「开机启动设置」打开系统设置。两种方式启用后都从仅有托盘的状态开始。

托盘菜单按系统主题取设计系统颜色，文字、间距和圆角来自生成的令牌。系统 Toast 负责系统主题、文字布局和无障碍呈现，应用提供品牌图标、文案与跳转地址。

## 凭据和迁移

- Atlas 写入 `%LOCALAPPDATA%\SuperJLU\Atlas`。加密记录使用独立的 Credential Manager 服务名 `SuperJLU.Atlas`，用户名 `storage-key`。Windows 系统生成 32 字节密钥和每次写入的 12 字节 nonce。
- 旧版目录为 `%USERPROFILE%\.config\jlu-toolkit`。`XDG_CONFIG_HOME` 有值时读取其下的 `jlu-toolkit`。迁移仅打开旧数据用于读取。
- 已读本机 UV 缓存的 keyring 25.7.0 源码 `keyring/backends/Windows.py` 和仓库的 `jlu_toolkit/secure_store.py`。keyring 用 `CRED_TYPE_GENERIC`，主条目 `TargetName=jlu-toolkit`、`UserName=storage-key`。服务同名凭据冲突时，`_resolve_credential` 查找 `TargetName=storage-key@jlu-toolkit`。值是 32 字节密钥的 base64 文本。Windows 后端写 UTF-16 字节，旧条目读取兼容 UTF-8；写入数据长度按 UTF-16 code unit 计算。Atlas 以同种编码写入自己的服务名。
- `JLUT1` 文件为 `"JLUT1" + nonce[12] + ciphertext + tag[16]`。AES-256-GCM 的 AAD 是 UTF-8 编码的 `jlu-toolkit:<name>`，旧文件使用不带扩展名的记录名。测试向量由 Python `cryptography` 生成，使用固定公开测试密钥。
- Windows 主存储的版本头包含 `SJW1`、8 字节小端修订号、4 字节小端写入进程 ID 和 1 字节存在标记。头的 base64 编码加入 AES-GCM 的 AAD。已存在的 JLUT1 记录从修订号 1 开始，第一次更新时换用新格式。

### 跨端存储与显示约定

- **S1**　在档案绑定的凭据库中重复确认密钥缺失，或 AES-GCM 返回认证标签不匹配，才启动隔离。Windows 凭据和 BCrypt 调用遇到临时失败时分别退避 20 和 40 毫秒后重试。重试耗尽时返回 `crypto`，用户可从启动失败页重新启动。凭据编码无效和密文格式无效也返回 `crypto`，保留原档案。
- **S2**　保留包装密钥。迁移密钥时，先用已有密文验证新位置的密钥，再删除旧条目。Windows 旧版迁移只读旧版密钥。有效的 Atlas 密钥继续使用。档案清空后，首次需要加密写入时才初始化缺失或格式损坏的主密钥。
- **S3**　修订号的高 21 位是档案代次，低 32 位是单键序号。空键序号为 0。清空、隔离和忘记账号都推进代次，旧 CAS 读数随之作废。忘记账号时，先验证保留记录原有的认证头，再把它们的逻辑修订号提升到新代次。
- **S4**　恢复记录保存批次、原因、阶段和待通知状态。隔离将主存储和托盘缓存移到 `storage-quarantine/<代次>/`。GUI、普通 CLI 和仅托盘的隐藏核心都在档案锁内同时读取档案与该代次的待送状态，通过首个读取回复的 `before` 发送重置事件。核心成功持久化提示后，宿主清除待送标记。提示留在核心档案内，直到用户确认。新代次停用旧版迁移。
- **S5**　隔离批次保留 30 天，在启动和常驻时的每日清理中处理。用户忘记账号或调用 `store.clearAll` 时，一并清除隔离归档。
- **S6**　托盘优先显示快照中的已知课程。没有课程可显示时，`coveredThrough` 为 `null`、缺省或已过期才提示「打开 SuperJLU 更新课表」。只有已确认覆盖的空白日才显示「今天没有课」。
- **S7**　接收端监视档案根目录，在原子替换、目录移出和恢复完成时比较上一次成功扫描的键与修订号。零字节通知和 `ERROR_NOTIFY_ENUM_DIR` 都触发重新扫描。扫描遇到占用等错误会记录诊断、保留上次结果，并在文件释放后补扫。常驻应用看到新的隔离代次就清空旧课表、提醒和角标，等恢复完成后再加载。 [Windows 目录变化通知](https://learn.microsoft.com/windows/win32/api/winbase/nf-winbase-readdirectorychangesw)
- **S8**　`widget.publish` 和 `notify.schedule` 的 `basis` 使用 `store.getVersioned('core_state')` 返回的宿主修订号。Windows 在同一档案锁内比较修订号，失配返回 `conflict`，匹配才写入加密快照或计划及其 `basis`。GUI 和隐藏 WebView2 保留该错误码。已保存的内容在同代次内继续有效。缺省时沿用 v1.3 的代次检查。启动和目录变更后读取持久计划，在档案锁内设置进程计时器，回调也在锁内重读计划。
- **S9**　`clearAll` 仅使用文件系统和档案锁。独立的 `storage-generation.watermark` 保存代次及其反码，原子更新。档案元数据损坏时保留为 `storage-generation.invalid`，以可验证的高水位推进代次后继续清理。
- **S10**　在移动或删除档案前，先落盘阶段、代次和旧 MSIX 包标识。迁移来源另存于 `storage-msix-source`。中途切换为清理时，按该来源清空私有和共享目录。忘记账号先暂存更新后的加密档案，再写清理意图。待撤回的 Toast 标签按代次提前落盘，清理阶段意图生效后旧代次的标签就进入待撤回范围。
- **S11**　中断续跑在原代次写回完成状态，目录监视器随即发出 `storeChanged`。MSIX Toast 在投递前保存系统标签，撤回成功后才删除标签。Windows 将通知历史限定在包身份内，便携版发起清理时，已运行的 MSIX 实例收到变更后处理标签，未运行时在下次启动处理。 [Windows Toast 撤回接口](https://learn.microsoft.com/en-us/uwp/api/windows.ui.notifications.toastnotificationhistory.remove)
- **S12**　遗留写入临时文件即使被占用，也允许迁移已提交的主档案。损坏的托盘缓存由隐藏核心重建。过期归档或临时文件清理遇到占用时记录原因，常驻维护会再次处理。显式重置和忘记账号会报告实际删除失败。
- **S13**　便携版开始显示下一条气泡、MSIX 调用系统 Toast、定时提醒派发和托盘快照刷新时，在档案锁内复核代次。定时提醒还会重读当前持久计划。代次变化时取消旧气泡队列和提醒计时器。
- **S14**　Windows CI 用 Playwright 打开正式启动失败页，在截断密文的情况下点「重置本地数据…」和「确认重置」，走真实 WebView2 桥的 `store.clearAll`。同一用例检查隔离归档已删除，重载后恢复登录入口。
- **S15**　便携版的定时器和唤醒回调按 `expiresAt` 筛选。MSIX 的托盘计时器提前一秒醒来，把提醒交给 Windows 在原时刻投递，并将下课时间写入 `ScheduledToastNotification.ExpirationTime`。唤醒时已错过原时刻的提醒，在仍有效时用携带同一过期时间的即时 Toast 投递。档案重置时一并撤下待显示的系统 Toast。Windows 对已接管的计划 Toast 有五分钟离线投递窗口。 [计划 Toast 的过期属性](https://learn.microsoft.com/en-us/uwp/api/windows.ui.notifications.scheduledtoastnotification.expirationtime) · [Windows 计划通知](https://learn.microsoft.com/en-us/windows/apps/develop/notifications/app-notifications/app-notifications-scheduled)
- **S16 / W9-1**　重发提醒计划时，在档案锁内读取磁盘待发队列。已到点且仍有效的提醒只有同 ID 仍待发才会留下。未来提醒按新计划替换，关闭提醒或移除课程会撤销对应条目。仍有效且仍在计划中的已投递提醒继续显示。便携版气泡与 MSIX 计划和即时课程 Toast 均使用核心提供的 `NotificationSpec.id`。
- **W9-3**　便携版托盘按当前 EXE 的命令核对 `HKCU` 的 `Run` 登记。移动 EXE 后「开机启动」显示为未开启，点击一次写入当前位置。

## CLI 与 MCP

`superjlu.exe mcp` 通过隐藏 WebView2 读取 UTF-8，每行一个 JSON-RPC 消息，回复各占一行，诊断走 stderr。MCP 可读取 `JLU_SCHEDULE_CSV`、`JLU_GRADES_CSV` 和 `JLU_EXAMS_CSV` 指向的文件。CLI 支持本地 CSV 文件或标准输入，并能把 UTF-8 输出写入指定文件。Windows GUI 子系统允许启动时没有控制台窗口。程序化调用传入 stdio 管道。PowerShell 交互调用若要等待程序退出，可用 `Start-Process -NoNewWindow -Wait`。

CMake 将核心 IIFE 编入隐藏页。页面建立 `globalThis.host` 并调用 `globalThis.SuperJLUCore.createSuperJLU`。普通 CLI 启动时恢复档案，调用 `core.init()` 并报告 `ui.ready`。MCP 直接把 JSON-RPC 交给 `core.mcp.handle`，只读档案。Windows CI 对同一份 IIFE 发起真实 CLI 帮助以及 MCP 初始化、工具列表和本地工具请求。

各进程对同一档案根目录的 `storage.lock` 加跨会话字节范围锁。读取修订、创建主密钥和原子替换均在锁内。临时文件刷新完成后，修订号与密文一起提交。替换遇到拒绝访问或共享冲突时按 10、20、40、80 毫秒重试，最终错误附带目标路径。宿主用记录里的进程 ID 过滤自己的普通写入，把外部变更和移除的键送给核心。MCP 使用已有的锁文件，遇到旧档案或空目录时保持只读。GUI 的单实例激活与 CLI、MCP 的运行相互独立。

## 构建与测试

```powershell
cmake -S apps/windows -B build/windows-release -A x64 -DBUILD_TESTING=OFF
cmake --build build/windows-release --config Release --parallel
apps/windows/packaging/package.ps1 -Exe build/windows-release/Release/superjlu.exe -Output build/windows-package
```

需要 Node 26。CMake 从仓库根目录运行 `npm ci` 和核心构建，再用共享 UI 的真实核心构建配置生成 Windows 资源。构建沿用 UI 的精简实体表插件，并按实际模块图注入 `modulepreload`。构建调用系统 LZMS 压缩资源，WebView2 请求单个资源时才展开。CMake 从 NuGet 下载并验证固定 SHA-256 的 WebView2 SDK，链接静态 loader。MSVC Release 使用静态 CRT、面向大小的优化、全程序优化和链接裁剪。运行需要系统 Evergreen WebView2 Runtime。MSIX 默认未签名，Store Identity 和 Publisher 在注入发布值后使用。签名可设置 `SIGN_TOOL` 与 `SignPath`。打包脚本先核验 EXE 发布标记，再输出两个产物的 SHA-256。

MSIX 使用 `desktop6:FileSystemWriteVirtualization=disabled` 和 `unvirtualizedResources`，使 GUI 与便携 CLI 共享真实的 LocalAppData、文件锁和目录通知。Windows 10 2004 的部署下限支持这项系统设置。共享档案会在卸载 MSIX 后保留。升级后首次从包身份启动时，若共享位置没有档案，会用当前 Windows 凭据验证 `%LOCALAPPDATA%\Packages\<PFN>\LocalCache\Local\SuperJLU\Atlas` 的加密记录，验证通过再迁入共享目录。迁移阶段随档案状态持久化，下次启动可继续完成。已有共享档案优先。 [MSIX 文件系统写入虚拟化](https://learn.microsoft.com/en-us/windows/msix/desktop/flexible-virtualization)

GitHub 旁加载发行由 `scripts/build-common/version.mjs` 统一校验和换算版本。相同的 `X.Y.Z` 下，Alpha、Beta、RC 的第四段分别为 0–9999、10000–19999、20000–29999，正式版使用 65535。预发布编号缺省为 0。旧映射直接将 Beta 编号用作第四段，旁加载升级必须选择高于已安装版本的包。签名验收使用旧映射的 `2.0.1.20002` 和新映射的 `2.0.1.20003` 测试原地升级。Microsoft Store 的 UWP 提交流程保留第四段，若走该渠道，需使用符合商店要求的版本映射。 [Microsoft Store 包版本规则](https://learn.microsoft.com/en-us/windows/apps/publish/publish-your-app/msix/app-package-requirements#version-numbering-for-windows-10-and-11-packages)

构建从 `packages/core/src/allowlist.ts` 的 `HOST_ALLOWLIST` 生成 C++ 表。使用 `ATLAS_DEBUG_BRIDGE=ON` 构建后，可显式传入 `--simulator <数据目录> <端口>`。这时所有原生 HTTP 请求只允许 `http://127.0.0.1:<端口>`，并由真实核心将学校请求映射到该端口。普通启动继续使用核心生成的白名单。发布版去掉测试页面、模拟器入口和测试脚本。

Windows Actions 运行原生测试、WebView2 桥接自测、真实核心模拟器验收与内存启动对照，并上传截图和测试结果。浏览器参数对照以不同文件名启动同一 EXE，通过 runner 的机器策略给该文件配置实验参数，并从 WebView2 实际命令行记录生效项。

模拟器验收通过 Playwright 控制真实 WebView2 的账号密码、微信码、主题菜单和侧栏。冷启动用新数据目录，登录计时从提交密码到成功提示，全量同步计时到完成提示及侧栏同步时间。页面切换在七页均加载后计时，从课表走到更多再返回，每页等两次渲染帧。托盘计时从启动隐藏 WebView2 前开始，到快照发布及加密写盘后结束。稳态内存取完成导航后静置 5 秒的应用及子进程工作集和私有字节总和。各项跑 5 次取中位数，截图和样本保存在 Windows CI 的 `windows-shell-evidence`。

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

普通启动日志为 `%LOCALAPPDATA%\SuperJLU\Atlas\startup.log`。普通 CLI 在同目录以进程 ID 加启动耗时的格式追加到 `startup-headless.log`。MCP 启动保持只读。测试页使用自测输出目录的 `startup.log`。日志字段 `process_start_to_ui_ready_ms` 从 Windows 进程创建时间计时，止于宿主收到首次 `ui.ready`。同时记录环境创建、控制器创建与页面就绪的耗时，并分别测量首次创建数据目录和复用数据目录的冷启动。
