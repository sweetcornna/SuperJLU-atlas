# JS ⇄ 原生桥协议（packages/ui/src/bridge）

契约本身是 `packages/core/src/host.ts` 的 `HostBridge`。本文件只规定 **WebView 内的传输方式**，
供 apps/apple、apps/android、apps/windows、apps/linux 的原生实现对齐。JS 侧实现：`rpc.ts` + 各平台适配器。

## 1. 消息

```
JS → 原生   { id: number, op: string, args: unknown[] }
原生 → JS   { id, ok: true, result? } | { id, ok: false, error: { code: HostError['code'], message } }
原生 → JS   { event: HostEvent }            // 仅 Android 端口 / WebView2 通道；见 §3
```

- `op` = HostBridge 上的方法路径：`info`、`http.request`、`store.get|set|delete|list`、`prefs.get|set`、`legacy.list|read`、
  `image.decodeGray`、`open.url`、`file.save|pick`、`clipboard.write|read|clear`、`notify.permission|schedule|show`、
  `widget.publish`、`ui.setChrome|haptic|setBadge|ready`、`back.handled`。
- `args` 是位置参数，末尾的 `undefined` 会被去掉（`prefs.get('theme')` → `args: ['theme']`）。
- 平台不支持的 op 回 `{ ok:false, error:{ code:'unsupported' } }`，并且不要在 `AppInfo.capabilities` 里声明对应能力。
- 未知 `error.code` 在 JS 侧归为 `internal`；无法解析的消息直接丢弃（`decodeInbound` 对任意输入不抛异常，有模糊测试）。
- 超时（JS 侧）：`http.request` = `timeoutMs + 5 s`；`file.save`、`file.pick`、`notify.permission`、`legacy.read` 不设；其余 30 s。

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

- **在 `ui.ready` 之前产生的事件请缓冲**，ready 后按序派发（同类 `network`/`colorScheme`/`pause`/`resume` 只保留最后一个）；冷启动的 `deepLink` 必须保留。
- `back`（Android 返回键）：JS 处理后调用 `back.handled(true|false)`。`false` 表示 UI 已在根页面，原生自行退到后台/退出。
  JS 的处理顺序：关闭最上层浮层（sheet/对话框/菜单）→ 当前 tab 的栈出栈 → 非课表 tab 回到课表 → 未处理。
- `command`：`sync`、`open-tab:<id>`（id 见 §4）、`settings`、`quit-confirm`。
- `deepLink`：`superjlu://tab/<id>`、`superjlu://schedule/week/<n>`、`superjlu://schedule/today`，其余忽略。

## 4. Tab / 路由 id（稳定，原生菜单与快捷键可用）

`schedule` 课表 · `grades` 成绩 · `exams` 考试 · `academic` 学业 · `rooms` 教室 · `notices` 通知 · `more` 更多

## 5. 页面加载

- dist 内全部为相对路径；请用自定义 scheme / 虚拟主机以**安全上下文**提供（Apple：`superjlu-app://bundle/`）。
  `.js` 必须以 `text/javascript` MIME 返回（ES 模块）。
- CSP 由 `index.html` 的 meta 声明；原生若再加响应头 CSP，不得比它宽。
- 原生在 `ui.ready` 前显示与 `tokens.json` `color.<scheme>.bg` 同色的背景占位；UI 首帧后调用 `ui.ready`，之后用 `ui.setChrome` 同步主题色。
