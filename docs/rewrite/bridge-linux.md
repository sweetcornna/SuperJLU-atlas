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
- `host.on` 在 `window` 上监听 `superjlu-host-event`，取事件的 `detail`。目前发送 `resume`、`pause`、`network`、`colorScheme`、`deepLink`。在调用 `ui.ready` 前注册事件监听；首个 deep link 会排队到页面就绪。
- `ui.ready` 隐藏原生暖色遮罩并输出 `SuperJLU ui.ready N.NNN ms`。原生深浅色优先读 Settings portal，GNOME 上也监听 `org.gnome.desktop.interface` 的 `color-scheme`。`ui.setChrome` 负责页面偏好覆盖。
- `file.save`、`file.pick` 走 `GtkFileDialog`。取消分别返回 `"cancelled"`、`null`。`open.url` 将 HTTP(S) 链接交给系统默认浏览器。
- `clipboard.write` 的 `sensitive` 会添加可被剪贴板管理器识别的提示。`expireSeconds` 到期时只清理自己的内容，提示是否被采纳取决于桌面环境。
- 桌面上检测到通知服务时公开 `notifications` 和 `schedule-notifications`。`notify.schedule` 替换应用进程中的待发送通知。隐藏窗口后仍会发送，完整退出后待发送记录随进程结束。无通知服务时 `notify.permission` 返回 `denied`，`notify.show` 和 `notify.schedule` 返回 `unsupported`。
- `widget.publish` 校验版本 `2`，投递下一条课表到 StatusNotifierItem 提示。没有桌面小组件能力。托盘显示名和临时图标位于 `apps/linux/data/ui/`。没有 StatusNotifier watcher 时应用关闭窗口后驻留，可通过启动器重新打开，`Ctrl+Q` 完整退出。`ui.haptic`、`ui.setBadge`、`back.handled` 返回 `unsupported`。

## HTTP 与 Secret Service

libsoup 会话没有 CookieJar 或缓存，禁用自动重定向。头名统一为小写，重复项分开返回，同名项的顺序保留。Ubuntu 24.04 的 libsoup 3.4 将常见头与其他头分组存储，迭代接口只能取得分组后的顺序，无法提供两组在网络上的交错顺序。白名单在 Meson 构建时生成，当前使用任务书的临时规则，存在核心 `HOST_ALLOWLIST` 数组时从它生成。调试构建另外放行 `127.0.0.1`。业务测试只访问本地模拟器。 [libsoup 3.4.4 源码](https://github.com/GNOME/libsoup/blob/3.4.4/libsoup/soup-message-headers.c)

v1 的 Python keyring 默认 SecretService 后端在默认 collection 以 `service`、`username` 查询，创建时附加 `application=Python keyring library`。它没有设置 `xdg:schema`，后端 `scheme=default` 指属性命名。Linux 通过 libsecret 的 `SECRET_SCHEMA_DONT_MATCH_NAME` 兼容无 schema 的旧条目，创建时保留同样的三个属性。v1 密钥用 `jlu-toolkit/storage-key`，Atlas 用 `superjlu-atlas/storage-key`。两者的 Secret 值都是 32 字节随机密钥的 base64。密钥操作发生在原生工作线程，不进入 JavaScript。 [Python SecretService 后端](https://github.com/jaraco/keyring/blob/v25.7.0/keyring/backends/SecretService.py)

GnuTLS 已随 WebKitGTK 使用，提供随机数和 AES-256-GCM。存储为 `JLUT1`、12 字节 nonce、密文、16 字节 tag。AAD 为 `jlu-toolkit:` 加记录名。旧版导入从 `$XDG_CONFIG_HOME/jlu-toolkit` 读取，默认 `~/.config/jlu-toolkit`，`.enc` 的 AAD 取文件名去掉后缀。迁移入口只读，拒绝越界路径和符号链接。GTK 与独立 CLI 使用同一 Atlas 数据目录与钥匙条目。

## 构建与运行

```sh
meson setup build-linux apps/linux --prefix=/usr -Ddebug_bridge=true
meson compile -C build-linux
meson test -C build-linux --print-errorlogs
apps/linux/tests/run.sh build-linux/superjlu /tmp/superjlu-linux-results
```

构建阶段嵌入 `packages/ui/dist/`、`packages/core/dist/core.iife.js`。两份产物缺失时使用对应占位资源。`superjlu mcp` 以换行分隔的 JSON-RPC 通过 stdin/stdout 转发。其他参数走 `core.cli.run`，不初始化 GTK。IIFE 导出 `globalThis.createSuperJLU` 或 `globalThis.SuperJLU.createSuperJLU`。运行环境向核心注入 `globalThis.host`，并将同一个对象传给构造函数。

```sh
meson setup build-linux-release apps/linux --prefix=/usr
meson compile -C build-linux-release
apps/linux/packaging/appimage-tools.sh /tmp/superjlu-appimage
APPIMAGETOOL=/tmp/superjlu-appimage/appimagetool APPIMAGE_RUNTIME=/tmp/superjlu-appimage/runtime \
  apps/linux/packaging/build.sh build-linux-release linux-packages
```

AppImage 依赖宿主的 WebKitGTK 6.0、GTK4、GLib 和其他与该构建 ABI 兼容的系统库。deb 面向 Ubuntu 24.04 同代系统。RPM 需要提供对应 ELF ABI 的 RPM 发行版。Flatpak 使用 GNOME Platform 49，需要单独安装或拉取该运行时。打包和运行不需要签名材料。

Flatpak 清单位于 `apps/linux/packaging/io.github.sweetcornna.SuperJLU.json`。可用 `flatpak-builder --user --install-deps-from=flathub --repo=flatpak-repo flatpak-build apps/linux/packaging/io.github.sweetcornna.SuperJLU.json` 构建，再用 `flatpak build-bundle flatpak-repo SuperJLU.flatpak io.github.sweetcornna.SuperJLU master` 导出。
