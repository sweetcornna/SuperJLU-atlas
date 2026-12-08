# Linux 外壳接入约定

WebView 从 `superjlu-app://ui/index.html` 加载内嵌资源。WebKit 将 scheme 注册为 secure 和 CORS-enabled，支持 ES modules。响应附 CSP，脚本只从应用源加载。原生消息处理器注册在 WebKit 隔离世界。两段用户脚本只注入应用源的顶层文档，通过该窗口的事件转交消息。页面侧沿用 `window.webkit.messageHandlers.superjlu.postMessage`，返回 Promise。跨源子框和不透明来源子框无法访问顶层中继。

```js
const response = await window.webkit.messageHandlers.superjlu.postMessage({
  id: 1,
  op: 'store.set',
  args: ['example', { value: 42 }],
});
if (!response.ok) throw Object.assign(new Error(response.error.message), response.error);
```

- `id` 由调用者产生，回复原样带回。建议使用单调递增整数。
- `op` 使用 `info` 或 `host.ts` 里的点分方法名。`args` 是方法的参数数组，无参传 `[]`，例如 `http.request` 的 `args` 为 `[request]`，`notify.schedule` 为 `[notifications]`。
- 成功回复为 `{id, ok: true, result}`，空值和 `void` 用 `null`。失败回复为 `{id, ok: false, error: {code, message}}`。字节字段使用标准 base64。
- `host.on` 在 `window` 上监听 `superjlu:host-event`，取事件的 `detail`。原生发送窗口、网络、主题、深链和存储事件。首次 `store.getVersioned`、`store.get` 或 `store.list` 的回复携带待处理的 `storageReset`。WebView 桥先派发事件，再兑现读档 Promise。其他启动事件进入队列。网络、主题和窗口活动状态只保留最新值，深链按序保留。
- `ui.ready` 隐藏原生遮罩并输出 `SuperJLU ui.ready N.NNN ms`。启动失败页绘制后，由前端调用 `ui.failed(code, reason?)` 撤下同一遮罩。日志只记录约定的失败阶段和短错误码。原生深浅色优先读 Settings portal，也监听 GNOME 的 `org.gnome.desktop.interface`。`ui.setChrome` 负责页面偏好覆盖。
- `file.save`、`file.pick` 走 `GtkFileDialog`。取消分别返回 `"cancelled"`、`null`。`open.url` 将 HTTP(S) 链接交给系统默认浏览器。
- CSP 拦截外部嵌入内容。对到达原生导航策略的请求，HTTP(S) 外链交给 `GtkUriLauncher`，其他外部协议被忽略。右键菜单保留文本复制及编辑区的剪切、粘贴和全选。重载或 Web 进程终止后，启动遮罩和事件队列由新页面的 `ui.ready` 接管。
- `clipboard.write` 的 `sensitive` 会添加可被剪贴板管理器识别的提示。`expireSeconds` 到期时只清理自己的内容，提示是否被采纳取决于桌面环境。
- 读取首份 `info` 前等待通知名称和托盘注册的首轮 D-Bus 探测。通知服务可用时公开 `notifications` 和 `schedule-notifications`。在有会话总线的桌面上，宿主可以提前接收提醒计划。原生通知服务出现或退出后触发 `resume`。核心重新读取能力，Linux 前端适配器刷新「更多」中的能力入口。原生包的 `notify.permission` 反映桌面通知服务状态。Flatpak 通过公开的通知门户投递。门户明确拒绝即时或定时通知时，普通权限查询返回 `denied`，即时通知调用也返回 `denied` 错误。收到成功投递回执，或用户主动开启提醒并调用 `notify.permission(true)` 时，宿主清除旧拒绝状态，权限查询返回 `default`。前端可保存提醒设置并提示权限待确认，下次投递由门户判断，再次拒绝时照常记录（L11-2）。旧版门户可能先应答再丢弃，回执只表示门户收到了请求。计划整体替换并返回登记数量与最晚提醒时间。[通知门户接口](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.Notification.html)
- GNOME Shell 找不到便携版的桌面条目并返回 `InvalidApp` 时，当次通知改由 `org.freedesktop.Notifications` 投递。宿主以原通知 ID 记录服务分配的数字 ID，供点击打开课表和撤回使用。[GNOME Shell 48 投递实现](https://github.com/GNOME/gnome-shell/blob/48.0/js/ui/notificationDaemon.js#L659-L676) · [桌面通知协议](https://specifications.freedesktop.org/notification/latest-single/#protocol)
- `widget.publish` 校验版本 `2`。StatusNotifierItem 显示正在上或下一节课，跨日课程显示日期。课前提醒、上课起止和跨日续排共享一个 `CLOCK_REALTIME` 计时器。覆盖日期按北京时间计算，包含 `coveredThrough` 当天。到覆盖到期的零点或未来的 `termBoundary` 时通知核心刷新，先到的日期生效。没有正在上或即将上的课程时，覆盖过期、为 `null` 或缺省会显示「打开 SuperJLU 更新课表」。无覆盖日期时次日零点请求核心刷新。
- 关闭窗口后应用驻留，提醒随应用运行。通过托盘、桌面启动器或 `Ctrl+,` 打开“后台设置”。原生包默认关闭登录时启动。开启后，通过 XDG autostart 启动隐藏窗口，恢复本地数据和课前提醒。启动项设有 `Hidden=true` 或 `X-GNOME-Autostart-enabled=false`，或者目标被移走或失去执行权限时，设置显示为关闭。在应用内重新开启会重建启动项，清除这两个关闭标记。AppImage 登记当前的 `$APPIMAGE` 路径。Flatpak 的后台权限由桌面管理。[XDG 自启动规范](https://specifications.freedesktop.org/autostart/latest/#hidden) · [GNOME 46 自启动判断](https://github.com/GNOME/gnome-session/blob/46.0/gnome-session/gsm-autostart-app.c#L104-L122)
- 托盘退出与 `Ctrl+Q` 先发 `pause`，等页面完成存储操作，包括 CAS 所需的读取和提交，再撤回已送达的通知。提醒计划保存在档案目录。应用重启时恢复待发计划，上课提醒仍以北京时间的下课时间为投递截止。`ui.haptic`、`ui.setBadge`、`back.handled` 返回 `unsupported`。

## HTTP 与 Secret Service

libsoup 会话没有 CookieJar 或缓存，禁用自动重定向。同一主机允许六条连接，会话允许十六条。原生用交给 libsoup 的同一个解析结果校验 `HOST_ALLOWLIST`。响应按解压后的字节流读取，超过 `maxBytes` 时返回 `io`。省略时上限为 24 MiB。头名转小写，重复项分开返回并保留同名项的次序。`image.decodeGray` 在工作线程处理 PNG 和 JPEG，解码前限制为 4,194,304 像素。默认输出灰度，`rgb-lt-50` 按原始 RGB 三通道判定阈值。[libsoup 3.4.4 源码](https://github.com/GNOME/libsoup/blob/3.4.4/libsoup/soup-message-headers.c)

v1 的 Python keyring 默认 Secret Service 后端按 `service` 和 `username` 查询默认钥匙串，创建时附加 `application=Python keyring library`。GNOME Keyring 实测，v1 条目的 `xdg:schema` 是 `org.freedesktop.Secret.Generic`，Atlas 条目是 `io.github.sweetcornna.SuperJLU.Storage`。libsecret 的 `SECRET_SCHEMA_DONT_MATCH_NAME` 让两个条目都按 `service` 和 `username` 匹配。v1 密钥用 `jlu-toolkit/storage-key`。旧 Atlas 密钥用 `superjlu-atlas/storage-key`。新 Atlas 条目带独立 `profile` 属性和 `storage-key-<档案标识>` 用户名。Secret 值是 32 字节随机密钥的 base64。工作线程负责密钥操作。使用加密存储需要可解锁的 Secret Service，缺少服务或默认钥匙串时，错误消息会提示如何恢复。[Python SecretService 后端](https://github.com/jaraco/keyring/blob/v25.7.0/keyring/backends/SecretService.py)

GnuTLS 已随 WebKitGTK 使用，提供随机数和 AES-256-GCM。存储为 `JLUT1`、12 字节 nonce、密文、16 字节 tag。AAD 为 `jlu-toolkit:` 加记录名。旧版导入从 `$XDG_CONFIG_HOME/jlu-toolkit` 读取，默认 `~/.config/jlu-toolkit`，`.enc` 的 AAD 取文件名去掉后缀。迁移入口只读。配置中的旧版根目录可以是符号链接，根目录下按目录描述符读取，拒绝子路径中的符号链接和越界路径。GTK 与独立 CLI 使用同一 Atlas 数据目录与钥匙条目。

GTK、CLI 和 MCP 共用 Atlas 目录下的 `.store-lock`。写操作持独占锁，读取和枚举持共享锁。空档案和旧档案的第一次读取可以没有锁文件。读完发现写方已创建锁时，在共享锁下重读。记录的序号和 JSON 经同一密文认证并原子替换。`store.delete` 和 CAS 写入 `null` 均保存无 JSON 的删除记录。读旧版 JSON `null` 也按删除记录处理。旧 Atlas 的无序号文件从序号 1 继续写入。

## 跨端存储和课表原则

1. **S1**　只有在档案绑定的钥匙串中反复查无密钥，或确认档案密钥后遇到认证标签校验失败，才隔离旧档。Linux 按档案标识搜索全部集合。确认缺失还需要原集合存在、创建时间相符且已解锁。服务不可用、集合变化、锁定和 IPC 失败经过有限退避后报 `crypto`，原目录保留。缺少绑定的旧档案用现有密文逐个验证候选密钥。无法确定唯一的密钥时保留原档并报 `crypto`。损坏的文件头和 JSON 报读取错误。
2. **S2**　包装密钥始终保留。迁移密钥时先用新位置的密钥验证现有密文。Linux 只向持久集合追加新条目。默认集合是会话集合或缺省时，使用持久的 `login` 集合。读回新条目并验证密钥，迁移时再对现有密文验密，通过后保存绑定。旧条目继续保留。
3. **S3**　隔离、清空或忘记账号后旧 CAS 修订号全部失效。Linux 将档案代次放在存储目录外的 `.store-profile`，公开修订号由 13 位代次和 40 位序号组成，总长度在 JavaScript 安全整数范围内。代次 0 保持旧档常用的序号。新代次内不存在的键以该代次的序号 0 参与 CAS。
4. **S4**　重置理由和目标目录先落盘，再移动旧密文到同目录下的 `store-reset-<原因>-<唯一编号>`。在移动或启动中途退出，下次打开继续完成。核心首次读档返回前收到重置事件。GUI 就绪后的确认或核心持久化的关闭提示动作会清除待提示状态。
5. **S5**　隔离档案保留 30 天，在 GUI 就绪或下次写入核心档案时清理。用户忘记账号或显式清空档案时一并清理。Linux 写入忘记账号变更前，先记下待提交密文的摘要。下次 GUI 或 CLI 打开档案时检查本次忘记是否已提交，已提交则继续清理。忘记账号和显式清空时的删除错误返回 `io`，清理成功后清标记。
6. **S6**　`coveredThrough` 缺省或为 `null` 时显示「打开 SuperJLU 更新课表」。已知的个人课程仍显示。只有已确认当天覆盖时，才可以显示当天无课。
7. **S7**　接收方监视记录所在目录及其父目录，识别单条记录的原子替换、整档替换和隔离。配置路径尚未创建时，Linux 监视最近存在的祖先，目录出现后重挂并补扫。Linux 的 `storeChanged` 携带相关记录名，GUI、CLI 和 MCP 共用同一机制。空档案代次变化时也通知 `core_state`。

8. **S8**　`widget.publish` 和 `notify.schedule` 可带 `basis`。它取自 `store.getVersioned('core_state')` 的宿主修订号。原生在 `.store-lock` 内核对，不一致就返回 `conflict`。WebKit 和 JavaScriptCore 共用错误封包。快照和完整计划连同代次、来源修订落盘，省略 `basis` 时沿用 v1.3。无关写入以后原计划仍有效。代次变化使旧计划失效。Linux 在启动、文件监视回调和唤醒时以持久计划对账，进程内计时器的登记与读取计划同在一把锁内。
9. **S9**　`clearAll` 只需要档案目录的文件访问权限，不读取包装密钥。带 SHA-256 校验的 `.store-generation` 原子保存代次高水位。清理先分配高水位加一，就算旧 `.store-profile` 的绑定或代次已经损坏，新修订也不会重用。损坏的旧绑定先移入隔离目录，随后随显式清理一并删除。
10. **S10**　`.store-clearing` 在第一次删除前持久化清理代次和损坏绑定的隔离目标。活动档案、原生发布缓存、通知日志和隔离目录的清理范围固定。忘记账号先记下新档案代次与待提交密文的摘要，密文提交后再推进代次并清理。隔离先记下来源档和目标目录，再搬移密文。旧版导入只读；钥匙串迁移保留原条目。测试在这些步骤之间终止真实进程，重启后从应用自己写下的意图续跑。
11. **S11**　监视器也跟踪清理标记的消失，已观察到同一代次的实例仍会收到完成事件。投递、保存撤回凭据和撤回都持同一把档案锁。Flatpak 门户和原生 GTK 服务使用字符串 ID。freedesktop 服务分配数字 ID，宿主一并记录会话总线和服务实例，撤回时用原来的服务实例与数字 ID。
12. **S12**　失效的托盘和提醒缓存按当前档案代次重新加载。启动后的维护会处理原子写遗留的临时文件。删不掉的过期隔离档案写日志，在下次就绪或写入核心档案时再试，普通保存仍然提交。忘记账号和整档清理会把实际删除错误返回界面。
13. **S13**　到点后重新拿档案锁，读取当前代次和完整计划，再投递提醒或更新托盘。清理和替换计划由同一把锁串行化。测试暂停桌面对文件事件的处理，确认外部进程清档后，到点仍能阻止旧提醒并移除旧托盘信息。
14. **S14**　测试在真实 WebKit 文档中点击启动失败页的「重置本地数据…」和「确认重置」。截断密文与找不到旧密钥的两条路径都经正式桥调用 `store.clearAll`，并等待重载后的 `ui.ready`。
15. **S15**　上课提醒的 `expiresAt` 是北京时间的下课时刻。Linux 在提交给桌面通知服务前核对截止时间，休眠唤醒或进程延迟时，已下课的提醒直接丢弃，仍在上课的照常投递。省略该字段的通知没有投递截止时间。
16. **S16**　新计划在档案锁内与本机的持久待发计划按 `NotificationSpec.id` 核对。已到点的提醒需要同 ID 的待发记录且仍在投递期限内。收到桌面服务的成功回执后，从待发列表移走并记录已送达 ID。重新发布时保留新计划中尚未过期的已送达提醒，撤回其余已送达提醒。旧版缓存记录未来提醒，已到点条目的投递状态不可辨认，因此升级时从未来的提醒继续。

`info().textScale` 读取 GNOME 的 `org.gnome.desktop.interface` 中的 `text-scaling-factor`。没有该设置时取 1。设置变化发出 `resume`，前端照常重读 `info`。发布快照、计划和通知 ID 是权限为 `0600` 的本机缓存，核心档案仍由 AES-GCM 加密。

## 构建与运行

```sh
meson setup build-linux apps/linux --prefix=/usr -Ddebug_bridge=true
meson compile -C build-linux
meson test -C build-linux --print-errorlogs
apps/linux/tests/run.sh build-linux/superjlu /tmp/superjlu-linux-results
```

构建需要 Node 24 或更新版本和 GdkPixbuf 的 SVG 构建加载器（Ubuntu 包 `librsvg2-common`）。首次构建及依赖锁文件变动后执行 `npm ci`。Meson 在各自的构建目录生成 UI 和独立 CLI 的 IIFE 资源。Linux 构建复用前端生成核心启动块 `modulepreload` 的函数。Meson、打包和发布验收都使用共享的标签语法与版本换算。Linux 适配器为托盘提供小组件快照，并为调试版传递模拟器地址。构建日志报告 UI 的 Brotli 体积。图标在构建时转换为 PNG，运行期使用已有的 GdkPixbuf。

`superjlu mcp` 使用换行分隔的 JSON-RPC，持续读取 stdin 以便转发取消通知。stdin 结束后等待已接收的结果，再退出。外壳把请求直接交给 `core.mcp.handle`。MCP 只读打开已有锁文件。空档案读取不会创建目录、锁文件或密钥。其他参数进入普通 CLI。无界面宿主使用 JavaScriptCore 和 GLib 定时器，交互输入 EOF 返回 130。CLI 能读取本地 CSV 文件或 `-` 标准输入，并以 UTF-8 写出 CSV 和 ICS。MCP 在启动处理器时读取 `JLU_SCHEDULE_CSV`、`JLU_GRADES_CSV` 和 `JLU_EXAMS_CSV` 指定的文件。登录和同步等持久化操作需要会话总线和已解锁的 Secret Service。

```sh
apps/linux/tests/run.sh build-linux/superjlu /tmp/superjlu-online online
apps/linux/tests/run.sh build-linux/superjlu /tmp/superjlu-ui acceptance
apps/linux/tests/run.sh build-linux/superjlu /tmp/superjlu-r7-ui r7_ui
apps/linux/tests/run.sh build-linux/superjlu /tmp/superjlu-r8 r8
apps/linux/tests/run.sh build-linux/superjlu /tmp/superjlu-r9 r9
SUPERJLU_SIMULATOR_BASE=http://127.0.0.1:18123 build-linux/superjlu
```

`SUPERJLU_SIMULATOR_BASE` 由调试宿主传给核心的 `simulatorBase`。一旦设置，原生 HTTP 只接受指定的 IPv4 回环端口。`--test-online` 通过核心 API 验证登录、全量同步和提醒。`acceptance` 用 X11 键鼠操作真实界面，用 AT-SPI 观察页面状态。验收五轮两步登录与同步，检查进程沙箱、托盘能力变化及 GUI、CLI、MCP 共存，并保存七页浅色和深色截图。需要已加载的 AppArmor 应用配置、`gir1.2-atspi-2.0`、`xdotool`、`xclip` 和 ImageMagick。发布验收会解出资源并检查模拟器、测试页和 mock 钩子。

R5L-3 在同一条私有 D-Bus 上用 GNOME Keyring 创建档案密钥，删除条目后通过服务全局搜索确认缺失。调试页直接验证首次读取 `core_state` 回包前收到重置事件。测试在 `ui.ready` 前终止进程，再由正式界面启动，验证隔离密文、持久化的重置原因和确认标记。旧测试页在首次读档前等待模拟桌面的能力探测和 `/portal-case` 回环请求。将该请求延迟 3 秒可复现空日志，因为它在 1.5 秒后超时，测试脚本随即停止执行。真实钥匙串响应正常时，删除条目后可完成隔离和启动。旧 CI 的空日志缺少调用阶段信息，历史触发点仍未确认。

## WebKitGTK 实测

4090x2 的 Ubuntu 24.04、WebKitGTK 2.52.6、Xvfb、软件渲染。各配置新启进程五次，记录 `ui.ready` 中位数，于就绪两秒后读取 `/proc/*/smaps_rollup`。RSS 合计包含进程间共享映射。私有内存为 `Private_Clean + Private_Dirty + Private_Hugetlb`。

| 正式 UI 与核心 | 启动 ms | 主进程 RSS / 私有 KiB | 进程树 RSS / 私有 KiB |
|---|---:|---:|---:|
| WebKit 默认 | 546.279 | 204624 / 68104 | 520452 / 213604 |
| `WEBKIT_DISABLE_COMPOSITING_MODE=1` | 456.003 | 202764 / 73848 | 465544 / 173868 |
| `DOCUMENT_VIEWER` | 548.781 | 204236 / 68036 | 519956 / 213524 |
| `DOCUMENT_VIEWER` + 关闭硬件加速，发布配置复测 | 467.973 | 202500 / 73588 | 465528 / 173820 |
| 上一配置加 256 MiB 内存压力基准、每秒检查，实验 | 458.758 | 203188 / 73844 | 463204 / 170908 |

发布配置使用 WebKit 的硬件加速策略 API，省去对环境变量的依赖。应用持有一个 WebView，五组测试均为应用、Web 内容和网络三个进程。旧进程模型 API 在 WebKitGTK 6.0 中没有可用入口。内存压力实验的进程树 RSS 比同轮无压力的试验少 2592 KiB，发布配置采用 WebKit 默认内存压力设置。[WebKit 进程模型](https://webkitgtk.org/reference/webkit2gtk/stable/method.WebContext.set_process_model.html) · [WebKit 内存压力设置](https://webkitgtk.org/reference/webkit2gtk/unstable/struct.MemoryPressureSettings.html)

```sh
meson setup build-linux-release apps/linux --prefix=/usr
meson compile -C build-linux-release
sh apps/linux/tests/release.sh build-linux-release/superjlu
apps/linux/packaging/appimage-tools.sh /tmp/superjlu-appimage
APPIMAGETOOL=/tmp/superjlu-appimage/appimagetool APPIMAGE_RUNTIME=/tmp/superjlu-appimage/runtime \
  apps/linux/packaging/build.sh build-linux-release linux-packages
```

AppImage 使用宿主的 WebKitGTK 6.0、GTK4、GLib 和其他与构建 ABI 兼容的系统库。Ubuntu 24.04 默认限制用户命名空间。deb 为 `/usr/bin/superjlu` 安装 AppArmor 用户命名空间规则，安装时加载，卸载时卸载规则。AppImage 启动图形界面前检查沙箱所需的用户命名空间，检测到限制时显示改用 deb 或 Flatpak 的提示。RPM 需要提供对应 ELF ABI 和 WebKit 沙箱支持的发行版。Flatpak 使用 GNOME Platform 49，由其运行环境管理沙箱。构建脚本把发布版资源交给 GNOME 49 SDK，在 SDK 中重新编译原生程序。[Ubuntu 24.04 发布说明](https://documentation.ubuntu.com/release-notes/24.04/)

```sh
flatpak remote-add --user --if-not-exists flathub https://flathub.org/repo/flathub.flatpakrepo
sh scripts/build-linux/flatpak.sh build-linux-release linux-packages
flatpak install --user linux-packages/SuperJLU-*.flatpak
flatpak run --user io.github.sweetcornna.SuperJLU --version
apps/linux/tests/run.sh build-linux/superjlu /tmp/superjlu-flatpak-test flatpak
```

最后一条用已安装 Flatpak 的真实总线代理运行调试构建的通知测试页。私有会话中的测试门户分别接收投递和明确拒绝，测试页检查桥的返回值和请求目标。

发布流程将标签版本通过 `-Drelease_version` 传给原生 Meson 构建和 Flatpak SDK 构建。Meson 把同一版本传给 JavaScript 打包，验收检查包内 CLI 的 `--version --json` 和 MCP 的 `initialize`。四种包的文件名和包内 `share/superjlu/version` 使用完整版本。deb 和 RPM 的版本字段用原生的 `~` 表示预发布。汇总时用包管理器和解包工具核对这四种产物。

## 第四轮测量

4090x2，Ubuntu 24.04，WebKitGTK 2.52.6，Xvfb 软件渲染。用 deb 安装 AppArmor 配置，系统的非特权用户命名空间限制保持启用。WebKit 内容进程有独立的 PID 命名空间，并启用 seccomp。界面验收在仅有回环接口的网络命名空间内完成，模拟器直连延迟为每请求 30 ms。

| 项目 | 五次中位数 | 口径 |
|---|---:|---|
| 冷启动 | 477.332 ms | 发布 deb，入口到 `ui.ready`。每轮新启应用进程。 |
| 登录 | 575 ms | 调试 deb，从点击「登录」到微信验证码校验通过。包含测试端取码和填码。 |
| 全量同步 | 528 ms | 登录自动触发的 `sync.all`，从调用到所有模块成功返回。 |
| 七页往返 | 394.264 ms | 七页均已打开过，由 X11 点击到 AT-SPI 观察到每个页面可见，七段求和。 |
| 托盘刷新 | 0.244 ms | 同步快照进入原生发布处理到托盘和计时器更新完毕。 |
| 稳态内存 | 353,518 KiB PSS | 登录同步后走完七页，等待 2 秒，累加应用及子进程的 `smaps_rollup`。 |

五轮各有 40–41 个回环请求，模拟器未记录未匹配路由。浅色和深色各七张截图。原生桥的交错计数测试完成 40 次提交，值和修订号都为 40。实际界面另用五个 CLI 并发添加订阅，同时从 GUI 更改主题，五条订阅在运行中的 GUI 可见。先启动的 MCP 保持运行，GUI 登录后同一 MCP 可以读取成绩。

## 第五轮测量

4090x2，Ubuntu 24.04，WebKitGTK 2.52.6，Xvfb 软件渲染。测试在仅有回环接口的网络命名空间内运行。Meson 6 项、默认桥接、在线、五轮 GUI 验收及 MCP 只读均通过。

| 项目 | 五次中位数 |
|---|---:|
| 正式原生构建冷启动至 `ui.ready` | 481.273 ms |
| 调试界面两步登录 | 578 ms |
| 调试界面全量同步 | 567 ms |
| 七页切换一轮 | 365.156 ms |
| 托盘更新 | 0.224 ms |
| GUI 稳态进程树 PSS | 354,555 KiB |

测试标签为 `v2.0.1-rc.1`。deb 535,030 B、RPM 551,992 B、AppImage 1,485,304 B、Flatpak 561,744 B。汇总校验通过，四个包的 SHA-256 均匹配。Flatpak 图形启动实测一次，719.580 ms 到达 `ui.ready`。

## 第七轮验收

在 4090x2 的 Ubuntu 24.04 上运行。界面和通知验收使用只开回环的网络命名空间、Xvfb 和私有会话总线。Flatpak 用 GNOME 49 和实际总线代理连接测试通知门户。Meson 的 6 项测试通过。默认桥接、在线模拟器、五轮正式界面、只读 MCP、钥匙串故障、R6/R7 存储、正式重置和 Flatpak 模式通过。

| 产物 | 字节数 |
|---|---:|
| ELF | 663,840 |
| deb | 516,678 |
| RPM | 534,334 |
| AppImage | 1,464,824 |
| Flatpak | 546,088 |
| 发布版 UI 总资源（逐文件 Brotli） | 230,387 |

发布资源检查通过，首页含 18 条核心预加载链接。CLI、MCP、AppImage 和 Flatpak 的版本为 `2.0.1-rc.1`，deb 和 RPM 为 `2.0.1~rc.1`。四包通过 `bash scripts/release/build-linux.sh --verify`。Meson 拒绝共享语法无效的 `v2.0.1-rc-test.1`。

发布版五次启动的中位数为 494.5 ms，进程树私有内存中位数为 175,704 KiB。五轮正式界面的中位数为两步登录 588 ms、全量同步 1,001 ms、七页切换合计 404.5 ms、同步后托盘刷新 0.337 ms。
