# Android 集成

包名为 `io.github.sweetcornna.superjlu`。最低 API 24，编译和目标 API 36。宿主使用 Java 和 Android 系统 API。release 启用 R8 与资源裁剪，APK 中没有原生库。

## PROTOCOL · WebView 与消息

Android WebView 的 UA 包含 `SuperJLU-Android`。入口页加载完时，宿主向 `https://appassets.superjlu.invalid` 转移一个 `MessagePort`，消息为 `superjlu:port`。前端在 `event.ports[0]` 接口收发 JSON 字符串。请求为 `{id, op, args}`，回复为 `{id, ok, result}` 或 `{id, ok, error}`，二进制用标准 Base64。

启动器、通知、小组件和 `superjlu://` 深链都进入同一个 Activity。系统通过 `onNewIntent` 把新深链交给现有页面。冷启动时，宿主保留最近的深链、前后台、网络和主题事件，在 `ui.ready` 时发送。返回键交给前端的 `back.handled`。Android 13 起声明 `predictive-back`：只在页面用 `ui.setBack(true)` 表示能返回时登记回调，Android 14 起把手势进度作为 `backProgress` 转给页面；页面不能返回时由系统处理，并播放回桌面的预览。`info.tones` 给出 Android 12+ 的壁纸配色，换壁纸后系统重建 Activity，页面随之取到新颜色。安全区按 dp 通过 `info` 和 `superjlu:safe-area` 传给页面，键盘占用空间由窗口处理，键盘弹出时下方安全区报 0。`info.textScale` 读取当前 `Configuration.fontScale`。WebView 的 `textZoom` 固定为 100。应用回到前台或系统字号改变时，页面重新读取 `info`。

前端渲染出启动失败页后发送 `{id, op: "ui.failed", args: [code, reason?]}`。宿主在当前帧提交后撤掉遮罩，日志只记录契约约定的失败阶段与短原因。点击「重新启动」会重载同一入口，关闭旧端口，重新显示启动遮罩并等待新页面的 `ui.ready` 或 `ui.failed`。若建页后五秒仍未收到可显示的帧，宿主直接撤掉遮罩。`reportFullyDrawn()` 仅随成功的 `ui.ready` 路径记录。WebView 渲染进程退出后，宿主关闭原端口及其活动请求，创建新页面并重新发送当前深链、前后台、网络和主题状态。

静态资源从 APK 在本地 HTTPS 来源提供。宿主拦截主框和子框的外部导航，HTTP(S) 外链交给通用浏览器。系统尚未设置默认浏览器时，若有多个候选项，宿主只列出通用浏览器。资源拦截也拒绝外部请求。主文档只加载自带脚本，子框策略为 `frame-src 'self'`，通知正文由前端放进 sandbox iframe 的 `srcdoc`。参见 [WebViewClient 文档](https://developer.android.com/reference/android/webkit/WebViewClient)。

## 宿主能力

- HTTP 使用系统 TLS 和单跳 HttpURLConnection。宿主禁用 Cookie 存储、缓存和自动重定向。按索引保留重复响应头及其相对顺序。缺省支持 gzip、deflate，解压流达到 `maxBytes` 后再收到一个字节即报 `io`，缺省 24 MiB。解码后的响应移除原压缩编码和长度头。整体超时或消息端口关闭时，宿主取消活动连接。白名单与网络安全 XML 从核心生成。
- `image.decodeGray` 缺省返回灰度。传 `{mask: 'rgb-lt-50'}` 时，三个通道均小于 50 的像素为 0，其余为 255。
- `store.*` 声明 `store-cas`。进程内锁与 `no_backup/storage.lock` 文件锁覆盖读取、比较、写入和密钥切换。公开记录的 JLUT2 文件用同一个 GCM 标签验证修订号、删除标记和密文，写入同步后以原子重命名提交。已有 JLUT1 公开记录初始修订号为 1。删除保留加密的修订记录，重建时接着计数。私有小组件与提醒记录继续读取和写入 JLUT1。非敏感偏好走 `prefs.*`。
- `store.clearAll()` 供用户确认重置后调用。共享启动失败页优先调用这个端口方法，收到 `unsupported` 时才走旧宿主的逐键删除。Android 从发起调用计时，30 秒内等待端口和回复。端口在超时后才到达时，过期重置请求已取消。
- **S1** 自动隔离仅适用于在档案绑定的凭据库中反复确认密钥缺失，或认证标签校验失败。服务不可用、搜索列表变化、锁屏和 IPC 故障等暂时性错误经过有限退避仍失败时返回 `crypto`，保留活动档案，用户可从启动失败页重新启动。Android 最多查询四次，三次退避为 20、40、80 毫秒。Android 7–11 的 Keystore 会把部分 IPC 错误折成 `null/false`，连续出现这对结果也返回 `crypto`。档案存在而本地包装文件确定缺失时报告 `key-missing`，包装密钥或公开记录的认证标签失败时报告 `corrupt`。文件格式错误返回 `crypto`，私有快照的认证失败由组件独立处理。
- **S2** 新包装密钥使用带独立代次后缀的别名。宿主从 Keystore 按新别名回读，解包验证后，才原子提交同时包含代次和密文的 JLUK2 绑定。已存在的 JLUK1 包装仍按旧固定别名读取。Android 始终保留所有旧包装别名。跨端迁移若需移除旧位置的条目，须先用新位置的密钥解开现有密文。
- **S3** 隔离、忘记账号或确认重置后，旧 CAS 读数全部失效。`no_backup/storage.generation` 保存档案代次起点，每代预留 2³² 个修订号。缺失记录使用当前起点，初代为 0。忘记账号保留的旧记录在新代次按起点读出，下一次写入从该起点递增。旧 JLUT2 的大修订号通过认证后计入独立高水位。清理日志保存为本次操作分配的代次，续跑沿用同一代次。
- **S4** 自动隔离持久化待处理标记。宿主在 `store.getVersioned`、`store.get` 或 `store.list` 回复之前，把同一代次的待处理 `storageReset` 排入当前端口。核心成功写入带回执的提示后，宿主才删除待送标记。回执写入失败后，同一端口可在下一次读档或前后台切换时再次收到提示。进程中途退出时，下次启动会保留提示。用户确认整档清理也会清除待送标记。发布包设置 `allowBackup=false`，云备份和设备迁移均排除应用数据。
- **S5** 隔离把 `files/store` 和 `files/host` 移到 `no_backup/quarantine-…`。档案保留 30 天，启动和午夜任务清理到期档案。忘记账号、退出时删除密码及确认重置都会清理已有隔离归档。忘记账号时，宿主在凭据修订提交前记下对应密文的前缀，看到该次提交后才推进代次并执行清理。
- **S7** 每个接收实例使用 `FileObserver` 监听文件移入、移出、删除、写入关闭，以及父目录中的档案迁移、重建和代次文件替换。移入、移出或删除本身构成变更，即使文件头相同。整档清理以代次变化触发 `storeChanged`。活动档案为空时仍发送事件，`names` 为空数组。宿主分别处理文件变更和重置标记，标记暂时不可读时仍送出已发现的 `storeChanged`。同一端口的逐记录写入由文件身份识别。页面恢复前台时重新扫描，`ui.ready` 前合并待发的变更。
- **S8** `widget.publish` 和 `notify.schedule` 可接收 `basis`，它是 `store.getVersioned('core_state')` 的宿主修订号。在存储写入使用的同一把跨进程锁中核对。修订不符时原样返回 `conflict`。修订相符时原子保存加密计划、档案代次和 `basis`。调用未提供 `basis` 时沿用 v1.3 语义。原生登记在持久化之后完成，全程持锁，同一计划在登记返回前始终有效。替换计划的进程随后获得锁并完成自己的登记。启动、回前台、闹钟回调和 `storeChanged` 根据当前持久计划对账。一般存档写入保留已登记的快照和计划，代次变化清除旧效果。
- **S9** `clearAll` 只依赖文件锁和代次信息，它直接移出活动档案，即使档案为空也推进代次。Keystore、包装密钥绑定和记录内容都无需读取。代次高水位使用独立的 12 字节原子文件，含修订号和 CRC32。活动代次文件损坏时移入隔离目录，从高水位后分配新代次。旧档案的可用上界仍可用于升级。已经无法验证的旧修订头不参与分配。
- **S10** 先落盘并同步清理意图，再移动目录或删除内容。重置意图保存目标代次、隔离位置、需清理的归档和需撤回的通知 ID。源目录是同一应用档案的 `files/store` 和 `files/host`。完成移出、代次提交、闹钟及通知撤回、小组件更新和待送标记清理后，活动重置日志转为待送提示或结束。确认重置把归档名单持久化到独立的删除日志，再结束活动重置。已有意图可在重启后按同一代次完成。Android 没有删除 v1 来源目录的迁移流程。
- **S11** 系统通知的 ID 在投递前落盘。清理按日志撤回课程提醒、即时通知及锁屏通知，也清理旧版本遗留的通知。活动清理日志或归档删除日志完成时，目录监视会触发 `storeChanged`，同代次完成也发送。
- **S12** 归档删除失败会记录到日志，保留删除意图。后续存储访问、启动和午夜维护会续做，正常读写继续。明确确认重置时，活动档案先完成重置，若归档仍删不掉，本次操作返回文件错误。忘记账号的密文一旦提交，核心收到已提交的修订号，归档删除随后续做。小组件缓存无法读取时显示更新提示。
- **S13** 系统通知、闹钟和小组件更新持存储锁读取当前代次与计划，并在同一锁内提交系统调用。列表小组件返回每一行前检查快照的代次与密文标识。即时通知检查当前 WebView 最近一次读档所观察到的代次。
- **S14** 设备测试通过正式 WebView 入口打开共享启动失败页，实际点击「重置本地数据」和「确认重置」，检查新页面进入首屏。覆盖截断的活动密文，以及旧版 Keystore 无法确认别名缺失两种情况。另用 API 35 设备用例阻断密钥查询，验证正式清理入口无需解密。
- 文件操作使用系统文档选择器。导出内容暂存在应用的私有缓存，Activity 重建后仍能写到选中的文档。若选择文件时页面重建，宿主会提示用户再次发起同一种导入，并可确认继续使用刚选中的文件。文件保存无系统处理器时打开系统分享。剪贴板有效期只清除本应用此次写入的内容，失焦时到期的条目在下次获焦时清除。
- Android 的能力表包含小组件、通知、定时提醒、文件读写、分享和触感。旧版目录读取、托盘及后台教务同步属于其他宿主的能力。

## 小组件与提醒

三种 RemoteViews 读取同一加密快照。浅深色、字号、间距和圆角使用 `packages/design/generated/android`。核心的快照文案与主题来自 `widget-strings.json` 和 `widget-theme.json`。今日组件显示当天完整课表，本周组件显示本周未结束课程，下一节组件用系统 Chronometer 显示倒计时。日期按 Asia/Shanghai 计算。系统如果推迟刷新，下一节组件可能暂时保留刚结束的课程。

**R8-P3-2** 点击今日和本周小组件的课程行会打开 `superjlu://tab/schedule`。列表的可变 `PendingIntent` 模板固定目标为 `MainActivity` 和课表链接，课程行携带空的填充 Intent。课程色按快照里的色板键取，没有键时与页面一样按课名哈希（FNV-1a，UTF-16）；Android 12+ 在桌面进程里解析颜色，切换深色不用刷新。选择器里的预览是带示例课程的 `widget_preview_*`。小组件根布局继续使用原有不可变 Intent。[Android 集合小组件文档](https://developer.android.com/develop/ui/views/appwidgets/collections)

**S6** 连续覆盖截止于 `coveredThrough` 次日零点或 `termBoundary` 当日零点，以先到者为准。`coveredThrough` 为 null 或缺省表示今天起的覆盖尚未确认。今日、下一节和本周剩余小组件都显示对应时段内的已知课程，包括假期空档后已同步的课程。组件没有可显示课程时，按覆盖范围决定显示「打开 SuperJLU 更新课表」还是无课文案。小组件继续按已知课程的起止时刻刷新。更新通知只发送给已固定相关小组件或启用锁屏下一节的用户，同一覆盖截止时间最多发送一次。

课程边界用 `RTC_WAKEUP` 和 `setAndAllowWhileIdle`。系统小组件更新周期为 30 分钟，另有午夜任务。回到应用、开机、改时间、切换时区和更新应用时重新登记。强行停止应用后，需重新打开应用恢复调度。

通知分为「上课提醒」「通知更新」「下一节课」三个系统渠道。上课提醒整体替换。宿主从提醒文案读取上海时间的开课时刻，支持提前提醒跨过午夜。到期记录先在队列中消费，再投递通知。Android 12 及以上可在「更多 → 小组件与后台设置 → 准时提醒」授权精确闹钟。未授权时用 `setAndAllowWhileIdle`，远期提醒先设一次提前唤醒。每次唤醒重算下一次登记时间，按当前系统窗口估计使最迟投递时间落在预定时刻后 10 分钟内。调度仍受系统合批和休眠配额影响。授权广播会重排待发提醒。Android 13 及以上启用提醒时申请通知权限。[Android 闹钟文档](https://developer.android.com/develop/background-work/services/alarms)

**S15** 核心用上海时间的下课时刻填写 `expiresAt`。精确和非精确闹钟投递前均核对该字段，到下课时刻即丢弃。仍在上课的迟到提醒显示「已开课 N 分钟」。旧计划缺省 `expiresAt` 时沿用原判断，包括非精确路径读取快照中的下课时间，以及找不到匹配课程时使用原有最长窗口。

**S16（AN9-2）** 新计划提交时，宿主在原有存储锁内读取加密待发队列。已到点且未过期的条目须在队列里仍有同一 ID，才按 S15 投递。投递前先从磁盘消费该条目，冷启动首帧前提交计划也能保留迟到提醒。未来提醒整批替换。上课提醒以 `NotificationSpec.id` 为通知标签，通知栏里仍在新计划且未过期的提醒继续保留。新计划遗漏或已过期的通知会撤下。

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

Gradle 执行根目录 `npm ci`、`npm run build -w @superjlu/core`，再用 `packages/ui/scripts/build.mjs` 的模块拆包配置构建真实 UI。Android 构建接入原生桥与设置页入口，从共享前端构建并生成 APK 资源。打包完成后把 esbuild 的 metafile 交给共享 `injectPreload`，在入口 HTML 写入核心启动块的 `modulepreload`。无界面宿主才需 IIFE，Android APK 只保存 UI 用到的 ESM。共享 UI 的 Brotli 预算由上游构建跟踪。

```sh
export JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools
export ANDROID_SERIAL=emulator-5554
apps/android/gradlew -p apps/android assembleDebug assembleDebugAndroidTest assembleRelease testDebugUnitTest lintDebug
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

CI 的 Android 构建步之后从仓库根目录运行清单与 APK 检查。发布工作流在 `Package and optionally sign the APK` 之后、上传前，对最终包运行同一检查。

```sh
python3 apps/android/tests/widget_manifest.py apps/android/app/src/main/AndroidManifest.xml
python3 apps/android/tests/release_apk.py apps/android/app/build/outputs/apk/release/app-release-unsigned.apk
# release.yml 使用打包步骤的 RELEASE_VERSION
python3 apps/android/tests/release_apk.py "dist/android/SuperJLU-${RELEASE_VERSION}.apk"
```

第 3 轮设备回归使用同一台模拟器。先启动本地 HTTP 夹具和学校模拟器，设置文中两个反向转发端口。

```sh
apps/android/gradlew -p apps/android assembleDebug assembleDebugAndroidTest testDebugUnitTest
adb -s emulator-5554 install -r apps/android/app/build/outputs/apk/debug/app-debug.apk
adb -s emulator-5554 install -r apps/android/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
adb -s emulator-5554 shell pm grant io.github.sweetcornna.superjlu android.permission.POST_NOTIFICATIONS
adb -s emulator-5554 shell pm set-app-links --package io.github.sweetcornna.superjlu.test 2 127.0.0.1
python3 apps/android/tests/task_reuse.py
for case in R3A-3 R3A-3-timeout R3A-4 R3A-5 R3A-6 R3A-7 R3A-9 R3A-10 R3A-11; do
    adb -s emulator-5554 shell am force-stop io.github.sweetcornna.superjlu
    adb -s emulator-5554 shell am instrument -w -e case "$case" \
        io.github.sweetcornna.superjlu.test/io.github.sweetcornna.superjlu.HostRegression
done
```

桥自测另外覆盖 R3A-8 的整体超时断开，以及 R3A-12 的主框、同源子框、不透明来源子框和外部框架探针。

## 第 3 轮验收

Android 15 的 `emulator-5554` 上，跨任务复用、9 个设备回归用例及桥自测 20 项全部通过。核心的 229 个用例、类型检查和构建通过。Android 5 个 JVM 用例通过，Lint 为 0 个错误、101 个警告。正式 APK 通过 v2/v3 校验，清单和 APK 内容检查通过。

| 指标 | 修改前 `d84d9b3` | 第 3 轮 |
| --- | ---: | ---: |
| 正式签名 APK | 256,917 B | 261,013 B |
| 未签名 release APK | 238,642 B | 243,826 B |
| Debug APK | 327,216 B | 390,156 B |
| `am start -W` 冷启动中位数 | 484 ms | 311 ms |
| 宿主 `ui.ready` 冷启动中位数 | 676 ms | 593 ms |
| 截屏趋稳中位数 | 1,217 ms | 1,073 ms |
| 应用及所属 WebView PSS | 155,189 KiB | 158,550 KiB |

冷启动两组各取五次系统报告为 `COLD` 的样本。两组离线运行，保留同一份已同步的模拟器课表，使用同等 R8 构建和模拟器本地测试签名。PSS 为最后一次启动后单次读取。

- 模拟器登录 747 ms、全量同步 667 ms，共 37 次 HTTP 请求，10 个模块均成功。页面有 37 条课位、79 条成绩和 12 场考试。
- 256 KiB 快照含 1,437 条课位。从加密文件读取、解密、解析的 11 次测量中位数为 25.5 ms，最大 47.6 ms。平均累计分配 5,340,811 B，发生在后台串行线程。
- HTTP 整体期限设置为 400 ms 时，夹具在修复前于 665 ms 观察到连接关闭，修复后为 399 ms。渲染进程退出测试中，新 WebView 替换后 2 ms 内已观察到旧端口的连接关闭。

## 上一轮集成验收

使用 `emulator-5554` 的 sjlu35，Android 15。组合验收使用 Android 分支 `e4a8294`、核心 `2049126` 和共享登录页 `7b50913`。验证在临时检出完成。Android 分支的交付差异只包含 Android 宿主、构建脚本及本文。

| 项目 | 实测结果 |
| --- | --- |
| Gradle、清单与 APK | Debug、R8 release、5 个 JVM 测试均通过。Lint 为 0 个错误、101 个警告。清单输出 `Widget manifest OK`。正式签名 APK 通过 v2/v3 与证书指纹验证，APK 检查通过。 |
| HTTP 和图片 | 修复前本地桥自测复现两个失败。修复后的桥自测为 `18/18`，覆盖明文和 gzip 解压限额、24 MiB 缺省上限、RGB 阈值边界、Cookie、重复头、单跳重定向、超时、运行时通知权限、文件选择及返回键。组合验收另验证了主框和沙箱子框外链，系统浏览器接管，本地页面保留。 |
| App 登录与同步 | 在真实登录页填写模拟器账号。图形码由核心自动识别，提交模拟器的微信码后自动开始同步。登录 1,869 ms，之后同步 309 ms，37 次 HTTP 往返，10 个模块均为 `ok`。课表渲染 37 条课位，核心中有 79 条成绩和 12 场考试。由 App 设置页选择提前 10 分钟提醒，宿主登记 25 条。登录读数包含测试程序取微信码及界面过渡。 |
| 包体 | 正式签名 APK 261,090 B，未签名 APK 245,687 B，Debug APK 334,813 B。正式包相对 v1 的 40,074,210 B 约为 1/153。release Web 资源原始 488,545 B。 |
| 冷启动 | 五次进程冷启动。 `am start -W TotalTime` 分别为 497、497、504、526、538 ms，中位 504 ms。宿主 `ui.ready` 为 618、580、630、646、780 ms，中位 630 ms。截屏稳定为 1,210、1,117、1,204、1,215、1,317 ms，中位 1,210 ms。启动由 `am force-stop` 清进程，保留已同步课表，剔除系统报告为 `WARM` 的样本。截屏对比裁去系统栏，以连续趋稳画面估计。 |
| 稳态内存 | 应用进程 PSS 53,003 KiB，所属 WebView 渲染进程 56,923 KiB。合计 109,926 KiB（107.3 MiB）。五次启动和内存使用同一份 R8 产物，另签本机测试证书以更新模拟器原有安装。 |
| 三种小组件 | 启动器绑定 4 个实例，覆盖三种样式和下一节的两种宽度。亮暗主题均截屏。改到上海时间 00:01 后，今日标题成为 12/09，本周范围从 12/09 开始。改设备时区后仍以上海时间显示。 |
| Doze 与通知 | 深度 Doze 状态为 `IDLE`。17:10 的非精确课程边界闹钟在 17:10:22.425 投递，4 个实例原生提交 5 ms。拒绝精确权限时登记为 `exact=false`。系统设置授权后重排为 `exact=true`，18:20 的课堂通知于 18:20:00.034 投递，系统仍为 `IDLE`。 |
| 重启与最近任务 | 真重启后收到 `BOOT_COMPLETED` 并刷卡。在最近任务中划掉 Atlas 后，切换时区触发新进程刷新小组件，Activity 未重新打开。 |
| App Standby | 设置 `app_standby_enabled=1` 后，`mAppIdleEnabled` 仍为 `false`。临时资源覆盖也未使系统服务启用 App Standby。设置为 `rare` 后回读仍为 5，本镜像无法验证该桶。 |

Android 补齐台账 REV1-10、REV2-9 的宿主部分。R3 已验证原生 Android 的恢复路径，国产 ROM 的自启动和后台限制还需对应真机确认。截图、签名 APK 和原始测量日志保存在任务指定的 scratchpad。

## INT4-ANDROID 验收

在 Android 15 的 `emulator-5554` 上使用本地 `packages/sim`。界面输入账号密码，自动识别图形码，再输入模拟器发出的微信码。每轮登录后十个模块均为 `ok`，学校模拟器收到了 38 个请求。WebView 控制台错误及外部请求均为 0。通过导航打开课表、成绩、考试、学业、教室、通知和更多。浅色及深色截图存于任务 scratchpad 的 `shots/`。

```sh
node packages/sim/src/cli.ts --no-https --http-port 18779 --rtt 30
node apps/android/tests/acceptance.mjs "$ANDROID_ACCEPTANCE_DIR"
adb -s emulator-5554 shell am instrument -w -e case v13-store-cas-multiprocess \
  io.github.sweetcornna.superjlu.test/io.github.sweetcornna.superjlu.HostRegression
```

| 项目 | 回归用例 | 观察 |
| --- | --- | --- |
| 修订号和进程间写入 | `v13-store-cas`、`v13-store-cas-multiprocess`、`revisionsAndTombstonesRoundTripAndRejectTampering` | 主进程和独立测试进程共有 80 次成功递增，最终值 80、修订号 81。最终一轮记录了 26 次冲突。 |
| 变更通知 | `v13-store-changed`、`v13-store-cas-multiprocess` | 启动时保留两个记录名，当前端口不接收自身变更。第二进程提交的独有记录通过事件到达页面。 |
| 存储恢复 | `v13-storage-reset`、`v13-storage-reset-corrupt` | 不可解包的 JLUK1 与损坏的公开密文进入隔离目录，空档案可以写入。真实页面收到 `corrupt`。 |
| 启动失败与重载（R3A-3） | `v13-ui-failed-reload`、`R3A-3-timeout` | 真实启动失败页在超时前显示，点击「重新启动」重新握手并进入首屏。 |
| 子框（R3A-12） | `v13-csp`、桥自测的 `R3A-12 only the entry main frame receives the host port` | 保留 `srcdoc`，主文档禁止 blob 子框。 |
| 小组件覆盖日期 | `coveredThroughIsInclusiveInShanghai` | 上海时间最后覆盖日的 23:59:59 有效，次日零时提示更新。 |

| 指标 | 五次中位数 | 口径 |
| --- | ---: | --- |
| 冷启动 | 570 ms | 离线 R8 构建，强停后从进程启动到宿主收到 `ui.ready`。 |
| 登录 | 2,061 ms | Debug 界面提交账号密码到关闭登录表单。含图形码自动识别、读取模拟微信码及填写。 |
| 全量同步 | 616 ms | Debug 登录后的自动同步，从首个模块开始到十个模块均为 `ok`。模拟直连 RTT 30 ms。 |
| 七页往返 | 2,144 ms | Debug 界面按顺序访问再折返。含考试、学业经「更多」进入，以及自动化往返和渲染等待。 |
| 小组件刷新 | 25.663 ms | Debug 下连续刷新四个已固定组件，包括读取加密快照、提交 RemoteViews 和重排闹钟。 |
| 稳态 PSS | 109,871 KiB | 离线 R8 前台课表，`dumpsys meminfo` 的主进程和对应 WebView 渲染进程的 PSS 之和。 |
| 正式签名 APK | 361,822 字节 | 五次对齐、签名所得的大小和 SHA-256 相同。 |

R8 设备测量沿用模拟器现有安装的调试签名。正式 APK 单独用正式证书签名并验证 v2、v3。正式 APK 的 SHA-256 为 `1fc4970d4bd5418a39deb8f8d180bbe5efdbd7f9f62b107885357f37edfac518`。证书 SHA-256 与上文一致。发布 APK 的二进制清单与数据提取规则均已检查。Android 15 三键模式下，系统浅色与应用手动深色并用时，系统导航条仍显示浅色。

## 第 5 轮回归

使用 Android 15 的 `emulator-5554` 和本地模拟器。设备用例 R5A-2 在拒绝精确闹钟权限时检查已登记的课堂提醒。旧版显示 1 小时窗口，修复后显示 10 分钟。测试后恢复原先的精确闹钟权限。R5A-5 的两阶段验证共用一个私有测试目录，中间强停进程。第一次页面收到事件但未写入核心存档，第二次启动恢复重置提示并确认标记删除。

```sh
pkg=io.github.sweetcornna.superjlu
runner="$pkg.test/$pkg.HostRegression"
fixture="$(uuidgen)"
adb -s emulator-5554 shell am instrument -w -e case R5A-5 -e resetFixture "$fixture" "$runner"
adb -s emulator-5554 shell am force-stop "$pkg"
adb -s emulator-5554 shell am instrument -w -e case R5A-5-restart -e resetFixture "$fixture" "$runner"
```

发布 APK 检查使用 Android SDK 的 `aapt2` 读取包内二进制清单和实际引用的数据提取 XML。检查要求 `allowBackup=false`、`debuggable` 为 false 或省略，以及云备份与设备迁移两种规则都排除整个文件、数据库和偏好目录。

续验收增加了 `S3` 和 `S7` 两个设备用例。前者覆盖隔离和手动重置后的旧读数、空记录读数、旧格式大修订号及中断隔离的恢复。后者用独立进程原子替换记录并退出，再验证目录移走、重建、原位更新和删除的事件。两项均在 Android 15 的 `emulator-5554` 上运行。

## 第 6 轮验收

Android 15 的 `emulator-5554` 运行 `HostRegression` 全部 35 个用例。R6A-1 通过注入模拟 Android 7–11 的 Keystore 查询故障。R6A-2 检查三个读档入口的端口消息顺序，以及同一页面在回执写入失败后的重收。R6A-3 覆盖同头密文替换及标记读取失败。R6A-4 在系统深度休眠中观察实际投递，也用注入时钟验证跨午夜和过期丢弃。R6A-5 两阶段共用一个测试目录，提交后阻断目录删除并强停，重启后继续清理。R6A-6 用认证无效且修订头写到上限的旧档案验证手动重置。

运行 `R6A-4-idle` 前需启用模拟器的深度休眠并拒绝本应用的精确闹钟权限。测试在实测投递后解除强制休眠，结束整轮时恢复模拟器原先的设置。`R6A-5` 与 `R6A-5-restart` 使用同一 `resetFixture`，两次运行之间强停应用。

Gradle 的 Debug、androidTest、R8 release、10 个 JVM 用例与 Lint 全部通过。Lint 为 0 个错误、102 个警告。清单和 release APK 内容检查通过。

| APK | 字节 |
| --- | ---: |
| Debug | 483,956 |
| 未签名 release | 371,134 |
| androidTest | 85,524 |

| 实测项目 | 耗时 |
| --- | ---: |
| 冷启动到宿主收到 `ui.ready`，五次中位数 | 933 ms |
| 模拟器登录，五次中位数 | 2,235 ms |
| 模拟器登录后的全量同步，五次中位数 | 518 ms |
| 七页往返，五次中位数 | 2,204 ms |
| 文件原子替换到页面观察到事件，单次 | 98 ms |
| 档案目录移走到页面观察到事件，单次 | 67 ms |
| 无精确权限时在深度休眠中送达的延迟，单次 | 11,247 ms |

五轮登录和同步均通过本机学校模拟器，每轮 35–39 次请求，十个模块全部成功。同步后有 37 条课位、79 条成绩和 12 场考试。WebView 控制台错误与外部请求均为 0。另用已登录的模拟器账号验证退出并删除密码会提交新的凭据修订，同时清理隔离目录。

## 整档清理验收

`clear-all-key-missing`、`clear-all-corrupt` 和 `clear-all-empty` 分别构造绑定密钥缺失、包装档案无法解析和活动档案为空的情况。三个用例都通过 WebView 发出 `store.clearAll`，用独立进程观察文件事件，检查旧 CAS、隔离档案、包装密钥别名、待送标记、通知、闹钟和快照。`R5A-3` 仍从真实启动失败页点击确认，覆盖 Android 构建中的前端桥接。

```sh
export ANDROID_SERIAL=emulator-5554
pkg=io.github.sweetcornna.superjlu
runner="$pkg.test/$pkg.HostRegression"
for scenario in clear-all-key-missing clear-all-corrupt clear-all-empty; do
    adb -s "$ANDROID_SERIAL" shell am force-stop "$pkg"
    adb -s "$ANDROID_SERIAL" shell am instrument -w -e case "$scenario" "$runner"
done
```

干净构建完成 `assembleDebug`、`assembleDebugAndroidTest`、`assembleRelease`、`testDebugUnitTest` 和 `lintDebug`。10 个 JVM 用例和 Android 15 `emulator-5554` 上的 38 个设备用例均通过。Lint 为 0 个错误、102 个警告。小组件清单与 release APK 内容检查通过。

| 指标 | 实测 |
| --- | ---: |
| Debug APK | 486,592 字节 |
| 未签名 release APK | 371,922 字节（增加 788 字节） |
| androidTest APK | 89,840 字节 |
| 密钥缺失，从 WebView 发出请求到收到回复 | 14.3 ms |
| 包装档案损坏，同口径 | 9.7 ms |
| 活动档案为空，同口径 | 9.7 ms |
| 4 个已固定小组件刷新，5 次中位数 | 17.9 ms |

## 第 7 轮回归

`R7A-1` 恢复远期闹钟最迟投递断言，并核对最后一次登记的系统窗口不超过 10 分钟。注入时间用例验证开课 35 分钟时送出迟到提醒，以及下课后停止提醒。`R7A-2` 注入隔离目录删除失败，验证日常读写、显式重置与同代次续做。`R7A-3` 对每个重置阶段使用实走流程，启动新进程校验旧 CAS、档案、闹钟、通知以及待送标记。`R7A-4` 验证端口迟到时返回 `timeout`，过期请求不会发往宿主。正式页面另覆盖 S14 两种不可解密状态。

```sh
node --test apps/android/tests/web_bridge.mjs
export ANDROID_SERIAL=emulator-5554
pkg=io.github.sweetcornna.superjlu
runner="$pkg.test/$pkg.HostRegression"
for step in intent store-moved host-moved generation history notifications notification-ids widgets pending-backup pending moving archive-entry:1 archive-entry:3 cleanup; do
    fixture="r7-reset-$(uuidgen)"
    adb shell am instrument -w -e case S10-crash -e resetFixture "$fixture" -e resetStep "$step" "$runner"
    adb shell am instrument -w -e case S10-replay -e resetFixture "$fixture" -e resetStep "$step" "$runner"
done
```

再跑 `S8`、`S9`、`S11`、`S14`、`S14-key-missing`、`text-scale` 和已有 `HostRegression` 用例。`R5A-2`、`R7A-1` 和 `R6A-4-idle` 使用拒绝精确闹钟权限的模拟器。`R6A-4-idle` 需要模拟器启用深度休眠。

Android 15 的 `emulator-5554` 通过 46 个设备用例。整档清理另在 14 个阶段真实终止进程，并逐个通过重启续做验证。11 个 JVM 用例、桥接超时、小组件清单和 release APK 检查全部通过。Lint 为 0 个错误、102 个警告。

| 指标 | 实测 |
| --- | ---: |
| 未签名 release APK | 342,914 字节 |
| Debug APK | 544,440 字节 |
| androidTest APK | 156,396 字节 |
| 发布包的 UI 与核心构建产物 | 635,340 字节 |
| 冷启动到宿主 `ui.ready`，五轮中位数 | 896 ms |
| 模拟登录与全量同步，五轮中位数 | 2,253 ms / 1,267 ms |
| 正式失败页确认重置到新页面就绪，截断密文 / 密钥不可用 | 259 ms / 250 ms |
| 四个固定小组件原生刷新，五次中位数 | 15.2 ms |
| 深度休眠，提前 15 秒登记的非精确闹钟投递延迟 | 11.22 s |

登录和同步使用本地学校模拟器，五轮均有 10 个模块成功，每轮 35 次请求。WebView 外部请求与控制台错误均为 0。S8 设备用例通过正式桥显式传入 `basis`。本分支基线的共享核心仍使用 v1.3 缺省参数，带修订号的正常发布随共享核心集成。

## 第 8 轮回归

`R8-P3-2` 用系统 `AppWidgetHost` 临时绑定今日和本周组件，发布样例课程，从成绩页逐个点击课程行，并核对课表页和收到的深链。`S15` 用没有小组件快照的提醒队列验证两个场景：仍在上课的迟到提醒发出，恰好下课的提醒被消费并丢弃。

```sh
export ANDROID_SERIAL=emulator-5554
pkg=io.github.sweetcornna.superjlu
runner="$pkg.test/$pkg.HostRegression"
adb shell pm grant "$pkg" android.permission.POST_NOTIFICATIONS
adb shell am instrument -w -e case R8-P3-2 "$runner"
adb shell am instrument -w -e case S15 "$runner"
```

Android 15 的 `emulator-5554` 验证了全部 50 个设备用例入口，共 77 次运行。包括 14 个阶段的预期进程中断及逐个重启续做，以及禁用精确闹钟后再跑一次 S15。两个组件也在桌面直接点过课程行，均打开课表页。11 个 JVM 用例通过，Lint 为 0 个错误、102 个警告。

点击到课表页就绪的单次设备用例耗时为今日 266 ms、本周 203 ms。桌面上 3 个固定小组件原生刷新 5 次，中位数 26.2 ms。未签名 release APK 为 349,885 字节，Debug APK 为 548,404 字节，androidTest APK 为 167,155 字节。

## 第 9 轮回归

`AN9-1` 从 WebView 请求系统通知权限，确认首次查询返回 `default`，点击系统授权框的拒绝按钮后返回 `denied`，再次请求并允许后返回 `granted`。锁屏下一节课开关由共享前端接入请求。

`AN9-2` 的 S16 设备用例在启动页仍显示时，通过真实 WebView 提交新计划。旧 APK 漏掉了仍在磁盘待发的迟到提醒。修复后，精确和非精确模式均发出该提醒，留下未来计划和仍有效的已显示通知，撤下从新计划移除的通知。用例也核对已过期、未登记、已消费的提醒不会补发。

小组件 JVM 用例覆盖连续覆盖日期到期后、假期中以及新学期开课当天的课程筛选与刷新时刻。`R5A-4` 同时检查实际 RemoteViews 的课程文案和空状态。

```sh
export ANDROID_SERIAL=emulator-5554
pkg=io.github.sweetcornna.superjlu
runner="$pkg.test/$pkg.HostRegression"
adb shell pm revoke "$pkg" android.permission.POST_NOTIFICATIONS
adb shell pm clear-permission-flags "$pkg" android.permission.POST_NOTIFICATIONS user-set user-fixed
adb shell am instrument -w -e case AN9-1 "$runner"
adb shell am instrument -w -e case S16 "$runner"
adb shell am instrument -w -e case R5A-4 "$runner"
```

`assembleDebug assembleDebugAndroidTest assembleRelease testDebugUnitTest lintDebug` 构建成功，11 个 JVM 用例通过，Lint 为 0 个错误、102 个警告。Android 15 的 `emulator-5554` 最终回归覆盖全部 52 个设备用例入口，共 80 次运行，包含 14 次预期进程中断及逐个重启续做。首轮 `R3A-7` 的套接字关闭时间为 2,953 ms，超过用例的 2,900 ms。最终包复验为 2,232 ms。WebView 桥接、组件清单和未签名发布包检查通过。

| 指标 | 实测 |
| --- | ---: |
| 未签名 release APK | 352,103 字节 |
| Debug APK | 469,023 字节 |
| androidTest APK | 175,402 字节 |
| 冷启动到宿主 `ui.ready`，五轮中位数 | 1,314 ms |
| 三个固定小组件刷新，五轮中位数 | 26.8 ms |
| S16 从 WebView 提交到用例读到系统通知，精确 / 非精确各一次 | 60 ms / 57 ms |

本分支的共享核心仍只发布未来提醒。冷启动端到端生效需合入核心的 S16 计划生成。设备用例从真实 WebView 向 Android 宿主提交含迟到条目的计划。
