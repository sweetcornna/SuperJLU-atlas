# JS ⇄ 原生桥协议（packages/ui/src/bridge）

契约本身是 `packages/core/src/host.ts` 的 `HostBridge`。本文件只规定 **WebView 内的传输方式**，
供 apps/apple、apps/android、apps/windows、apps/linux 的原生实现对齐。JS 侧实现：`rpc.ts` + 各平台适配器。

## 1. 消息

```
JS → 原生   { id: number, op: string, args: unknown[] }
原生 → JS   { id, ok: true, result? } | { id, ok: false, error: { code: HostError['code'], message } }
原生 → JS   { event: HostEvent }            // 仅 Android 端口 / WebView2 通道；见 §3
```

- `op` = HostBridge 上的方法路径：`info`、`http.request`、`store.get|set|delete|list|getVersioned|compareAndSet`（后两个为契约 v1.3，仅声明能力 `store-cas` 的宿主实现，核心按能力调用）、`prefs.get|set`、`legacy.list|read`、
  `image.decodeGray`、`open.url`、`file.save|pick`、`clipboard.write|read|clear`、`notify.permission|schedule|show`、
  `widget.publish`、`ui.setChrome|haptic|setBadge|ready|failed`、`ui.setTabBar|menu|confirm|dragWindow`（v1.5，可选，按能力声明）、`back.handled`。
  其中 `ui.failed` 已在契约 v1.3 写入 host.ts（`HostBridge.ui.failed?`，可选；见 §5「启动失败」）。
- `args` 是位置参数，末尾的 `undefined` 会被去掉（`prefs.get('theme')` → `args: ['theme']`）。
- 平台不支持的 op 回 `{ ok:false, error:{ code:'unsupported' } }`，并且不要在 `AppInfo.capabilities` 里声明对应能力。
- 未知 `error.code` 在 JS 侧归为 `internal`；无法解析的消息直接丢弃（`decodeInbound` 对任意输入不抛异常，有模糊测试）。
- 超时（JS 侧）：`http.request` = `timeoutMs + 5 s`；`file.save`、`file.pick`、`notify.permission`、`legacy.read`、`ui.menu`、`ui.confirm` 不设；其余 30 s。

## 2. 各平台通道

| 宿主 | 识别 | JS → 原生 | 原生 → JS（回复） |
|---|---|---|---|
| Apple（WKWebView）、Linux（WebKitGTK ≥ 2.40） | `window.webkit.messageHandlers.superjlu` 存在 | `postMessage(msg)`，返回 Promise | WithReply 的回复值：上面的回复信封（也接受直接返回 result 值；reject 视为 `internal`） |
| Windows（WebView2） | `window.chrome.webview` 存在 | `chrome.webview.postMessage(msg)`（对象；原生读 `WebMessageAsJson`） | `PostWebMessageAsJson(回复信封)` |
| Android（WebView） | UA 含 `SuperJLU-Android` | 经 MessagePort 发 `JSON.stringify(msg)` | 同一端口发回复信封（JSON 字符串） |

Android 端口移交：页面加载完成后原生 `postWebMessage(new WebMessage("superjlu:port", new WebMessagePort[]{port}), Uri.parse(appOrigin))`。
JS 只接受**第一次**、`event.source == null`、数据恰为 `"superjlu:port"` 的移交；端口到达前的调用排队。

## 3. 宿主事件（HostEvent）

所有平台都支持同一个 DOM 通道（Apple 侧已按此实现）：

```js
window.dispatchEvent(new CustomEvent('superjlu:host-event', { detail: { type: 'resume' } }))
window.dispatchEvent(new CustomEvent('superjlu:safe-area', { detail: { top, right, bottom, left } }))   // 安全区变化（旋转等）
```

原生用 `evaluateJavaScript` / `callAsyncJavaScript` / `webkit_web_view_evaluate_javascript` / `ExecuteScript` 执行即可（这些 API 不受页面 CSP 限制）。
Android 与 WebView2 也可以走消息通道发 `{ event: HostEvent }`。

- **在 `ui.ready` 之前产生的事件请缓冲**，ready 后按序派发（同类 `network`/`colorScheme`/`pause`/`resume` 只保留最后一个）；冷启动的 `deepLink` 与 `storageReset` 必须保留。
- `back`（Android 返回键）：JS 处理后调用 `back.handled(true|false)`。`false` 表示 UI 已在根页面，原生自行退到后台/退出。
  JS 的处理顺序：关闭最上层浮层（sheet/对话框/菜单）→ 当前 tab 的栈出栈 → 非课表 tab 回到课表 → 未处理。
- `backProgress`（契约 v1.6，只有声明 `predictive-back` 的宿主发）：`{ type: 'backProgress', progress: 0–1 | null, edge: 'left' | 'right' }`。返回手势途中逐帧发，`null` 表示取消；松手完成时照常发 `back`。
- `command`：见 §6。
- `deepLink`：`superjlu://tab/<id>`、`superjlu://schedule/week/<n>`、`superjlu://schedule/today`，其余忽略。
- `storageReset`（契约 v1.3）：`{ type: 'storageReset', reason: 'key-missing' | 'corrupt' }`。宿主在启动时发现主密钥缺失（换机、从备份恢复）或密文损坏、已隔离旧密文并以空存储启动时发**一次**（缓冲到 `ui.ready` 之后）。
  核心收到后清空本地档案并置 `AppState.storageReset = { reason, at }`（持久化，等用户确认）；UI 据此显示一次性错误提示「本机数据无法解密，已重置，请重新登录」（带「重新登录」按钮，15 秒，不会被随后的普通提示顶掉），显示满 15 秒或点了「重新登录」后调用 `notices.dismissStorageReset()`；同一次运行里只提示一次。
  `reason` 只能是这两个值（不是 `missingKey` 之类），其他值整条事件被 JS 丢弃，核心也就收不到。UI 已经负责提示，宿主不要再弹自己的原生提示，否则用户会看到两次。
- `storeChanged`（契约 v1.3）：`{ type: 'storeChanged', names: string[] }`，JS 侧桥接按原样转给核心（UI 本身不处理）；`names` 必须是字符串数组。
- 不认识的 `type` 或字段形状不对的事件会被 JS 丢弃（`bridge/rpc.ts` 的 `isHostEvent`），契约新增事件时要同步那里的名单。

## 4. Tab / 路由 id（稳定，原生菜单与快捷键可用）

`schedule` 课表 · `grades` 成绩 · `exams` 考试 · `academic` 学业 · `rooms` 教室 · `notices` 通知 · `more` 更多

## 5. 页面加载

- dist 内全部为相对路径；请用自定义 scheme / 虚拟主机以**安全上下文**提供（Apple：`superjlu-app://bundle/`）。
  `.js` 必须以 `text/javascript` MIME 返回（ES 模块）。
- CSP 由 `index.html` 的 meta 声明；原生若再加响应头 CSP，不得比它宽。
- 原生在 `ui.ready` 前显示与 `tokens.json` `color.<scheme>.bg` 同色的背景占位；UI 首帧后调用 `ui.ready`，之后用 `ui.setChrome` 同步主题色。
- **启动失败**：宿主握手（`info`）、核心块加载、核心 `init()`（只读本机存储，例如解密失败）或首帧渲染任一步失败时，UI 画出错误页
  （重新启动 / 导出诊断信息 / 重置本地数据，后者二次确认后清空 `store.list()` 里的全部条目），**不会**再调用 `ui.ready`，
  而是在错误页画好后（两帧之后）调用 `ui.failed(code, reason?)`：`{ op: 'ui.failed', args: [code] }` 或 `args: [code, reason]`。
  原生收到后**同样撤下启动占位**并照常回复 `{ ok: true }`（不支持的旧外壳回 `unsupported`，UI 忽略）。
  - `code`（失败阶段，固定取值）：`host` 宿主握手失败 · `core-load` 核心块下载/执行失败 · `init` 核心初始化失败 · `render` 首帧渲染失败。
  - `reason`（可省）：错误自带的短代码（`UserError` / `HostError` 的 `code`，匹配 `^[a-z][a-z0-9-]{0,31}$`），只用于原生日志；不含个人数据。
  - 「重新启动」= 页面 `location.reload()`：原生在页面重新加载后要重新走一遍端口移交（Android）/ 事件缓冲，并再次等待 `ui.ready` 或 `ui.failed`。
  - 在 `info` 之前就失败（例如桥本身不可用）时 UI 无法通知原生；原生应为启动占位设超时兜底（建议 15 s 后撤下并显示原生错误提示）。
- **导航策略（必需）**：WebView 只允许加载应用自身来源；主框或任何子框（含 `<SafeHtml>` 的 srcdoc iframe）要导航到别处时一律拦截——
  http(s) 交给 `open.url` 的同一逻辑（系统浏览器 / 应用内浏览器），其它 scheme 直接丢弃。
  Apple：`WKNavigationDelegate.decidePolicyFor`（`navigationAction.targetFrame` 非主框也要判）；Windows：`NavigationStarting` + `FrameNavigationStarting`；
  Android：`shouldOverrideUrlLoading` 对子框不可靠，需配合 `shouldInterceptRequest` 拒绝非本地请求。
  UI 侧已保证 SafeHtml 框内没有可导航的 href（链接改为 `data-href` + 框外「文中链接」按钮），这一条是纵深防御。
- 不要打开 WKWebView 的 `allowsBackForwardNavigationGestures`：iOS 左边缘右滑返回由 UI 实现（单页应用没有浏览历史）。

### 5.1 `open.url` 的应用内地址（`superjlu://…`）

`open.url` 默认只接受 http(s)（交给系统浏览器 / 应用内浏览器）。下列 `superjlu://` 地址表示**打开宿主自己的原生页面**，
宿主实现后回 `{ ok:true }`；没有该页面的宿主一律回 `{ ok:false, error:{ code:'denied' | 'unsupported' } }`，不要交给系统浏览器。

| 地址 | 平台 | 作用 | UI 入口与显示条件 |
|---|---|---|---|
| `superjlu://android-settings` | Android | 打开原生「小组件与后台设置」页（`BackgroundSettings.show`：添加桌面小组件、引导国产 ROM 打开自启动/后台运行/电池优化白名单） | 「更多 → 提醒与小组件 → 小组件与后台设置」；`platform === 'android'` 且声明了 `widgets` 或 `background-sync` |

兼容：Android 宿主在实现这条 `open.url` 之前，UI 收到拒绝后回退为主框导航到应用来源下的 `/android-settings`
（`WebAssets.shouldOverrideUrlLoading` 已拦截该路径并打开同一原生页）。实现后这条回退不再触发，可随时删掉；
`scripts/build-android/more.tsx` 的「更多」覆盖页也不再需要（上课提醒与该入口已由 `pages/more` 原生提供）。
上课提醒：UI 选择非「关」的分钟数前先调 `notify.permission(true)`，非 `granted` 时不保存并提示去系统设置开启通知。

## 6. 命令名（`{type:'command', name}`，菜单栏 / 托盘 / 全局快捷键）

| name | 作用 |
|---|---|
| `sync` | 同步全部教务数据（等同 ⌘R / Ctrl+R） |
| `settings` | 打开「更多」（等同 ⌘, / Ctrl+,） |
| `open-tab:<id>` | 切到某个 tab（id 见 §4）；系统标签栏被点时也发这个 |
| `search` | 打开搜索（系统标签栏旁的搜索钮） |

未知命令名 UI 忽略。退出确认之类的命令目前不处理：原生直接退出即可（UI 没有需要保存的未提交状态，核心写入是即时的）。

## 7. 系统控件（v1.5，可选）

宿主在 `capabilities` 里声明后 UI 才调用；没声明就用页面自己画的同形部件，其他宿主不用改。

| 能力 | op | 说明 |
|---|---|---|
| `native-tabbar` | `ui.setTabBar({items, active, hidden}) → {inset}` | 状态变化时整份下发，宿主画系统标签栏和搜索钮；`inset` 是标签栏占用的底部高度（含安全区），UI 据此给内容留白。点击回发 `open-tab:<id>` / `search` 命令，选中项以 UI 下发的 `active` 为准 |
| `native-menu` | `ui.menu({anchor, label, items}) → 下标 \| null` | `anchor` 是按钮在视口里的矩形；没选返回 `null`。`items` 只含显示用字段（label / icon / checked / disabled / hint） |
| | `ui.confirm({title, message, confirm, cancel, danger}) → boolean` | 系统提醒框 |
| `native-sidebar` | `ui.dragWindow('move' \| 'zoom')` | macOS：标题栏隐藏、侧栏材质由宿主铺在透明的 WebView 下面，页面侧栏不画底色；页面顶部空白处按下 / 双击时调用 |
| `predictive-back` | `ui.setBack(canGoBack)` | Android 13+：页面能处理返回时才登记返回回调，不能时撤掉，让系统播放回桌面的预览。状态变化时调用 |

`info.tones`（v1.6，可选）：Android 12+ 的壁纸配色，5 个 `#rrggbb`——浅色容器（neutral1_50）、浅色选中（accent2_100）、深色容器（neutral1_800）、深色分组（neutral1_900）、深色选中（accent2_700）。

`ui.menu` / `ui.confirm` 失败时 UI 退回页面版本。
