# SuperJLU 2 架构计划草案 v1（待反思）

## 基线（已测）
- 体积：Android APK 40.1 MB（Chaquopy Python 3.13 + cryptography + pillow，双 ABI）；Windows exe 23.9 MB（PyInstaller onefile）。macOS/Linux/iOS 无安装包。
- Android 冷启动到内容稳定 2.7–3.0 s（模拟器 arm64，M5 Pro），PSS 121 MB / RSS 290 MB；首帧 383 ms 只是骨架。
- 源码桌面（macOS，空数据）：import 13 ms，起服务 5 ms，首页 246 KB HTML 9–14 ms，/api/data 18–34 ms，RSS 44.5 MB。
- 测试：pytest 677 过 / 1 败（test_ui_oa::test_notice_detail OA 附件为空）；JS 11 个过；小程序 60 过；Android 单测+构建通过（9 min）。
- 已知 bug：core.md B1–B58、ui.md B1..、platforms §7.2/7.3、README 列的 5 项；4 套绩点口径不一致。

## 核心决定
1. 核心改写为 **TypeScript 零依赖 sans-IO 库**（core/），在 WebView 里与 UI 同一 JS realm 运行（页面切换/查询零 IPC）；小程序复用同一份（CommonJS 构建）；无界面场景（CLI/MCP/后台同步）用系统 JS 引擎：Apple JavaScriptCore、Linux JavaScriptCoreGTK、Windows 隐藏 WebView2 窗口；Android 后台同步二期（隐藏 WebView）。iOS 不嵌 Python 的问题因此消失。
2. **宿主桥（HostBridge）只做原生最擅长的**：raw HTTP（不自动重定向、不管 Cookie，Cookie jar 在 TS 核心里实现，便于测试和各端一致）、加密存储（原生 AES-256-GCM，JLUT1 格式 + AAD "jlu-toolkit:<name>"，主密钥在系统钥匙串 jlu-toolkit/storage-key —— 桌面老用户零损失接管）、打开外链、分享/存文件、通知调度、Widget 快照发布、剪贴板、平台信息。密钥永不进 JS。
3. **UI：一份 Web 前端**（Preact + signals + esbuild，纯 CSS 变量设计 token），按平台切换导航与交互（iOS 底部 tab+侧滑返回、Android 返回键/Material 手感、桌面侧边栏+快捷键+菜单栏）。设计 token 用 JSON 生成 CSS / WXSS / Swift / Android XML，五端+小程序同源。
4. **极薄原生外壳**（体积 100× 的唯一路径）：
   - Apple：Swift + WKWebView + URLSession + Keychain + WidgetKit（时间线由快照预算，零后台）+ UNUserNotification；macOS 菜单栏常驻、Developer ID + 公证；CLI/MCP 用 JavaScriptCore。XcodeGen 生成工程。
   - Android：纯 Java、无 AndroidX、无 Kotlin 标准库，WebView + HttpURLConnection + AndroidKeyStore + AppWidget(RemoteViews) + JobScheduler；目标 APK < 500 KB。
   - Windows：C++ Win32 + WebView2（静态 loader）+ WinHTTP + 凭据管理器（兼容 Python keyring 条目）+ Shell_NotifyIcon 托盘 + 通知；目标 < 1 MB。
   - Linux：C + GTK + WebKitGTK + libsoup + libsecret（兼容 keyring SecretService schema）+ StatusNotifier；deb/rpm/Flatpak 很小，AppImage 若打包 WebKit 会大，照实报告。
5. Python jlu_toolkit 冻结为 legacy，不再发布到应用里；保留做**差分测试的参照实现**（同一 fixtures 下新旧输出对比）。
6. 性能比较口径：同机同模拟器；网络相关（登录、同步）用录制样例的回放服务器 + 注入固定 RTT，新旧核心同条件对比；感知启动 = 冷启动到首屏内容稳定（截屏差分法，已用于旧版）。
7. 迁移：桌面同目录同钥匙串同格式 → 零损失；Android 能否原地升级取决于是否有 Aohpup 独立版签名私钥（证书 SHA-256 6ddbf477…7076，包名 cn.superjlu.app.aohpup，versionCode > 2000134）；小程序无正式 AppID 老用户，但仍做明文→加密存储迁移。

## 需要用户决定/提供
- 仓库写权限：Aohpup/SuperJLU 对本机 gh 账号只有 READ；CI、tag、Release 需要可写仓库。
- Android 签名私钥（Aohpup 独立版）是否在用户手里。
- Apple：本机有用户的 Developer ID Application、Apple Development 证书与 ASC API Key；无 Apple Distribution（可用 API 创建）。App 记录必须网页手动建（API 不支持 POST /v1/apps）。Bundle ID / App 名。
- Windows 签名：Azure Artifact Signing 不对中国个人开放；选项：SignPath Foundation（开源免费，需申请）、Certum 开源代码签名证书、OV 证书+云签名、Microsoft Store MSIX（商店签名，无警告）。
- 局域网 Windows 机器当前不可达，Windows 构建测试先走 GitHub Actions。
