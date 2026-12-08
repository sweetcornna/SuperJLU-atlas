# Android HostBridge

应用包名为 `io.github.sweetcornna.superjlu`，最低 API 24，编译及目标 API 36。原生代码使用 Java 和 Android 系统 API。release 启用 R8 优化及资源裁剪。APK 不包含原生库。

## WebView 与消息

宿主在入口页面加载完后，通过 `WebView.postWebMessage` 向顶层页面转移一个 `MessagePort`。页面应在入口脚本执行时注册 `window` 的 `message` 监听器。转移消息的 `data` 为 `superjlu:android`，`source` 为 `null`，端口在 `event.ports[0]`。端口事件的 `data` 是 JSON 字符串。为 `port.onmessage` 赋值会开始接收消息。

```js
addEventListener('message', event => {
  if (event.data !== 'superjlu:android' || event.source !== null || event.ports.length !== 1) return;
  const port = event.ports[0];
  port.onmessage = ({data}) => console.log(JSON.parse(data));
  port.postMessage(JSON.stringify({id: 1, op: 'info', args: []}));
});
```

请求的 `args` 是参数数组，按冻结契约的调用顺序排列。无参用 `[]`。用 `store.set` 举例，参数是 `["session", value]`。二进制是标准 Base64 字符串。调用方为并发请求分配不同的字符串或数字 ID，按响应 ID 匹配。成功响应为 `{id, ok: true, result}`，其中无返回值为 `null`。失败响应为 `{id, ok: false, error: {code, message}}`。

`on(listener)` 由前端维护订阅。端口收到的 `{event: {type, ...}}` 属于事件流。首批消息可能包含 `resume` 和 `network`。启动用的 `deepLink` 在 `ui.ready` 后发出。后续会发送 `pause`、`resume`、`network`、`colorScheme`、`deepLink` 和 `back`。返回键在 `ui.ready` 前按系统行为处理，进入界面后要求前端调用 `back.handled` 并传 `[true]` 表示消费或 `[false]` 表示执行系统返回。宿主也接受 `host.back.handled`。

`https://appassets.superjlu.invalid/` 是安全上下文。所有响应由 `shouldInterceptRequest` 从 APK 资源提供，外部导航由宿主拦截。主文档 CSP 禁止远程脚本和动态执行，允许自带脚本及沙箱通知正文所需的 blob 和 data。通知正文 iframe 仍由前端加 sandbox。`open.url` 通过系统处理 HTTP 或 HTTPS 链接，包括传入 `preferInApp` 的调用。

窗口原生处理系统栏和键盘内边距。`AppInfo.safeArea` 报告以 dp 计的系统安全区。页面内容已经在安全区内。调用 `ui.setChrome` 时，`statusBar` 设为 `light` 代表浅色图标，设为 `dark` 代表深色图标，省略时随配色。界面排版完成后调用 `ui.ready`，宿主记录 `SuperJLUStartup` 的 `process_ms`，并在 WebView 提交可见帧后撤去原生遮罩。

## 平台能力

- `store.*` 以 JLUT1 加密落盘。AndroidKeyStore 内的 AES-256 密钥用 JLUK1 包裹随机 32 字节主密钥。数据文件位于 `files/store`，密钥包和宿主私有数据位于 `files/host`。`prefs.*` 保存非敏感偏好。
- `http.request` 使用 Android 系统 TLS 和单跳 HttpURLConnection。平台 Cookie 存储、HTTP 响应缓存和重定向关闭。显式传入的 Cookie 照常发送。使用按索引读出的响应头保留重复项和顺序。省略 `Accept-Encoding` 时请求 `identity`，避免系统自动解压。构建时从核心的 `HOST_ALLOWLIST` 生成 Java 规则和 Android 网络安全配置。仓库尚无核心文件时使用任务书中的初始清单。`127.0.0.1` 仅在 debug 放行。
- `file.save` 打开系统保存对话框，返回 `saved` 或 `cancelled`。设备无相应文档应用时，改用系统分享。此时 `shared` 表示已打开分享面板。`file.pick` 使用系统文档选择器，取消返回 `null`。
- `clipboard.write` 在 API 33 及以上标记敏感内容。指定有效期时，只会清理由本应用这次写入的条目。Android 对后台剪贴板访问有限制，应用失焦时到期的条目在下次获得焦点时清理。
- `notify.schedule` 替换待发通知，按上海时间解析无偏移的 ISO 时间。Android 13 及以上通过 `notify.permission(true)` 申请授权。`notify.show` 使用通知的 `id` 替换同 ID 通知。
- `widget.publish` 校验 v2 并保存快照。列表按 Asia/Shanghai 日期过滤。今日保留当日已结束的课程，本周剩余保留本周尚未结束的课程。下一节可显示当前进行中的课程，标题下显示绝对时间和系统倒计时。若系统推迟刷新，旧条目的时间仍明确，倒计时可能越过零，直到下一次刷新。前端可选地调用 `prefs.set("lockscreennextclass", true)` 开启常驻通知，并通过 `notify.permission(true)` 请求权限。该偏好默认关闭。
- `legacy.list`、`legacy.read` 和 `ui.setBadge` 返回 `unsupported`。桌面旧版文件接口、托盘、生物识别和后台教务同步没有 Android 能力声明。通知和小组件时间刷新可在系统允许的条件下独立运行。应用被强行停止后，由用户下次打开应用恢复调度。

小组件布局、图形、颜色和显示文案在 `res` 的 `widget_*` 资源和 `ui/WidgetRenderer.java`。宿主用 `widget_root` 绑定点击，用 `widget_rows` 和 `widget_empty` 绑定课表列表。通知图标与渠道文案使用 `notif_*`，启动遮罩使用 `splash_*`。

## 构建与自测

`packages/ui/dist/index.html` 存在时打包整个 UI 产物目录。否则使用 `apps/android/placeholder/`。独立核心位于资源根目录的 `core.iife.js`。正式签名可从同名 Gradle 属性或环境变量注入 `SUPERJLU_KEYSTORE`、`SUPERJLU_KEYSTORE_PASSWORD`、`SUPERJLU_KEY_ALIAS`、`SUPERJLU_KEY_PASSWORD`。未提供 keystore 时生成未签名 release。

```sh
export JAVA_HOME=/opt/homebrew/opt/openjdk@17
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools
apps/android/gradlew -p apps/android :app:assembleDebug :app:testDebugUnitTest :app:assembleRelease
python3 apps/android/tests/widget_manifest.py apps/android/app/src/main/AndroidManifest.xml
python3 apps/android/tests/vectors/generate.py apps/android/app/build/interop
```

最后一条命令需 Python `cryptography`，用于实时解密 JVM 测试写出的文件。省略参数可重新生成 Python 向量。

另开一个终端运行 `python3 -u apps/android/tests/http_fixture.py`，再连接指定模拟器。

```sh
adb -s emulator-5554 reverse tcp:18766 tcp:18766
adb -s emulator-5554 install -r apps/android/app/build/outputs/apk/debug/app-debug.apk
adb -s emulator-5554 shell am force-stop io.github.sweetcornna.superjlu
adb -s emulator-5554 shell am start -n io.github.sweetcornna.superjlu/.MainActivity --ez superjlu.testpage true -a android.intent.action.VIEW -d superjlu://tab/schedule
adb -s emulator-5554 logcat -d -s chromium SuperJLUStartup SuperJLUWidget
```

在自测页按提示允许通知、保存文件、选回该文件并从外链返回，再按返回键。自测脚本会在页面和日志中给出结果。测试页及本机 HTTP 放行规则仅随 debug 打包。

## 模拟器验收记录

使用 `emulator-5554` 的 sjlu35（Android 15，API 35）。网络自测只连接 adb 反向端口上的本机假服务。最终构建与复测使用 JDK 17、AGP 9.5.3、Gradle 9.9.3 和 Android SDK 36。小组件的 Doze、改时间与重启记录来自工具链升级前的构建。正式 UI 和核心构建尚未接入，本节使用占位页和占位核心。

| 项目 | 实测结果 |
| --- | --- |
| 构建与 JVM | `:app:assembleDebug :app:testDebugUnitTest :app:assembleRelease :app:lintDebug` 输出 `BUILD SUCCESSFUL`。5 个 JVM 测试通过，lint 0 个错误。 |
| 旧版回归 | 旧版清单未通过私有接收器断言。旧版 `WidgetSchedule` 接受 `v: 3`，新版拒绝该快照。新版清单输出 `Widget manifest OK`。 |
| JLUT1 / JLUK1 | Java 解密 Python 向量，Java 输出匹配向量。Python 解密 Java 的输出，打印 `Python decrypted Java JLUT1 and JLUK1`。 |
| Android 桥 | debug 日志 `SJLU_TEST DONE 16/16`。覆盖重复头顺序、Cookie、单跳重定向、并发超时、通知请求、文件保存和读回、启动深链接、外链及返回键。 |
| APK | 未签名 release 为 44,715 字节，无原生库。向 Gradle 注入本机调试签名后的 release 为 48,811 字节，`apksigner verify` 通过。 |
| 冷启动 | 在本地签名 release 上重复 5 次 `adb -s emulator-5554 shell am force-stop io.github.sweetcornna.superjlu` 和 `adb -s emulator-5554 shell am start -W -n io.github.sweetcornna.superjlu/.MainActivity`。`TotalTime` 为 483、461、671、349、407 ms，中位数 461 ms。对应宿主 `ui.ready` 为 591、442、885、529、371 ms，中位数 529 ms。 |
| 内存 | 最后一次启动后用 `dumpsys meminfo` 分别读取，应用进程 PSS 为 47,931 KiB，WebView 渲染进程 PSS 为 36,681 KiB，合计 84,612 KiB。 |
| 小组件 | 启动器分别绑定下一节、今日和本周剩余，并把下一节从 2×1 拉到 4×1。三张卡一次提交耗时在改时间和重启测试中为 3–67 ms，首次绑定本周卡片时为 164 ms。日志是原生提交耗时，列表的异步绑定由启动器完成。 |
| 深度 Doze | 启用深度 Doze 并关闭屏幕，`dumpsys deviceidle force-idle` 后读取 `IDLE`。目标闹钟定在 23:25:25.937，23:27:06.442 投递并刷新，用时 5 ms，登记了下一节点。设备保持 `IDLE`。 |
| App Standby | 尝试 `am set-standby-bucket io.github.sweetcornna.superjlu rare`。回读仍为 5，`dumpsys usagestats` 记录 `mAppIdleEnabled=false`，系统资源 `config_enableAutoPowerModes` 为 false。此镜像未进入 rare。 |
| 改时间、时区及开机 | 用 `cmd alarm set-timezone Asia/Shanghai` 和 `cmd alarm set-time 1796745660000` 将设备推到上海时间 12 月 9 日 00:01。三张卡都刷新成无课程，今日标题改为 12/09，本周范围改为 12/09–12/13。日志收到 `TIME_SET`、`TIMEZONE_CHANGED`，也记录了 `cmd jobscheduler run -f io.github.sweetcornna.superjlu 21322` 触发的午夜任务。恢复时区和自动校时后重启，收到 `BOOT_COMPLETED` 并重新登记午夜任务。 |
