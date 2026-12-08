# Linux 外壳接入约定

WebView 从 `superjlu-app://ui/index.html` 加载内嵌资源。WebKit 将 scheme 注册为 secure 和 CORS-enabled，支持 ES modules。响应附 CSP，脚本只从应用源加载。原生桥通过 `WebKitUserContentManager` 的 `script-message-with-reply-received::superjlu` 接收对象，`postMessage` 返回一个 JavaScript Promise。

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
- `host.on` 在 `window` 上监听 `superjlu:host-event`，取事件的 `detail`。目前发送 `resume`、`pause`、`network`、`colorScheme`、`deepLink`。`ui.ready` 前缓存事件，网络、主题、窗口活动状态只保留最新值，深链保持到达顺序。
- `ui.ready` 隐藏原生遮罩并输出 `SuperJLU ui.ready N.NNN ms`。遮罩从设计 C 头文件取色。原生深浅色优先读 Settings portal，也监听 GNOME 的 `org.gnome.desktop.interface`。`ui.setChrome` 负责页面偏好覆盖。
- `file.save`、`file.pick` 走 `GtkFileDialog`。取消分别返回 `"cancelled"`、`null`。`open.url` 将 HTTP(S) 链接交给系统默认浏览器。
- WebKit 主框、子框和新窗口的外部导航由原生拦截。HTTP(S) 通过同一个 `GtkUriLauncher` 打开，其他外部协议被忽略。正式界面的 CSP 继续约束嵌入内容。
- `clipboard.write` 的 `sensitive` 会添加可被剪贴板管理器识别的提示。`expireSeconds` 到期时只清理自己的内容，提示是否被采纳取决于桌面环境。
- 桌面上检测到通知服务时公开 `notifications` 和 `schedule-notifications`。`notify.schedule` 替换应用进程中的待发送通知。隐藏窗口后仍会发送，完整退出后待发送记录随进程结束。无通知服务时 `notify.permission` 返回 `denied`，`notify.show` 和 `notify.schedule` 返回 `unsupported`。
- `widget.publish` 校验版本 `2`。StatusNotifierItem 显示进行中或下一节的课程，并在课程开始、结束时更新。快照使用设计令牌和小组件文案。托盘与系统通知使用同一枚生成的 SuperJLU 图标，系统负责菜单和通知的字号、间距、圆角与浅深色。托盘依赖桌面的 StatusNotifier watcher。关闭窗口后应用驻留，可通过启动器重新打开，`Ctrl+Q` 完整退出。`ui.haptic`、`ui.setBadge`、`back.handled` 返回 `unsupported`。

## HTTP 与 Secret Service

libsoup 会话没有 CookieJar 或缓存，禁用自动重定向。响应按解压后的字节流读取，超过 `maxBytes` 时返回 `io`。省略时上限为 24 MiB。头名转小写，重复项分开返回并保留同名项的次序。原生白名单从核心 `HOST_ALLOWLIST` 生成。`image.decodeGray` 默认输出灰度，`rgb-lt-50` 按原始 RGB 三通道判定阈值。[libsoup 3.4.4 源码](https://github.com/GNOME/libsoup/blob/3.4.4/libsoup/soup-message-headers.c)

v1 的 Python keyring 默认 SecretService 后端在默认 collection 以 `service`、`username` 查询，创建时附加 `application=Python keyring library`。它没有设置 `xdg:schema`，后端 `scheme=default` 指属性命名。Linux 通过 libsecret 的 `SECRET_SCHEMA_DONT_MATCH_NAME` 兼容无 schema 的旧条目，创建时保留同样的三个属性。v1 密钥用 `jlu-toolkit/storage-key`，Atlas 用 `superjlu-atlas/storage-key`。两者的 Secret 值都是 32 字节随机密钥的 base64。密钥操作发生在原生工作线程，不进入 JavaScript。 [Python SecretService 后端](https://github.com/jaraco/keyring/blob/v25.7.0/keyring/backends/SecretService.py)

GnuTLS 已随 WebKitGTK 使用，提供随机数和 AES-256-GCM。存储为 `JLUT1`、12 字节 nonce、密文、16 字节 tag。AAD 为 `jlu-toolkit:` 加记录名。旧版导入从 `$XDG_CONFIG_HOME/jlu-toolkit` 读取，默认 `~/.config/jlu-toolkit`，`.enc` 的 AAD 取文件名去掉后缀。迁移入口只读，拒绝越界路径和符号链接。GTK 与独立 CLI 使用同一 Atlas 数据目录与钥匙条目。

## 构建与运行

```sh
meson setup build-linux apps/linux --prefix=/usr -Ddebug_bridge=true
meson compile -C build-linux
meson test -C build-linux --print-errorlogs
apps/linux/tests/run.sh build-linux/superjlu /tmp/superjlu-linux-results
```

构建需要 Node 24 或更新版本和 GdkPixbuf 的 SVG 构建加载器（Ubuntu 包 `librsvg2-common`）。Meson 资源目标在仓库根执行 `npm ci`、`npm run build -w @superjlu/core`，然后用同一套 UI 构建配置编译真实核心版本。Linux 适配器为托盘提供小组件快照，为调试版传递模拟器地址。资源内嵌 `packages/ui/dist/` 和正式的 `packages/core/dist/core.iife.js`。构建日志报告 UI 的 Brotli 体积。图标在构建时转换为 PNG，运行期使用已有的 GdkPixbuf。

`superjlu mcp` 使用换行分隔的 JSON-RPC，持续读取 stdin 以便转发取消通知。stdin 结束后等待已接收的结果，再退出。其他参数通过 `globalThis.SuperJLUCore.createSuperJLU` 进入真实 CLI。无界面宿主使用 JavaScriptCore 和 GLib 定时器，交互输入 EOF 返回 130。`--help`、`--version` 和 MCP `ping` 可以直接运行，登录和同步等持久化操作需要会话总线和已解锁的 Secret Service。

```sh
apps/linux/tests/run.sh build-linux/superjlu /tmp/superjlu-online online
SUPERJLU_SIMULATOR_BASE=http://127.0.0.1:18123 build-linux/superjlu
```

`SUPERJLU_SIMULATOR_BASE` 由调试宿主传给核心的 `simulatorBase`。调试宿主仅在显式设置时接受指定的 IPv4 回环端口。`--test-online` 在正式 UI 中通过核心 API 执行两步登录、全量同步和提醒登记，再检查课表和托盘。发布验收会解出资源并检查模拟器、测试页和 mock 钩子。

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

AppImage 使用宿主的 WebKitGTK 6.0、GTK4、GLib 和其他与构建 ABI 兼容的系统库。deb 面向 Ubuntu 24.04 同代系统。RPM 需要提供对应 ELF ABI 的发行版。Flatpak 使用 GNOME Platform 49。构建脚本把发布版资源交给 GNOME 49 SDK，在 SDK 中重新编译原生程序。

```sh
flatpak remote-add --user --if-not-exists flathub https://flathub.org/repo/flathub.flatpakrepo
sh scripts/build-linux/flatpak.sh build-linux-release linux-packages
flatpak install --user linux-packages/SuperJLU-*.flatpak
flatpak run --user io.github.sweetcornna.SuperJLU --version
```
