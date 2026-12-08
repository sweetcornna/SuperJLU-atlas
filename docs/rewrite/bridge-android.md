# Android 集成

包名为 `io.github.sweetcornna.superjlu`。最低 API 24，编译和目标 API 36。宿主使用 Java 和 Android 系统 API。release 启用 R8 与资源裁剪，APK 中没有原生库。

## WebView 与消息

Android WebView 的 UA 包含 `SuperJLU-Android`。入口页加载完时，宿主向 `https://appassets.superjlu.invalid` 转移一个 `MessagePort`，消息为 `superjlu:port`。前端在 `event.ports[0]` 接口收发 JSON 字符串。请求为 `{id, op, args}`，回复为 `{id, ok, result}` 或 `{id, ok, error}`，二进制用标准 Base64。

冷启动时，宿主保留深链接以及最近的前后台、网络和主题事件，在 `ui.ready` 一起发送。返回键交给前端的 `back.handled`。首帧提交后撤启动遮罩，并调用 `reportFullyDrawn()`。安全区按 dp 通过 `info` 和 `superjlu:safe-area` 传给页面，键盘占用空间由窗口处理。

静态资源从 APK 在本地 HTTPS 来源提供。宿主拦截主框和子框的外部导航，HTTP(S) 由系统浏览器处理。资源拦截也拒绝外部请求。主文档只加载自带脚本，通知正文由前端放进 sandbox iframe。参见 [WebViewClient 文档](https://developer.android.com/reference/android/webkit/WebViewClient)。

## 宿主能力

- HTTP 使用系统 TLS 和单跳 HttpURLConnection。宿主禁用 Cookie 存储、缓存和自动重定向。按索引保留重复响应头及其相对顺序。缺省支持 gzip、deflate，解压流达到 `maxBytes` 后再收到一个字节即报 `io`，缺省 24 MiB。解码后的响应移除原压缩编码和长度头。白名单与网络安全 XML 从核心生成。
- `image.decodeGray` 缺省返回灰度。传 `{mask: 'rgb-lt-50'}` 时，三个通道均小于 50 的像素为 0，其余为 255。
- `store.*` 以 JLUT1 加密落盘。AndroidKeyStore 的 AES-256 密钥以 JLUK1 包裹随机主密钥。数据分别存于 `files/store` 和 `files/host`。非敏感偏好走 `prefs.*`。
- 文件操作使用系统文档选择器。文件保存无系统处理器时打开系统分享。剪贴板有效期只清除本应用此次写入的内容，失焦时到期的条目在下次获焦时清除。
- Android 的能力表包含小组件、通知、定时提醒、文件读写、分享和触感。旧版目录读取、托盘及后台教务同步属于其他宿主的能力。

## 小组件与提醒

三种 RemoteViews 读取同一加密快照。浅深色、字号、间距和圆角使用 `packages/design/generated/android`。核心的快照文案与主题来自 `widget-strings.json` 和 `widget-theme.json`。今日组件显示当天完整课表，本周组件显示本周未结束课程，下一节组件用系统 Chronometer 显示倒计时。日期按 Asia/Shanghai 计算。系统如果推迟刷新，下一节组件可能暂时保留刚结束的课程。

课程边界用 `RTC_WAKEUP` 和 `setAndAllowWhileIdle`。系统小组件更新周期为 30 分钟，另有午夜任务。回到应用、开机、改时间、切换时区和更新应用时重新登记。强行停止应用后，需重新打开应用恢复调度。

通知分为「上课提醒」「通知更新」「下一节课」三个系统渠道。上课提醒整体替换，通知更新根据 ID 替换同一条通知。Android 13 及以上在启用提醒时申请通知权限。Android 12 及以上可在「更多 → 小组件与后台设置 → 准时提醒」授权精确闹钟。未授权时用允许在空闲时投递的非精确闹钟，时刻可能被系统推迟。授权广播会重排待发提醒。参见 [Android 闹钟文档](https://developer.android.com/develop/background-work/services/alarms)。

部分厂商 ROM 若拦截后台唤醒，需用户在系统界面操作。「更多 → 小组件与后台设置」按厂商品牌显示说明，并尝试打开对应后台管理页。厂商页面随系统版本变化，入口失效时打开应用信息页。

| 系统 | 用户设置 |
| --- | --- |
| 小米、红米、POCO 的 MIUI / HyperOS | 允许自启动，省电策略选「无限制」。必要时在最近任务加锁。 |
| 华为 EMUI、荣耀 MagicOS | 应用启动管理改为手动，允许自启动、关联启动和后台活动。 |
| OPPO、真我、一加的 ColorOS 系列 | 允许自启动和后台运行。必要时在最近任务加锁。 |
| vivo、iQOO 的 OriginOS | 在 i 管家允许自启动，在电池设置允许后台高耗电。 |
| 三星 One UI、魅族 Flyme | 三星将应用加到「从不休眠的应用」。魅族允许自启动和后台运行。 |

实际 ROM 权限说明沿用 v1 的后台管理经验。本次测试设备为 AOSP 模拟器，厂商设置页名称与组件可见性仍需真机确认。

## 构建和验证

Gradle 执行根目录 `npm ci`、`npm run build -w @superjlu/core`，再用 `packages/ui/scripts/build.mjs` 的模块拆包配置构建真实 UI。Android 构建接入原生桥与设置页入口，从共享前端构建并生成 APK 资源。无界面宿主才需 IIFE，Android APK 只保存 UI 用到的 ESM。共享 UI 的 Brotli 预算由上游构建跟踪。

```sh
export JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools
export ANDROID_SERIAL=emulator-5554
apps/android/gradlew -p apps/android assembleDebug assembleRelease testDebugUnitTest lintDebug
python3 apps/android/tests/widget_manifest.py apps/android/app/src/main/AndroidManifest.xml
python3 apps/android/tests/release_apk.py apps/android/app/build/outputs/apk/release/app-release-unsigned.apk
```

APK 的签名可用环境注入。正式验收从本机 `keystore.env` 读取参数，使用 `apksigner verify --verbose --print-certs` 校验 v2/v3 签名及 SHA-256。证书指纹为 `40:3C:18:DD:36:10:C7:07:1F:28:B4:A7:69:CE:59:DC:19:67:4E:5B:C8:18:B6:6E:22:F5:3B:9D:30:DB:A4:D9`。

调试时，在宿主机用 `node packages/sim/src/cli.ts --no-https --http-port 18767 --rtt 30 --vpn-rtt 80` 启动学校模拟器，再执行下面的命令。

```sh
adb -s emulator-5554 reverse tcp:18767 tcp:18767
adb -s emulator-5554 install -r apps/android/app/build/outputs/apk/debug/app-debug.apk
adb -s emulator-5554 shell am force-stop io.github.sweetcornna.superjlu
adb -s emulator-5554 shell am start -W -n io.github.sweetcornna.superjlu/.MainActivity --ei superjlu.simulatorPort 18767
pid=$(adb -s emulator-5554 shell pidof io.github.sweetcornna.superjlu | tr -d '\r')
adb -s emulator-5554 forward tcp:18768 "localabstract:webview_devtools_remote_$pid"
node apps/android/tests/simulator.mjs
```

启动参数仅随 debug 编译。显式开启时，核心用 `simulatorBase` 改写请求，原生 HTTP 仅允许指定的 `127.0.0.1` 端口。发布包检查覆盖 Web 资源、DEX 和 Android 网络配置。运行桥接自测时，用 `python3 -u apps/android/tests/http_fixture.py` 起本地服务，反向转发 18766，启动时再传 `--ez superjlu.testpage true --ei superjlu.simulatorPort 18766 -a android.intent.action.VIEW -d superjlu://tab/schedule`。按测试页提示操作后，查看 `adb -s emulator-5554 logcat -d -s chromium`。

Android 的 CI 和发布任务都继续运行 Gradle。两个 Android 任务在 checkout 后加以下步骤。发布 Android 任务可删除专门为其搬运共享 Web 产物的 `./scripts/release/web` 与 `download-artifact` 两个步骤。

```yaml
      - uses: actions/setup-node@v6
        with:
          node-version: '26'
          cache: npm
```

CI 的 Android 构建步之后可以直接运行 `python3 apps/android/tests/release_apk.py apps/android/app/build/outputs/apk/release/app-release-unsigned.apk`。
