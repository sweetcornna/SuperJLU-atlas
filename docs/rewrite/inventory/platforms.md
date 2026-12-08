# SuperJLU v1.3.4 平台层与多端清单（五端原生重写规格）

> 只读盘点。源仓库：`<repo>`（origin = `https://github.com/Aohpup/SuperJLU.git`，即原仓库 `Runa-Asahi/SuperJLU` 的分发 fork）。
> HEAD = `41bf926c060b6759d44362d2cf9d4ae9045858c2`（2026-11-09，"docs: 精简发行页附件并将校验资料移至二级文档"）；标签 `v1.3.4` = `3ac6e7d82a0e8348b752979fc4b78c91b5963304`。`git diff --stat v1.3.4..HEAD` 只改 6 个文档文件（README.md、docs/releases/v1.3.4/*），**代码与 v1.3.4 完全一致**，本清单中的代码事实即 v1.3.4 代码事实。
> 盘点日期 2026-12-07。未构建、未运行、未访问任何学校服务器或外网。

## 0. 阅读约定、方法与设计理由

**路径缩写**（文中“文件:行号”均相对仓库根）：

| 缩写 | 实际路径 |
|---|---|
| `J/` | `android/app/src/main/java/cn/superjlu/app/` |
| `RES/` | `android/app/src/main/res/` |
| `AT/` | `android/app/src/test/java/cn/superjlu/app/` |
| `MF` | `android/app/src/main/AndroidManifest.xml` |
| `WX/` | `wechat/` |
| `MP/` | `wechat/miniprogram/` |
| `WF/` | `.github/workflows/` |
| `CFG` | 核心配置根目录 `$XDG_CONFIG_HOME/jlu-toolkit`，缺省 `~/.config/jlu-toolkit`（`jlu_toolkit/jwxt.py:147-150`） |

**方法（为什么这样做）**
- 只用 `nl -ba / sed -n / grep -n / git log / git show / git diff` 读源码，所有结论直接锚定到“文件:行号”。原因：重写团队要逐条对照实现，转述性描述无法验收。
- **代码优先于文档**：仓库文档多处落后于代码（见 §7.2 冲突表）。凡冲突都以代码为准，文档说法单独列出。
- 平台层以外的核心（`jlu_toolkit/` 的教务协议、数据模型、存储 schema）只交叉引用到“平台需要知道的边界”。`data/*.json` 等文件的完整 schema 以同目录兄弟清单为准，它们是其它盘点任务的产物，本报告未改动：
  - 核心清单 `docs/rewrite/inventory/core.md`：§4 本地存储，§11 已知缺陷；
  - UI 清单 `docs/rewrite/inventory/ui.md`：§1.10 本地存储文件清单，§6 可疑 bug。
- 每条结论标注性质：**[代码]** 仓库源码直接可见；**[文档]** 仅文档所述；**[推断]** 根据代码和平台常识推理、未经设备验证；**[仓库外]** 来自依赖库源码（如 keyring 25.7.0），非本仓库。

**取证期间工作区被外部改动（如实记录，未回滚）**
- **mtime 证据**（`stat -f '%Sm %N' -t '%H:%M:%S'`）：
  - 仓库已跟踪文件 22:07:42（例如 `README.md`）；
  - `.venv` 22:11:19，`jlu_toolkit.egg-info` 22:11:21，`uv.lock` 22:11:31；
  - `.pytest_cache` 22:13:28；
  - `android/.gradle` 22:16:23，本会话写报告期间仍在变化。
  这些都是 uv 同步、pytest、Gradle 运行留下的典型痕迹。
- `git status --short` 只显示 ` M uv.lock`：HEAD 版 `git cat-file -s HEAD:uv.lock` = 511136 字节，工作区 383613 字节；`git diff --stat` 为 65 行新增、748 行删除。HEAD 锁文件 L3 是 `requires-python = ">=3.9"`，工作区版是 `">=3.10"`，说明有进程重新 lock 过。
- **本会话没有执行这些命令**。对本会话完整转录（`…/subagents/agent-ab44b9ff43b0f6adf.jsonl`）做了审计：
  - 458 次 Bash 调用中，以 uv / pytest / gradlew / pip / npm / node --test / git 写操作 / curl / ssh 开头的命令段为 **0**；
  - 转录里没有任何派发子代理的工具调用（§11-(8)）。
  因此推断是同时运行的其它盘点会话所为（同目录 `core.md`、`ui.md` 正是这段时间生成的）。按协作规则保留，不做 `git checkout`。
- 本报告中引用 `uv.lock` 的版本号一律取 `git show HEAD:uv.lock`，不取被改动的工作区版本。

## 1. 各端功能矩阵

列说明：
- **Win-exe**：`SuperJLU.exe`（PyInstaller，`jlu_toolkit.desktop.main` + 托盘 + 系统浏览器）。
- **源码桌面**：Linux/macOS/Windows 从源码运行（`start_local.py` / `启动SuperJLU.cmd` / `jlu-toolkit ui`）。**仓库没有任何 Linux/macOS 安装包或 CI 构建**。
- **Android**：Chaquopy 内嵌 Python，WebView 加载本地 Web UI，外加原生扩展。
- **WX-浏览器**：微信小程序默认 `transport:'browser'`，数据由手机浏览器书签导入。
- **WX-后端**：小程序可选 `direct/hybrid/cloudrun/http` 传输（标为试验）。

三列“桌面/Android”共用同一份 Web UI（`jlu_toolkit/ui.py` + `jlu_toolkit/ui_page.py`），因此功能几乎相同，差异只在原生扩展。

| 功能 | Win-exe | 源码桌面 | Android | WX-浏览器 | WX-后端 | 依据 |
|---|---|---|---|---|---|---|
| 课表（周视图、翻周、当前/下一节） | 有 | 有 | 有 | 有（周视图/列表） | 有 | `ui_page.py` renderGrid/nextClass；`MP/pages/schedule/index.wxml` |
| 课表手动编辑（加课/停课 overlay、撤销、导入导出 `superjlu-schedule-edits.json`） | 有 | 有 | 有 | 无 | 无 | `/api/schedule/overlay`（ui.py:1448） |
| 导出 ICS | 浏览器下载 | 浏览器下载 | 原生分享（`PageBridge.shareIcs` / DownloadListener → 系统日历） | 无 | 无 | `ui_page.py:830`；`J/MainActivity.java:79-86,280-325` |
| 成绩列表 + 加权/绩点计算 + 模板（全部/保研/奖学金）+ 自定义方案 | 有 | 有 | 有 | 有（方案存 `superjlu.schemes.<mode>`，≤20 个） | 有 | `/api/schemes`；`MP/pages/grades` |
| 成绩文件导入 | xlsx/xls/csv，前端 ≤5 MB | 同左 | 同左，经 `TranscriptChromeClient` 选文件 | 仅 UTF-8 CSV，≤5 MB、≤5000 行 | `/api/grades/import` base64 ≤5 MB | `ui_page.py:805`；`MP/utils/csv.js` |
| 考试安排 | 有 | 有 | 有 | 有 | 有 | `MP/pages/exams` |
| 校历/节次 | 有 | 有 | 有 | 有（可在「我的」手填第一周周一） | 有 | `MP/pages/profile/index.js:15-20` |
| 官方绩点、学业完成、培养方案 | 有 | 有 | 有 | 有（plan 页） | 有 | `MP/services/phone-sync.js:3` MODULES |
| 空教室（含全天/按节查询、收藏） | 有 | 有 | 有 | **无**（README.md:118） | 有（`/api/rooms*`） | `docs/room-day-query.md` |
| 通知（OA + 学院官网 + 订阅） | 有 | 有 | 有 | **无** | 有（3 个来源第一页） | `/api/oa/*`；`MP/pages/notices` |
| 登录方式 | 密码 + 图形验证码 + 智慧吉大**微信**验证码（`/api/login/start`、`send_code`、`verify`，`jlu_toolkit/web_login.py`）；核心中**没有短信登录**（`grep mobilecode\|isPhone jlu_toolkit/*.py` 无命中） | 同左 | 同左 | 不需要（借用学校网页会话） | 小程序端 `cas.js`：密码 + 微信验证码；`sms.js`：**短信登录**（仅 direct/hybrid，`/tpass/mobilecode`）。服务端 `/api/login/*` 代登录只走微信验证码 | `ui.py:1525-1544`；`MP/services/school/cas.js`、`sms.js` |
| 多账号保存 | 有 | 有 | 有 | 无 | 无 | `/api/login/accounts` |
| 应用内 WebVPN（校外） | 有 | 有 | 有 | 无 | 无 | `/api/vpn/login/*`，`CFG/network-route.json` |
| 校园服务跳转（SSO 取票、经 VPN 打开） | 系统浏览器 | 系统浏览器 | `BrowserPicker` 选外部浏览器 | 仅复制网址（6 个链接） | 同左 | `/api/sso/jump`；`MP/data/links.js` |
| 连接检测 | 有 | 有 | 有（另有 `NetworkStatus` 设备网络提示） | 无 | 「我的」复制诊断 | `/api/network/*` |
| 原生 HTTPS 通道（系统 CA/TLS 栈） | WinHTTP（Schannel） | **无**（Python/OpenSSL） | `SchoolHttp`（HttpsURLConnection） | 不适用 | 服务器端 `curl_cffi`（仅探针） | `jlu_toolkit/network.py:89-122` |
| 桌面小组件 | 无 | 无 | 3 个（今日/本周/下一节） | 无 | 无 | §2.7 |
| 锁屏“下一节课”常驻通知 | 无 | 无 | 有（默认关） | 无 | 无 | `J/WidgetUpdater.java:157-178` |
| 托盘图标 | 有（pystray） | 仅 `python -m jlu_toolkit.desktop` 且装了 `.[desktop]` 时；`start_local.py` 无托盘 | 无 | 无 | 无 | `jlu_toolkit/desktop.py:173-195` |
| 单实例 | 有（`desktop.json` + Server 头探测） | `start_local.py` 不做单实例 | 进程内单例（固定端口 18765） | 不适用 | 不适用 | `desktop.py:103-109` |
| 检查更新 | GitHub Releases（**指向原仓库 Runa-Asahi**） | 同左 | 同左 | 无 | 无 | `jlu_toolkit/update_check.py:30-32` |
| 主题/界面偏好同步 | localStorage `jlu-*` ↔ `ui_prefs.json` | 同左 | 同左 + 原生状态栏/导航栏着色 | 跟随微信 | — | `jlu_toolkit/ui_prefs.py` |
| 凭据/会话加密 | keyring（凭据管理器）+ AES-GCM | keyring（Keychain / Secret Service）+ AES-GCM，不可用则 0600 明文 | AndroidKeyStore 包裹主密钥 + AES-GCM | **无加密**（wx storage 明文） | 服务器端 HMAC 派生密钥 AES-GCM | §3.4、§4.6、§8 |
| 后台自动同步 | 无（仅前台；登录保活每 15 分钟） | 同左 | 无后台同步，只刷新小组件显示 | 无 | 无（只有手动触发的服务器后台任务） | `docs/cli.md:392`；`J/MainActivity.java:48,425-446` |
| 研究生教务 | 不支持 | 不支持 | 不支持 | 不支持 | 不支持 | README.md:134；`.github/release-notes.md:11` |

另有两个非 GUI 入口，不在本报告范围，仅列出以免遗漏：
- CLI：`jlu-toolkit` 和 `superjlu` **都**指向 `jlu_toolkit.cli:main`（`pyproject.toml:33-34`）。注意 `superjlu` 命令不是托盘启动器。
- MCP 服务：`jlu-toolkit-mcp` → `jlu_toolkit.mcp_server:main`（`pyproject.toml:35`）。

## 2. Android

### 2.1 标识、SDK、签名与版本

| 项 | 值 | 依据 |
|---|---|---|
| Gradle 根项目名 | `JLUToolkit` | `android/settings.gradle:7` |
| namespace（R 类 / Java 包） | `cn.superjlu.app` | `android/app/build.gradle:7` |
| applicationId（官方版） | `cn.superjlu.app` | `android/app/build.gradle:10` |
| applicationId（Aohpup 独立版） | `cn.superjlu.app.aohpup`，由 Gradle init 脚本在 afterEvaluate 中覆盖；namespace 和 Java 包名**不变** | `docs/releases/v1.3.4/android-independent.init.gradle:4` |
| applicationId（本地测试包约定） | `cn.superjlu.app.local` | `docs/android-release.md:70`；`AT/ExportProviderTest.java` |
| 历史包名（最早原型） | `io.github.runaasahi.jlutoolkit`；commit 521636d（2026-10-15，"Android: rename package to cn.superjlu.app"）改为现名 | `git log` |
| 更早的桌面产品名 | “JLU Toolkit”；README 要求旧版先卸载 | `README.md:151-152`、`android/README.md:1` |
| 应用名 | `@string/app_name` = `SuperJLU`；独立版手工改为 `SuperJLU（独立版）` | `RES/values/strings.xml`；`docs/releases/v1.3.4/BUILD-NOTES.md:14,26` |
| 副标题 | `app_subtitle` = “吉大人的一站式服务”（`android:description`） | `MF:46` |
| compileSdk / minSdk / targetSdk | 35 / **24** / 35 | `android/app/build.gradle:8,11,12` |
| ABI | `arm64-v8a`、`x86_64`，单 APK，不拆分；不支持 32 位 | `app/build.gradle:15`；`android/README.md:28,35` |
| Java | 17（source/target） | `app/build.gradle:17-19` |
| versionName | 环境变量 `JLU_VERSION_NAME`，缺省 `"1.2.7"`（文档仍写 `0.0.0-dev`，已过时） | `app/build.gradle:14` |
| versionCode | 环境变量 `JLU_VERSION_CODE`，缺省 `"10000"`；官方 CI = `10000 + GITHUB_RUN_NUMBER`；Aohpup 独立版 = `2000134` | `app/build.gradle:13`；`WF/release-android.yml:63`；`BUILD-NOTES.md:15` |
| 签名（Gradle） | **没有 signingConfig**；release 产物是 `app-release-unsigned.apk` | `docs/android-release.md:9` |
| 签名（官方 CI） | PKCS12 keystore 来自 secrets，别名按文档为 `jlu-toolkit`（RSA 4096，30 年）；先 `zipalign -f -p 4`，再 `apksigner` 做 v1/v2/v3 签名，用 `--min-sdk-version 21` 校验三种方案都在 | `WF/release-android.yml:80-108`；`docs/android-release.md:18` |
| 签名（Aohpup 独立版） | 独立私钥，不公开；证书 SHA-256 `6ddbf4776139633b947260c2ce9f0d75f2a13ac6d55ea8577963d36b363e7076` | `BUILD-NOTES.md:19,31` |
| 官方签名可用性 | 本仓库**没有**原作者签名密钥，所以 v1.3.4 标签触发的官方签名流程失败 | `BUILD-NOTES.md:39` |
| 已发布 APK | `SuperJLU-1.3.4-aohpup.1.apk`，SHA-256 `2d6b26d44f3a6482660657880ecd32d8c3350891071ceed4b69f7a2de444eced` | `docs/releases/v1.3.4/SuperJLU-1.3.4-aohpup.1.apk.sha256` |

### 2.2 Python 打包方式（Chaquopy）

- **插件版本**：`com.android.application` 8.7.3、`com.chaquo.python` 16.1.0（`android/build.gradle:2-3`）；Chaquopy 内嵌 Python `version "3.13"`（`app/build.gradle:46`）。
- **构建机 Python**：Chaquopy 要求构建机 Python 与内嵌版本一致（3.13）。可用 `-PbuildPython=/path/to/python3.13` 指定（`app/build.gradle:48`；`android/README.md:17,27`）。
- **pip 依赖**（`app/build.gradle:50-55`）：
  - `cryptography==42.0.8`：Chaquopy 预编译 wheel，来自 `https://chaquo.com/pypi-13.1/cryptography/`（`docs/android-release.md:81`）。
  - `pillow==11.0.0`
  - `openpyxl>=3.1,<4`
  - `xlrd>=2.0,<3`
  - **不装** `keyring`（`app/build.gradle:56`）。也没有 `ddddocr` / `onnxruntime`，Android 上不能做 OCR 验证码识别（**[推断]**，依据是依赖列表）。
- **源码打包**（`app/build.gradle:59-66`）：
  - `srcDir "../.."`（即仓库根）只取 `jlu_toolkit/**` 和 `jlu_android.py`，排除 `**/__pycache__/**`。
  - 另加 `srcDir "src/main/python"`。实际入口文件在 `android/app/src/main/python/jlu_android.py`，仓库根没有同名文件，根目录那条 include 实际匹配不到。
  - 桌面与 Android **共用同一份** `jlu_toolkit` 源码（`android/README.md:13`）。
- **启动 Python**：`J/MainActivity.java:408-417 ensurePython()` 在类上同步，`Python.isStarted()` 为假时执行 `Python.start(new AndroidPlatform(getApplicationContext()))`。
- **调用入口**：`MainActivity.java:113-115` 依次调用 `Python.getInstance().getModule("jlu_android")`、`.callAttr("start", getFilesDir().getAbsolutePath(), appVersion(this))`、`.callAttr("auth_token")`。
- **`jlu_android.py`**（62 行）：
  - `PREFERRED_PORT = 18765`（L17）。
  - `start(files_dir, app_version)`（L21-46）依次：
    1. 设置 `SUPERJLU_APP_VERSION` 环境变量（L28-29），供 `update_check.current_version()` 使用。
    2. 设置 `XDG_CONFIG_HOME = <files_dir>/config`（L32）。
    3. 执行 `setdefault HOME = files_dir`（L33）。
    4. 创建 `ui.Store(ui.data_dir())`。
    5. 先绑定 `127.0.0.1:18765`，失败则退回随机端口 0（L39-42）。
    6. 在线程 `"jlu-ui"`（daemon）中运行。
  - `auth_token()`（L49-53）、`stop()`（L56-61）。
  - 固定端口的原因：WebView 的 localStorage 按 origin 区分，端口变了偏好就丢；界面偏好另存 `ui_prefs.json` 兜底（L37-38 注释）。
  - 模块 docstring L1 仍写“随机端口”，与 L17 不一致。

### 2.3 Activity / Receiver / Provider / Widget（`MF` 全部组件）

**权限**：
- `INTERNET`（L3）
- `ACCESS_NETWORK_STATE`（L4）
- `RECEIVE_BOOT_COMPLETED`（L6，注释：开机恢复刷新闹钟）
- `POST_NOTIFICATIONS`（L8，锁屏通知，开启时才请求）
- `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`（L10）

**没有**以下任何声明：`SCHEDULE_EXACT_ALARM` / `USE_EXACT_ALARM`、`FOREGROUND_SERVICE`、`WAKE_LOCK`，也没有任何 `<service>`、WorkManager、JobScheduler。

**包可见性 `<queries>`**（L12-43）：6 个 intent，`ACTION_VIEW` + `BROWSABLE`，scheme `http`/`https` 各配 3 种 MIME：无、`text/html`、`application/xhtml+xml`。只用于发现浏览器，不申请 `QUERY_ALL_PACKAGES`。

**`<application>`**（L44-51）：
- `allowBackup="false"`：系统备份和 adb backup 都拿不到数据。
- `networkSecurityConfig=@xml/network_security_config`：明文 HTTP 只允许 `127.0.0.1` 和 `localhost`。
- 主题 `@android:style/Theme.Material.Light.NoActionBar`。
- 图标 `@mipmap/ic_launcher` / `ic_launcher_round`（自适应图标，含 monochrome 层）。

| 组件 | 类型 | exported | intent-filter / 属性 | 行 |
|---|---|---|---|---|
| `.MainActivity` | Activity | true | MAIN/LAUNCHER；`windowSoftInputMode=adjustResize`；`configChanges=orientation\|screenSize\|keyboardHidden\|uiMode`（旋转和深色切换不重建，WebView 不重载） | `MF:52-61` |
| `.TodayWidget` | AppWidgetProvider | true | `APPWIDGET_UPDATE`；meta `@xml/widget_today_info`；label `@string/widget_today_label` | `MF:62-65` |
| `.WeekWidget` | AppWidgetProvider | true | `APPWIDGET_UPDATE`；`@xml/widget_week_info` | `MF:66-69` |
| `.NextWidget` | AppWidgetProvider | true | `APPWIDGET_UPDATE`；`@xml/widget_next_info` | `MF:70-73` |
| `.WidgetReceiver` | BroadcastReceiver | true（**无权限保护**） | `BOOT_COMPLETED`、`MY_PACKAGE_REPLACED`、`TIME_SET`、`TIMEZONE_CHANGED`、`DATE_CHANGED`、`LOCALE_CHANGED`；另通过显式 intent 接收 `cn.superjlu.app.WIDGET_TICK` | `MF:74-83`；`J/WidgetReceiver.java:8-17` |
| `.ExportProvider` | ContentProvider | false | `authorities="${applicationId}.exports"`，`grantUriPermissions=true` | `MF:84-88` |

**Java 类清单**（`J/` 下）：
- 有 Manifest 声明的组件：`MainActivity`（510 行）、`TodayWidget` / `WeekWidget` / `NextWidget`（各 14 行）、`WidgetReceiver`、`ExportProvider`（71）。
- 被 Python 端 `jclass` 调用：`NetworkStatus`（50）、`SchoolHttp`（69）。
- 内部工具类：`WidgetUpdater`（217）、`WidgetSchedule`（172）、`BackgroundHelper`（163）、`BrowserPicker`（369）、`TranscriptChromeClient`（102）。

**资源**：
- 布局 `RES/layout/`：`activity_main.xml`（`status_inset` / WebView `web` 初始不可见 / `splash` / `nav_inset`）、`widget_today.xml`、`widget_week.xml`、`widget_next.xml`。
- `RES/xml/`：`network_security_config.xml`、3 个 widget info。
- 值资源：`values/widget.xml`（标签“今日课程 / 本周课程 / 下一节”，`widget_empty` = “点我同步课表”，圆角 20dp）、`values-v31/`（Material You 动态色 + `system_app_widget_background_radius`）、`values-night/`、`values-night-v31/`。

### 2.4 WebView 与 Python 的桥接（双向）

架构：Java 宿主 → Chaquopy 启动 Python → Python 在 `127.0.0.1:18765` 起 `ThreadingHTTPServer`（`jlu_toolkit.ui.make_handler`，`server_version "SuperJLU-UI"`，ui.py:1187）→ 全屏 WebView 加载 `http://127.0.0.1:<port>/`。页面与 Python 之间**只走 HTTP JSON API**，不经 JS 桥。

**(a) Java → 页面：鉴权与加载**
- **令牌**：`ui_token` 文件位于 `CFG/ui_token`（`ui.TOKEN_FILE`，`token_path()` = `jwxt.config_dir() / "ui_token"`，ui.py:68-71,83-105），重启后不变，内容为 `secrets.token_urlsafe(32)`，chmod 600。校验正则 `^[A-Za-z0-9_-]{32,128}$`。
- **携带方式**（ui.py:68-71,1275-1290）：
  - Cookie `superjlu_t`（属性 `HttpOnly; SameSite=Strict; Max-Age=31536000`），或请求头 `X-SuperJLU-Token`。
  - GET 页面路径带 `?t=<token>` 时，服务端 302 到 `/` 并种上 Cookie。
- **WebView 侧**：`MainActivity.openUi`（L238-245）先用 CookieManager 种 `superjlu_t=<token>; Path=/; HttpOnly; SameSite=Strict`，失败则退回 `?t=` URL（常量 L56-57）。
- **WebSettings**（L71-124）：
  - JS、DOM storage、database 均开启。
  - `setAllowFileAccess(false)`（L94）。
  - UA 末尾追加 `" SuperJLU-Android"`（L92）。服务端靠这个 UA 判定原生环境，例如 ui.py:1237 WebVPN 说明页不加 `target="_blank"`。
- **启动线程**：`"jlu-start"`（L110-123）。启动期间显示 splash，WebView 初始 invisible。
- **链接路由** `handle(Uri)`（L485-494）：
  - `superjlu://browser-settings` → `BrowserPicker.showSettings()`。
  - `127.0.0.1` / `localhost` 留在 WebView。
  - 其它 http/https → `BrowserPicker.open`，交给外部浏览器。
- **下载拦截**：DownloadListener（L79-86）只接受 127.0.0.1/localhost 且路径为 `/api/ics` 的下载，在线程 `"jlu-ics"` 上执行 `fetchAndShare`（L248-265）：
  1. HttpURLConnection 带令牌头，超时 8000/20000 ms，正文上限 2 MB。
  2. `presentIcs`（L280-303）要求内容包含 `BEGIN:VCALENDAR`，写入 `getCacheDir()/exports/jlu-schedule.ics`。
  3. `openIcs`（L305-325）发 `ACTION_SEND`，type `text/calendar`，subject “吉大课表”；chooser 标题“导入到日历”，并以一个 `ACTION_VIEW` intent 作为 initial intent。
  4. `beginShare` 防抖 1500 ms（L228-235）。
- **保活**：`onResume`（L449-455）立即调用一次 `pingKeepalive`（L425-446），之后在前台期间每 `KEEPALIVE_MS` = 15 分钟（L48）循环一次（`scheduleKeepalive`，L419-422，`Handler.postDelayed`）；`onPause` 停止（L458-461）。请求为 POST `{base}api/session/keepalive`，body `{}`，带令牌头，线程名 `"jlu-keepalive"`，超时 5000/30000 ms；404 或失败静默。**后台不保活。**
- **onResume**（L449-455）：同时调用 `WidgetUpdater.updateAll`，借此补发被系统清掉的锁屏通知。
- **窗口内边距与系统栏**：targetSdk 35 强制 edge-to-edge，`applyInsets`（L131-151）自绘状态栏和导航栏占位；`applyBars` / `paintBars`（L164-221）按页面主题着色。默认色 `#f6f7f9` / `#0e0f12` / `#ffffff` / `#17191e`（L51-54）。
- **文件选择**：`TranscriptChromeClient`（102 行）实现 `onShowFileChooser`：
  - 请求码 `FILE_REQUEST = 1001`。
  - 先用 `ACTION_OPEN_DOCUMENT`，失败退回 `ACTION_GET_CONTENT`，MIME `*/*`。
  - 只接受 `content://` URI，用于成绩单导入。

**(b) 页面 → Java：`@JavascriptInterface` 对象 `window.SuperJLU`**（`addJavascriptInterface(new PageBridge(), "SuperJLU")`，L78；内部类 `PageBridge` L327-401）

| 方法 | 作用 | 页面调用点 |
|---|---|---|
| `appVersion()` | 返回 APK versionName（L502-509） | `ui_page.py:1196` updVer |
| `setBars(theme)` / `setBarColors(bg, nav, dark)` | 系统栏随主题着色 | 主题切换 |
| `saveWidgetData(json)` | 把课表快照交给 `WidgetUpdater.save`（≤1,000,000 字符） | `ui_page.py:697-704` widgetExport / widgetPush |
| `lockNotifyEnabled()` / `setLockNotify(on)` | 锁屏通知开关；SDK≥33 开启时请求 `POST_NOTIFICATIONS`（请求码 42），授权结果回调里再 `updateAll`（L472-475） | `#ax-notify` |
| `requestBatteryExemption()` | `ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`，data 为 `package:<pkg>` | `#ax-battery` |
| `openAutostartSettings()` | 按厂商跳到自启动/后台管理页 | `#ax-autostart` |
| `backgroundHint()` / `brandLabel()` | 厂商提示文案、品牌显示名 | `#ax-hint` |
| `canPinWidget()` / `pinWidget(int kind)` | `requestPinAppWidget`，kind 0=今日 1=本周 2=下一节 | `#ax-pin[data-pin]` |
| `shareIcs(body)` | 页面直接把 ICS 文本交给原生分享（≤2 MB） | `ui_page.py:830` exportIcs |

页面侧入口 `axInit`（`ui_page.py:1166`）只在检测到 `window.SuperJLU` 时显示 `#android-extras` 卡片（“更多 → 小组件与后台”）。`superjlu://browser-settings` 卡片位于 `ui_page.py:1247`。

**(c) Python → Java：Chaquopy `from java import jclass`**
- **网络状态**：`jlu_toolkit/netstatus.py:20-22` 调用 `jclass("cn.superjlu.app.NetworkStatus").current()`，返回 `"transport|validated|captive"`。transport 取值 `vpn/wifi/cellular/ethernet/other/none/unknown`（`J/NetworkStatus.java`）。
- **原生 HTTPS**：`jlu_toolkit/network.py:102-116 native_open` 调用 `jclass("cn.superjlu.app.SchoolHttp").request(url, method, headerJson, body, timeout)`：
  - 只允许 HTTPS，不跟随重定向，不用缓存。
  - 返回原始响应头，以 `\r\n` 拼接。
  - 正文上限 24 MB，并有总时限。
  - `native_available()`（network.py:89-90）在 `sys.platform == "win32"` 或存在 `ANDROID_ROOT` 时为真。
- **AndroidKeyStore**：`jlu_toolkit/secure_store.py:96-150`，见 §2.6。
- **类名硬编码**：上述 jclass 全是 `cn.superjlu.app.*` 全限定类名，与 applicationId 无关。Aohpup 版只改 applicationId，所以仍可用。重写时如果改 Java 包名，Python 侧要同步改。

### 2.5 数据目录（Android）

| 路径（`/data/user/0/<applicationId>/` 下） | 内容 | 依据 |
|---|---|---|
| `files/config/jlu-toolkit/`（= CFG） | 凭据 `credentials.enc`、会话 `session.enc`、`session-<site>.enc`、`storage-key.wrapped`、`ui_token`、各状态 JSON（schema 见 `core.md` §4、`ui.md` §1.10） | `jlu_android.py:32` + `jwxt.py:147-158` |
| `files/config/jlu-toolkit/data/` | Web UI 数据：`schedule.csv`、`grades.csv`、`exams.csv`、`calendar.json`、`periods.json`、`settings.json`、`ui_prefs.json`、`official_gpa.enc` / `completion.enc` / `plan_courses.enc`、`cache_meta.json`、OA 与空教室缓存等 | `ui.py:54-57`；`secure_store.py:320-321` |
| `cache/exports/jlu-schedule.ics` | 分享用的临时 ICS，经 `content://<applicationId>.exports/jlu-schedule.ics` 暴露 | `MainActivity.java:280-303`；`ExportProvider.java` |
| `shared_prefs/superjlu_widget.xml` | 键 `schedule_json`（小组件快照）、`lock_notify`（bool） | `WidgetUpdater.java:21-23` |
| `shared_prefs/browser-preferences-v1.xml` | 键 `mode`（`ask/system/app`，缺省 system）、`package` | `BrowserPicker.java:38-40,55` |
| `shared_prefs/external-browser.xml`（旧） | 旧实验偏好 `selected` / `selected_component` / `selected_package`，**被忽略** | `AT/BrowserPickerTest.java:95-111` |
| `app_webview/` 等 WebView 目录 | origin `http://127.0.0.1:18765` 下的 localStorage（`jlu-*` 键、`superjlu.room.campus`）和 Cookie `superjlu_t` | `ui_page.py:12` 等 |
| AndroidKeyStore（系统） | 别名 `jlu-toolkit-storage` 的 AES-256 密钥 | `secure_store.py:78` |

**ExportProvider 细节**（`J/ExportProvider.java`，71 行）：
- URI 形如 `content://<pkg>.exports/<name>`，`uriFor(context, file)` 用运行时包名生成。
- name 正则 `[A-Za-z0-9._-]{1,64}`，只读 `cacheDir/exports`，只能只读打开。
- `getType`：`.json` → `application/json`，其余 → `text/calendar`。

### 2.6 Keystore 使用（`jlu_toolkit/secure_store.py`）

- **Android 判定**（L141-150）：环境变量 `ANDROID_ROOT` 或 `ANDROID_DATA` 存在，或已加载 `chaquopy`；然后 `from java import jclass` 构造 `AndroidKeystore`。设了 `JLU_TOOLKIT_NO_KEYRING=1` 时不使用（L47,142）。
- **密钥生成**（`AndroidKeystore`，L96-138）：
  - provider `"AndroidKeyStore"`，别名 `ANDROID_ALIAS = "jlu-toolkit-storage"`（L78）。
  - `KeyGenParameterSpec.Builder(alias, PURPOSE_ENCRYPT|PURPOSE_DECRYPT)`，`BLOCK_MODE_GCM`，`ENCRYPTION_PADDING_NONE`，keySize 256。
  - **不要求用户认证**，也不设 StrongBox 或有效期。
- **主密钥包裹**：随机 32 字节主密钥（`secrets.token_bytes(32)`）用 `AES/GCM/NoPadding` 加密后写 `CFG/storage-key.wrapped`（`WRAPPED_FILE`，L79）。
  - 格式：`b"JLUK1"`（5 字节魔数，`_WRAP_MAGIC`，L80）+ `len(iv)`（1 字节）+ iv + 密文‖tag（128 位）。
  - 写入流程：先写 `.tmp`，chmod 600，再 `os.replace`，最后立即解包校验（`_android_key`，L153-178）。
  - 解包使用 `GCMParameterSpec(128, iv)`（L137）。
- **数据文件**：与桌面格式相同，`<name>.enc` = `b"JLUT1"` + 12 字节 nonce + AES-256-GCM 密文‖16 字节 tag，AAD = `"jlu-toolkit:" + name`（L24,237-314）。
- **后端名**：`backend_name()` 返回 `"android-keystore"`（L185-191），会显示在 `/api/session` 的 `storage` 字段。
- **迁移含义**：
  - Keystore 密钥绑定 applicationId 加签名，卸载即销毁，且 `allowBackup=false`。
  - 所以**任何换包名或换签名的新应用都无法解开旧 `.enc`**，只能让用户重新登录。
  - 原生重写时，若沿用同包名同签名原地升级，就必须继续能读 `storage-key.wrapped`（JLUK1）和 `.enc`（JLUT1），并保留别名 `jlu-toolkit-storage`。

### 2.7 桌面小组件与刷新机制

**三个 provider**（类本身只有 14 行）：`onUpdate`、`onEnabled`、`onDisabled`、`onAppWidgetOptionsChanged` 全部转调 `WidgetUpdater.updateAll(ctx)`。

| provider | info 文件 | 最小尺寸 | targetCell | minResize | 渲染（`WidgetUpdater.build` L72-75） |
|---|---|---|---|---|---|
| `TodayWidget` “今日课程” | `RES/xml/widget_today_info.xml` | 110×110 dp | 2×2 | 57×40 | 宽或高 <90 dp 用紧凑版（`widget_next` 布局），否则 `todayViews`（L120-127，`widget_today` 布局只填 `w_name` / `w_sub` **两行**） |
| `WeekWidget` “本周课程” | `widget_week_info.xml` | 250×110 | 4×2 | 180×110 | 高 <70 或宽 <150 用紧凑版，否则 `listViews`（L129-155），标题“第N周”，行数 `rowsFor(h)=(h-34)/20`，限 1–6 行（ROWS `w_row1..6`），只列到本周日 |
| `NextWidget` “下一节” | `widget_next_info.xml` | 110×40 | 2×1 | — | 永远是紧凑版 `compactViews`（L95-102） |

- **共同属性**：`updatePeriodMillis="1800000"`（30 分钟）；`widgetCategory="home_screen"`（不支持锁屏小组件）；`resizeMode` 横竖都可调；有 `previewImage` 和 `previewLayout`。
- **尺寸适配**（`sized`，L77-93）：
  - API 31 及以上：用 `RemoteViews(Map<SizeF,RemoteViews>)` 交给桌面按实际尺寸选。固定提供 57×40 和 110×110 两档，Week 额外加 180×80 和 250×180。
  - API 31 以下：读 `OPTION_APPWIDGET_MIN_WIDTH` / `OPTION_APPWIDGET_MAX_HEIGHT` 自行判断。
- **点击**：`openApp`（L109-112）打开 `MainActivity`，flags `NEW_TASK|CLEAR_TOP`，PendingIntent 请求码 1，标志位 `FLAG_UPDATE_CURRENT | FLAG_IMMUTABLE`（`piFlags`，API≥23，L105-107）。
- **文案**：无数据显示“点我同步课表”，近期无课显示“近期没有课”，本周已结束显示“本周没课了”。`nowWeekText`（L114-118）生成“第N周 · 周X”或“未开学 · 周X”。

**数据流（快照怎么来）**
1. Web UI 渲染课表后，`ui_page.py:697-704` 的 `widgetExport()` 生成 JSON：
   `{"v":1,"first_monday":"YYYY-MM-DD","periods":{"<n>":["HH:MM","HH:MM"]},"courses":[{name,location,teacher,weekday,start,end,weeks}],"updated":...}`
   其中排除 `src=="cancelled"` 的课；first_monday 截取前 10 个字符。
2. 页面调用 `SuperJLU.saveWidgetData(json)`。
3. `WidgetUpdater.save`（L33-38）：超过 1,000,000 字符直接丢弃；内容有变化才写 `superjlu_widget/schedule_json`；**无论是否变化都调 `updateAll`**，以便补发通知。
4. `WidgetSchedule`（172 行）解析快照：
   - `first_monday` 必须能解析，否则 `valid=false`。
   - `periods` 映射节次号到 [开始, 结束]，`courses[].weeks` 是周次数组。
   - `weekOf(day)`（L87-89）、`on(day)`（L97-112）、`remainingToday`（L115-120）、`upcoming`（向前看 7 天，L145-153）、`notifyText`（L163-171）。
   - **`v` 字段没有被检查**，只是约定的格式版本。

**刷新调度（`updateAll`，L40-55）**
1. 依次重绘三类 provider 的全部实例。
2. `updateNotification`（L157-178）：
   - 通道 `next_class`，名称“下一节课”，`IMPORTANCE_LOW`，锁屏可见 `VISIBILITY_PUBLIC`，不显示角标。
   - 通知 ID `4201`，`setOngoing(true)`，小图标 `ic_launcher_foreground`。
   - 开关关闭或无课时 `cancel(4201)`；`notify` 抛 `SecurityException` 时静默忽略（Android 13+ 未授权的情况）。
3. 只要有 ≥1 个小组件实例或通知开关打开，就 `schedule(at)`，否则 `cancel`。
   - 快照有效时 `at = WidgetSchedule.nextBoundary(now)`（L123-142）：取今天下一个“上课开始 / 下课 / 开课前 15 分钟”时刻的 :05 秒；今天没有剩余边界则取次日 00:00:30。
   - 快照无效时 `at = now + 6 小时`。
4. `schedule`（L186-194）：`AlarmManager.setAndAllowWhileIdle(AlarmManager.RTC, at, tick)`，抛运行时异常时退回 `setWindow(RTC, at, 10 分钟窗口, tick)`。
   - tick 是 `PendingIntent.getBroadcast(c, 2, new Intent(c, WidgetReceiver.class).setAction("cn.superjlu.app.WIDGET_TICK"))`（L180-183）。
   - 注释 L185：“不申请精确闹钟权限：setAndAllowWhileIdle 在打盹时也会触发（可能晚几分钟）”。
5. **触发 `updateAll` 的全部入口**：
   - `WidgetReceiver` 收到 TICK / BOOT_COMPLETED / MY_PACKAGE_REPLACED / TIME_SET / TIMEZONE_CHANGED / DATE_CHANGED / LOCALE_CHANGED；
   - provider 的 4 个回调，包括系统按 `updatePeriodMillis` 发的 APPWIDGET_UPDATE；
   - `MainActivity.onResume`；
   - 通知权限回调；
   - `saveWidgetData`。
- **没有** WorkManager、JobScheduler、前台服务、`setExactAndAllowWhileIdle` / `setAlarmClock`、`RTC_WAKEUP`。`git log -S WorkManager` 全历史无结果。
- **固定 / 添加**：`canPin` / `pin`（L197-211）在 API≥26 且 `isRequestPinAppWidgetSupported()` 时调用 `requestPinAppWidget(ComponentName, null, null)`，作为 OPPO/ColorOS 小组件选择器不列出本应用时的兜底。

### 2.8 国产 ROM 小组件“不刷新”的原因分析

文档的结论是：“部分国产系统会限制后台”，需要用户手动开忽略电池优化、开自启动、在最近任务里加锁，且“这一步只能在系统界面手动操作，App 无法代为设置”（`README.md:145-146`；`J/BackgroundHelper.java:16-20` 类注释）。

**代码层面的事实**（均为 [代码]）：
1. **只有一条自我续约的闹钟链**：下一次闹钟只在 `updateAll` 里预约（L53），而 `updateAll` 只在本应用收到广播或前台运行时执行。任何一次 TICK 没有送达，这条链就断了，只能等 `updatePeriodMillis` 或用户打开 App 来接上。
2. **闹钟类型是 `RTC`（非唤醒）加非精确的 `setAndAllowWhileIdle`**（L190），没有申请精确闹钟。`RTC` 闹钟在设备休眠时不唤醒设备，要等下次唤醒才投递，所以“上课开始那一刻刷新”在熄屏时本来就不保证。
3. **兜底是 `updatePeriodMillis=1800000`**：这是系统 AppWidgetService 发的 APPWIDGET_UPDATE 广播，同样要求本应用能被拉起。
4. **没有任何长驻组件**：没有前台服务，也没有 WorkManager / JobScheduler。锁屏通知只是 `setOngoing(true)` 的普通通知，不属于前台服务，系统可以清掉（`onResume` 注释 L451 已承认“被划掉/杀进程后系统会清掉本应用的常驻通知”）。
5. **快照只在 WebView 渲染课表时推送**（`widgetPush`）：后台从不同步教务。小组件显示的“当前时刻”可以自刷新，但课表内容只在用户打开 App 后才变。

**平台行为**（均为 [推断/未验证]，仓库无法证明）：
- MIUI/HyperOS、ColorOS、OriginOS、EMUI/HarmonyOS 等系统的“自启动管理”默认禁止应用被广播拉起。被划掉或被清理的进程，收不到 TICK、APPWIDGET_UPDATE、BOOT_COMPLETED。
- 部分 ROM 在最近任务里划掉应用时会做类似 force-stop 的处理，**会清除该应用全部闹钟**，并让应用进入 stopped state。之后包括 BOOT_COMPLETED 在内的隐式广播都不再投递，直到用户再次打开 App。这与 README 要求“加锁”吻合。
- 原生 Android 的 Doze / App Standby Bucket 会把 `setAndAllowWhileIdle` 限流到每应用约 9–15 分钟一次。rare / restricted 桶还会进一步推迟。
- `DATE_CHANGED`、`TIME_SET`、`TIMEZONE_CHANGED`、`LOCALE_CHANGED`、`BOOT_COMPLETED`、`MY_PACKAGE_REPLACED` 在 Android 8+ 的隐式广播豁免清单中的状态，需要逐个按目标 API 核实。尤其 `DATE_CHANGED` 是否还会投递给清单注册的接收器，本报告未验证。
- 桌面启动器（如 ColorOS / MIUI 桌面）对 `updatePeriodMillis` 的执行可能被省电策略延后或合并。

**重写时的建议**（仅供参考，属设计意见）：
- 小组件改用“时间线”式渲染：Android 12+ 用 `RemoteViews` 集合配合按时段预生成；iOS 用 WidgetKit TimelineProvider。让显示不依赖每个边界都被唤醒。
- 刷新调度用 WorkManager 周期任务做兜底，必要时申请 `SCHEDULE_EXACT_ALARM` / `USE_EXACT_ALARM` 或 `setAlarmClock`，并评估商店政策。
- 在 App 内检测 `isIgnoringBatteryOptimizations`，告诉用户当前状态。

### 2.9 其它原生模块

**`BackgroundHelper`**（163 行）
- `requestBatteryExemption`（L29-33）。
- `brand()`（L35-37）= `(MANUFACTURER+BRAND+MODEL).toLowerCase()`。
- `autostartIntents`（L40-98）按品牌给出显式组件候选列表，覆盖：
  - xiaomi/redmi/poco/blackshark（如 `com.miui.securitycenter/com.miui.permcenter.autostart.AutoStartManagementActivity`）
  - huawei/honor
  - oppo/realme/oneplus/coloros
  - vivo/iqoo
  - samsung、meizu、lenovo/motorola、asus、transsion
  - 原生系（google/pixel/aosp/nothing/fairphone）和未知品牌：电池优化列表 `ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS`，其次省电设置 `ACTION_BATTERY_SAVER_SETTINGS`（L88-96）
- 跳转顺序（`openAutostart`，L131-134）：先逐个试候选，全部失败则试电池优化列表，仍失败再开应用详情页 `ACTION_APPLICATION_DETAILS_SETTINGS`（L136-138）。
- `hint` 的每条提示都附带“最近任务里加锁需手动操作。”（L101）。
- 另有 `hint`（L100-109）、`brandLabel`（L112-129）、`openAutostart`（L131-134）。

**`BrowserPicker`**（369 行，外链在哪个浏览器打开）
- 查询 flags `MATCH_ALL|MATCH_DEFAULT_ONLY|GET_RESOLVED_FILTER`（L34-35）；MIME 集合 `{null, text/html, application/xhtml+xml}`（L36）。
- 模式 `ask/system/app`（L38-40），保存在 `browser-preferences-v1`（L55）。
- `open`（L58-94）：
  - ask：自行列出浏览器（L68-74）。
  - app：先按包名启动，失败则 `resetUnavailableDefault` 退回 system。
  - system：先发隐式 VIEW，失败再逐个显式候选，最后 `openAskChooser`（L97-119，`EXTRA_ALTERNATE_INTENTS`；API≥29 时 `EXTRA_AUTO_LAUNCH_SINGLE_CHOICE=false`）。
- `findTargets`（L215-254，探测 URL `superjlu-probe.invalid`）配合 `isGenericWebHandler`（L264-281），排除带域名限制的深链接、停用组件和未导出组件。
- `showSettings`（L283-341）用 `https://example.org/` 探测候选。**列表顶部仍有“每次询问”选项**（L287-289），默认选中“跟随系统”（L298）。
- 开关 `BROWSER_SETTINGS_ENABLED = true`（`MainActivity.java:50`）。

### 2.10 Android 测试（JVM/Robolectric，`AT/`）

| 文件 | 行数 | 覆盖内容 |
|---|---|---|
| `BrowserPickerTest.java` | 546 | 约 35 项 |
| `TranscriptChromeClientTest.java` | 172 | 10 项 |
| `WidgetScheduleTest.java` | 98 | 快照 `"v":1`、OEM 提示、进程死亡后补发通知 |
| `SchoolHttpTest.java` | 87 | — |
| `WidgetCompatTest.java` | 68 | — |
| `ExportProviderTest.java` | 59 | `cn.superjlu.app` 与 `cn.superjlu.app.local` 两个包名 |
| `NetworkStatusTest.java` | 28 | API 28 / 35 |
| 合计 | 1058 | — |

- 测试依赖 junit 4.13.2、robolectric 4.17（`app/build.gradle:40-41`）。
- 根目录 Python 测试中与 Android 相关的有：`tests/test_android_bootstrap.py`（3 项）、`test_android_browser_visibility.py`（2）、`test_android_direct_network_hint.py`（9）、`test_android_ui_polish.py`（9）、`test_android_widgets.py`（4）、`test_secure_store_android.py`。

## 3. Windows（以及 Linux/macOS 源码桌面）

### 3.1 打包方式

- **构建命令**：`python packaging/build_windows.py`（16 行）。
  - 先检查 `assets/brand/superjlu.ico` 是否存在，缺失则退出（L11-12）。
  - 再执行 `python -m PyInstaller --noconfirm --clean --distpath <ROOT>/dist --workpath <ROOT>/build packaging/superjlu.spec`（L13-15），产物 `dist/SuperJLU.exe`。
  - 前置依赖：`pip install ".[desktop,captcha]" pyinstaller`（L1 docstring）。
- **`packaging/superjlu.spec`**（32 行）：
  - 入口 `packaging/superjlu_exe.py` → `jlu_toolkit.desktop.main`（L28；superjlu_exe.py:4-7）。
  - hiddenimports（L14-18）：
    - `collect_submodules("jlu_toolkit")`、`collect_submodules("keyring.backends")`、`collect_submodules("PIL")`
    - `keyring.backends.Windows`、`win32ctypes.core`、`win32ctypes.pywin32.win32cred`
    - `pystray._win32`
    - `cryptography.hazmat.primitives.ciphers.aead`
    - `openpyxl`、`xlrd`
  - datas：`collect_data_files("jlu_toolkit")`（含 `data/digit_templates.json` 验证码模板、demo、campus_links）+ 图标放入 `assets/brand`（L19-20）。
  - **可选**：构建环境装了 `ddddocr` / `onnxruntime` 时，用 `collect_all` 一并打包（L22-26）。CI 只装 `.[desktop,captcha]`，因此官方 exe **不含** ddddocr（**[推断]**，依据 `WF/build-windows.yml` 的安装命令）。
  - `excludes=["tkinter"]`（L29）。
  - `EXE(... name="SuperJLU", console=False, icon=ICON, upx=False, runtime_tmpdir=None)`（L31-32）：**onefile、窗口模式（无控制台）、不压缩**。每次启动会解压到 `%TEMP%\_MEI*`，资源用 `sys._MEIPASS` 定位（`desktop.py:148-150`）。
- **代码签名**：无 Authenticode 签名。仓库和 CI 中都没有 signtool 或证书 secrets。
- **已发布 exe**：SHA-256 `a72dfdda42994e616d5da792c28ece549123991ab7fa0078e57462ea180599f9`（`docs/releases/v1.3.4/SuperJLU.exe.sha256`），由 v1.3.4 标签触发 Actions run `42499771915` 构建（`BUILD-NOTES.md:8-9`）。
- **未使用的旧入口**：`packaging/jlu_toolkit_exe.py` 等价于 CLI，无参数时自动追加 `ui --open`。spec 和 CI 都不引用它。
- **免安装源码启动**：
  - `启动SuperJLU.cmd`（27 行）：`where uv` 检查，然后 `uv run --extra captcha python start_local.py`（L19）。
  - `start_local.py`（30 行）：直接 `desktop.start_server()` 加 `webbrowser.open(launch_url)`。**不做单实例、不显示托盘**；8765 被占用时打印提示后换端口（L16-17）。

### 3.2 运行时行为（`jlu_toolkit/desktop.py`）

- **`APP_NAME = "SuperJLU"`**（L24）。`SERVER_HEADERS = ("SuperJLU-UI", "JLUToolkitUI")`（L25）用于识别新旧版本的本地服务。
- **单实例**：
  - `existing_instance()`（L103-109）读 `CFG/desktop.json`（`{"port":int,"pid":int}`，L28-29），并探测该端口。
  - 探测方式（`is_running`，L87-100）：不带令牌、不走代理，GET `http://127.0.0.1:<port>/api/session`，看响应（包括 401）的 Server 头是否包含上面的名字。
  - 状态文件丢失时再探测缺省端口 8765。
  - 已有实例：直接用同一令牌 `ui.launch_url(...)` 打开浏览器，然后退出（L203-206）。
- **端口**：`DEFAULT_PORT = 8765`（L112），被占用时换空闲端口。
  - Windows 上 `allow_reuse_address = False`（L115-121）。原因：SO_REUSEADDR 会让两个进程绑到同一端口，无法检测占用。
  - 只监听 `127.0.0.1`。
- **日志**：`CFG/desktop.log`（L32-33），UTF-8，格式 `%(asctime)s %(levelname)s %(message)s`。日志中只写不带令牌的地址（L210）。
- **托盘**（`run_tray`，L173-195）：
  - `pystray.Icon("SuperJLU", image, "SuperJLU · <url>")`，图标取 ICO 中接近 64px 的尺寸（`make_icon`，L160-170）。
  - 菜单两项：“打开 SuperJLU”（default=True，单击托盘即触发）和“退出”（关闭 HTTP 服务、清除 `desktop.json`）。
  - 没有 pystray、Pillow 或图标时返回 False，改为前台运行，按 Ctrl+C 退出（L230-234）。
  - **没有开机自启、通知或托盘气泡。**
- **界面**：不是内嵌 WebView，而是调用系统默认浏览器（`webbrowser.open`）打开 `http://127.0.0.1:8765/?t=<token>`，服务端 302 后种 Cookie（§2.4 同一机制）。
- **原生 HTTPS**（`jlu_toolkit/network.py:122-210` `_windows_open`）：
  - 用 ctypes 调 `winhttp.dll`，UA 为 `"SuperJLU"`（L173）。
  - 代理处理（L159-173）：沿用 urllib 识别到的 HTTPS 代理（`urllib.request.getproxies()["https"]`，并尊重 `proxy_bypass`），以 `WINHTTP_ACCESS_TYPE_NAMED_PROXY`（3）传入，否则用 `NO_PROXY`（1）。**故意不用 WPAD 自动代理**，避免手机热点下卡住；带用户名密码的代理直接报错。
  - `WinHttpOpenRequest(..., 0x800000 WINHTTP_FLAG_SECURE)`；`WinHttpSetOption(63 DISABLE_FEATURE)` 关闭自动 Cookie 和重定向（L180-183）。
  - 通过 Schannel 使用系统证书库，用于学校请求和检查更新（`update_check._open_native`）。
  - 文档记录过 WinHTTP 错误 12029（连接失败）（`docs/offcampus-network.md:73`）。

### 3.3 数据目录（Windows）

- **CFG = `%USERPROFILE%\.config\jlu-toolkit`**：代码用 `Path.home() / ".config"`，**不是** `%APPDATA%`（`jwxt.py:147-150`；`docs/cli.md:30`）。设置了 `XDG_CONFIG_HOME` 时以它为准。
- **子目录与文件**：
  - 数据在 `CFG\data\`。
  - 令牌 `CFG\ui_token`，单实例状态 `CFG\desktop.json`，日志 `CFG\desktop.log`。
  - 其它文件与 Android 的 CFG 相同（§2.5；`core.md` §4）。
- **与原版共用**：Windows 版“使用原版程序标识与配置路径”，不与原版隔离（`BUILD-NOTES.md:10`）。Aohpup 版 exe 和官方 exe 读写同一个 CFG、同一个凭据管理器条目。
- **权限**：Windows 上 `os.chmod(…, 0o600)` 只能控制只读位，**不能实现** POSIX 600 的访问控制（**[推断]**）。

### 3.4 凭据管理器条目

**[代码]**（`secure_store.py:22-23,194-217`）
- `keyring.set_password("jlu-toolkit", "storage-key", base64(32 字节主密钥))`。
- 写入后立即 `get_password` 回读校验。
- 以下后端视为不可用：`keyring.backends.fail.Keyring`，或 priority ≤ 0（L46-65）。

**[仓库外]**：python-keyring 25.7.0 的 `keyring/backends/Windows.py`（`git show HEAD:uv.lock` 锁定 keyring 25.7.0、pywin32-ctypes 0.2.3）。CI 和 exe 构建走 `pip install`，**不使用锁文件**，实际版本以构建当时为准。
- `WinVaultKeyring._set_password` 调 `CredWrite`，参数：
  - `Type=CRED_TYPE_GENERIC`
  - `TargetName="jlu-toolkit"`
  - `UserName="storage-key"`
  - `CredentialBlob=<base64 文本>`（以 **UTF-16** 写入）
  - `Comment="Stored using python-keyring"`
  - `Persist=CRED_PERSIST_ENTERPRISE`（缺省；可随域漫游）
- 在“控制面板 → 凭据管理器 → Windows 凭据 → 普通凭据”中显示为 **`jlu-toolkit`**，用户名 `storage-key`。
- **复合名规则**：
  - 写入时，若 `TargetName="jlu-toolkit"` 已存在另一个凭据，先把旧凭据另存到 `"<旧用户名>@jlu-toolkit"`，再覆盖。
  - 读取时，若 `"jlu-toolkit"` 的 UserName 不是 `storage-key`，再尝试 `"storage-key@jlu-toolkit"`。
  - 原生重写读取旧密钥时，两种 TargetName 都要兼容。
- **只有主密钥**放在凭据管理器。账号密码、会话、个人缓存都是 CFG 下的 `.enc` 文件（AES-256-GCM，见 §2.6 格式）。README.md:131 说“账号和登录状态加密存在……Windows 凭据管理器”，表述不精确。

### 3.5 Linux / macOS（源码运行）

- **没有安装包和发布流程**。只有：
  - `pip install ".[desktop,captcha]"` 后运行 `python -m jlu_toolkit.desktop`（有托盘）；
  - 或 `jlu-toolkit ui` / `superjlu ui`（CLI，`cli.py:226,282`）；
  - 或 `python start_local.py`。
- **CI 覆盖**：只在 ubuntu 和 windows 上跑测试，**没有 macOS**（`WF/tests.yml`）。
- **数据目录**：同样是 `~/.config/jlu-toolkit`，代码没有按操作系统分支，macOS 也**不用** `~/Library/Application Support`。
- **钥匙串**（**[仓库外]** keyring 25.7.0）：
  - **macOS**：`keyring/backends/macOS` 调 `api.set_generic_password(keychain, "jlu-toolkit", "storage-key", <base64>)`，写入登录钥匙串的“通用密码”，service = `jlu-toolkit`，account = `storage-key`。
  - **Linux Secret Service**：`SecretService.Keyring.set_password` 在默认 collection 创建 item。
    - attributes `{"service":"jlu-toolkit","username":"storage-key","application":"Python keyring library"}`
    - label `"Password for 'storage-key' on 'jlu-toolkit'"`
  - 也可能选中 KWallet 后端（`kwallet.py`），本报告未细看。
  - 无可用后端（如无桌面的 Linux、Termux）：会话以明文 `.json` 保存（chmod 600），**密码不保存**（`core.md` §4.1-4.2）。
- **原生 HTTPS**：`native_available()` 在 Linux/macOS 为假，只能用 Python `urllib` + OpenSSL。文档记录过热点环境下 TLS 握手超时的情况（`docs/offcampus-network.md:67`）。

## 4. 微信小程序（`wechat/`）

### 4.1 工程概况

- **AppID**：`touristappid`（游客/测试号，`WX/project.config.json`），`miniprogramRoot = miniprogram/`。**没有正式 AppID**，也没有审核或上架记录（`WX/README.md:10,37`；README.md:121）。
- **`WX/package.json`**：
  - `engines.node >=22`；README 写 Node 22.8+（`WX/README.md:52`）。
  - scripts：`test = node --test --test-isolation=none tests/*.test.js`；`check = node scripts/check.js`。
- **`MP/app.json`**：
  - 12 个页面（L2-15）。
  - window 标题 `SuperJLU`，背景 `#f5f8f7`。
  - tabBar 5 项：今日 / 课表 / 成绩 / 校园 / 我的，选中色 `#157a67`，图标在 `MP/assets/*.png`。
  - `lazyCodeLoading`；`sitemap.json` 禁止全部索引。
- **`MP/config.js`**（L4-10）：
  - `transport: 'browser'`（缺省）、`cloudEnv: ''`、`cloudService: ''`、`apiBase: ''`、`requestTimeout: 120000`。
  - 其它传输方式需要改源码重新编译，**运行时无法切换**。
- **`MP/app.js`**：
  - `onLaunch` 读 `superjlu.mode`，缺省 `'real'`（L6）。
  - hybrid 模式在没有 `superjlu.hybridConsent` 时不做网络检测（L16）。
  - `setMode` 写 `superjlu.mode`（L30）。
  - 浏览器来源（`connectionSource:'phone-browser'`）的快照点刷新时抛 `PHONE_BROWSER_REQUIRED`，引导回书签同步。

### 4.2 页面清单

| # | 页面 | 功能要点 |
|---|---|---|
| 1 | `pages/home/index`（Tab“今日”） | 今日课程、下一节；下拉刷新（`onPullDownRefresh` → `app.load`）。browser 模式下刷新会提示去浏览器同步 |
| 2 | `pages/schedule/index`（Tab“课表”） | 周视图 / 列表切换，翻周，“点击回到本周”，时间重叠提示，未取得校历时提示去「我的」设置第一周周一 |
| 3 | `pages/grades/index`（Tab“成绩”） | 勾选计算加权平均与绩点；模板“所有课程 / 保研参考 / 奖学金参考”；搜索和学期筛选；保存方案；CSV 导入（`wx.chooseMessageFile`，≤5 MB）与“返回教务成绩”；不及格按 55 分计入（wxml 文案） |
| 4 | `pages/campus/index`（Tab“校园”） | 跳到空教室 / 通知 / 培养方案 / 考试；6 个常用站点（`MP/data/links.js`：jwxt、pay、xsxk、ilearn、vpn、lib）**只复制网址**，因为小程序 web-view 需要业务域名 |
| 5 | `pages/profile/index`（Tab“我的”） | 模式（真实 / 示例 `demo()` L27）；第一周周一设置与重置（L15-20）；退出并清除（非浏览器模式先调 `/api/logout`，L32）；清本地缓存（L37）；复制诊断 JSON（L38）；入口到登录 / 浏览器同步 / 隐私 |
| 6 | `pages/exams/index` | 倒计时，显示/隐藏历史考试，地点和座位 |
| 7 | `pages/rooms/index` | 校区 / 日期 / 节次 / 教学楼 / 最少座位；demo 下结果是虚构的；**browser 模式下没有真实数据源** |
| 8 | `pages/plan/index` | 学分进度条、课组完成、方案课程筛选 |
| 9 | `pages/notices/index` | 来源选择（3 个：学院 csw/ccst 和 OA）加关键字；只取第一页；需要服务器能访问校园网 |
| 10 | `pages/login/index` | 仅非 browser 传输使用：账号密码 → 图形验证码 → 智慧吉大微信验证码（`WxCode`），或短信登录；同意隐私后写 `superjlu.consent` / `superjlu.hybridConsent`（L7,28-29） |
| 11 | `pages/privacy/index` | 隐私说明，可复制 |
| 12 | `pages/browser-sync/index` | 手机浏览器同步导入（§4.4） |

### 4.3 storage key 清单与数据格式（全部是 `wx.setStorageSync` 明文）

| key | 值类型与格式 | 写入点 | 读取点 | 是否被 `store.clear()` 清除 |
|---|---|---|---|---|
| `superjlu.mode` | `'real'` 或 `'demo'` | `MP/app.js:30` | `app.js:6` | 否 |
| `superjlu.consent` | `true` | `MP/pages/login/index.js:7,28` | `MP/services/direct.js:9,32`；`MP/services/api.js:46` | 否 |
| `superjlu.hybridConsent` | `true` | `login/index.js:7,29` | `app.js:16`；`api.js:47` | 否 |
| `superjlu.cache.real` | 快照对象（下面的 schema） | `MP/services/store.js:5`（`write('real', …)`） | `store.js:4` | 是（store.js:7） |
| `superjlu.cache.demo` | 理论上 `write('demo')` 会产生；`read('demo')` 永远返回内置 `data/demo.js`，从不读它 | `store.js:5` | — | 否 |
| `superjlu.monday.<mode>` | `'YYYY-MM-DD'`（周一） | `MP/pages/profile/index.js:18` | `MP/utils/academic.js:10` | 仅 `.real` |
| `superjlu.selection.<mode>` | `{ <gradeKey>: boolean }` | `MP/pages/grades/index.js:24` | `grades/index.js:9,68` | 仅 `.real` |
| `superjlu.schemes.<mode>` | `[{name(≤30 字), keys:[gradeKey…]}]`，最多 20 个 | `grades/index.js:40` | `grades/index.js:10` | 仅 `.real` |
| `superjlu.import.<mode>` | CSV 导入得到的成绩数组（每条结构同 grades） | `grades/index.js:57` | `grades/index.js:11,63` | 仅 `.real` |

- **快照 schema**（`MP/services/phone-sync.js:12-31`；空快照见 `store.js:2`：`{courses:[],grades:[],exams:[],calendar:{},periods:{},completion:null,updated:null}`）：
  - `courses[]`：`{name(≤160), teacher(≤300), location, weekday 1-7, start 1-20, end start-20, weeks:int[1-60] 去重}`（L12）。
  - `grades[]`：`{name, score(≤40), credit 0.01-100, term, nature, jw_point|null, point, numeric_score, point_source, key}`（L13）。`gradeKey` = `JSON.stringify([term, name, nature, n])`（n 是同名序号）。
  - `exams[]`：`{name, start 'YYYY-MM-DDTHH:MM', end, location, seat, kind, term}`（L14）。
  - `calendar`：`{term, start_date, first_monday(必须是周一), total_weeks 0-60, teaching_weeks 0-60}`（L15）。
  - `periods`：`{"1".."20": ["HH:MM","HH:MM"]}`，最多 20 节（L16）。
  - `completion`：`{plan, required, earned, groups:[{name, required, earned, …}] ≤200}`（L17）。
  - `plan_courses`：`{courses:[{name, code, credit, group, nature, term, status ∈ 已修|未通过|在修|未修}]}`（L18）。
  - `official_gpa`：`{items:[{label(≤80), value(≤40)}] ≤20}` 或 `null`（L30）。
  - `updated`（ISO 时间）、`module_updated{模块: ISO}`、`failures[]`（≤8）、`connectionSource:'phone-browser'`、`first_monday`。
- **wx storage 限制**（**[推断]**，来自平台常识）：单 key 1 MB，总量 10 MB。快照只存在一个 key 里，大成绩单有可能写失败；`apply` 用 try/catch 提示“本机保存失败”（`browser-sync/index.js:23`）。

### 4.4 剪贴板导入流程（手机浏览器书签同步，缺省方案）

1. 「我的」或首页进入 `pages/browser-sync`，有两个复制按钮：
   - `copySchool`（L5）复制 `https://iedu.jlu.edu.cn/jwapp/sys/wdkb/*default/index.do`；
   - `copyScript`（L6）复制 `MP/data/phone-bookmark.js` 导出的 `javascript:` 书签 URL（约 45 KB）。
2. 用户在 Safari（或安卓浏览器，未实测）新建名为“同步到 SuperJLU”的书签，把地址替换为该脚本；登录学校网站后打开课表页，点书签（`WX/README.md:17-25`）。
3. 书签脚本生成 `SUPERJLU-PHONE-1\n<JSON>` 并复制（§4.5）。
4. 回到小程序点“粘贴”：`wx.getClipboardData` → `phone-sync.parse(raw)`（L19-35）。校验项：
   - 长度 ≤1 MiB，且以 `SUPERJLU-PHONE-1\n` 开头；
   - JSON 中 `version===1`、`origin==='https://iedu.jlu.edu.cn'`、`data` 是对象；
   - `capturedAt` 在 [now−30 分钟, now+5 分钟] 内；
   - 每个 `module_updated[k]` 在 [capturedAt−30 分钟, capturedAt+1 分钟] 内；
   - 必须成功读到 courses；`failures` 只能是已知模块，≤8；各列表 ≤2000 条。
   通过后显示预览：课程 / 成绩 / 考试条数、学期、读取时间、失败模块。
5. 用户勾选“仅在本机保存”（checkbox value `'local'`，L4），点“导入”（L11-25）：
   - 再次检查 30 分钟时效；
   - `wx.showModal` 确认“将替换本机原有教务缓存及计算选择”；
   - 依次 `store.clear()` → `store.write('real', packet)` → `setMode('real')`；
   - **整体替换，不合并**（L18 注释：不同账号的数据不能混合）。
6. 可选“清除剪贴板”（L27）：把剪贴板覆盖为 `"SuperJLU 手机同步已完成"`。**不清除就会一直留在系统剪贴板**（README.md:120）。

### 4.5 书签脚本做了什么（`WX/phone-browser/sync.js`，75 行）

- **构建**：`WX/scripts/build-phone-bookmark.js`（13 行）读取 `MP/utils/academic.js` 和 `MP/services/school/data.js`（L5-6），与 `sync.js` 拼成一个 IIFE，再生成 `'javascript:'+encodeURIComponent(code)`，并转义 `!'()*`（L8-9）。输出两个文件：
  - `MP/data/phone-bookmark.js`（`module.exports="javascript:..."`，L10）；
  - `WX/artifacts/phone-bookmark.txt`（L11-12）。
- **运行限制**：只在 `location.origin === 'https://iedu.jlu.edu.cn'` 且 pathname 以 `/jwapp/sys/wdkb/` 开头时执行（L5-6），否则 alert 后退出。同一页面只能打开一个同步窗口（`#superjlu-phone-sync`，L9-10）。
- **读取方式**：
  - 应用集合 `wdkb`、`cjcx`、`studentWdksapApp`、`xsfacx`、`xywccx`（L18）。
  - 每个应用先用隐藏 iframe 打开其 `index.do`，走一次同站 SSO，10 秒超时（L30 `setTimeout(…,10000)`），从不提交表单（L26-27）。
  - 然后 `fetch(ORIGIN+'/jwapp/sys/'+app+'/'+relative, {method:'POST', credentials:'same-origin', cache:'no-store', referrer:index(app)})`（L44-46）。
  - 分页参数 `pageSize=200`、`pageNumber`，最多 20 页（L40,46,55）。单次响应 ≤2 MB（L48），累计 ≤2000 行（L53），每次请求 15 秒后 abort（L41 `setTimeout(()=>controller.abort(),15000)`）。
- **字段映射**：复用 `SchoolData.refresh`，即 `MP/services/school/data.js` 的 EMAP 端点与字段映射。课表读 `dqxnxq.do` / `cxxszhxqkb.do`（字段 `KCM, SKXQ, KSJC, JSJC, SKZC, SKJS, JASMC`）；成绩、考试、校历 `cxxljc.do`、节次 `jc.do`、官方绩点、培养方案、学业完成等见兄弟清单 `docs/rewrite/inventory/core.md` §2.2。
- **输出**：
  - 文本 `'SUPERJLU-PHONE-1\n' + JSON.stringify({version:1, origin:ORIGIN, capturedAt:data.updated, data})`（L66）。
  - 显示在 textarea 中，优先 `navigator.clipboard.writeText`，失败退回 `execCommand('copy')`（L71）。
- **安全边界**（L2、L65 注释）：不读 `document.cookie`，不收集凭据，不加载远程代码，不上传到任何服务器。
- **一致性检查**：`WX/tests/bookmark-build.test.js` 和 `wechat-tests.yml` 会重建书签，再用 `git diff --exit-code` 确认已提交的产物没有过期。

### 4.6 传输方式与后端 `server/`：功能、是否需要部署

| transport | 通道 | 需要部署？ | 依据 |
|---|---|---|---|
| `browser`（缺省） | 不发任何网络请求，数据来自书签剪贴板 | **不需要** | `MP/config.js:5`；`WX/docs/backend.md:3` |
| `direct` | 小程序内 `wx.request` 直接请求学校。`MP/services/school/http.js` 只允许 cas / iedu / oa / csw / ccst 这几个 host；内存 Cookie 罐；`redirect:'manual'`；20 秒超时；最多 10 跳 | 不需要，但学校域名要配进**request 合法域名**，且会碰到 `#E2140100001 / 非法的页面跳转` 校验 | `WX/README.md:39` |
| `hybrid` | 认证走 CloudRun 中继 `/api/cas/*`，教务查询在小程序端直连 | 需要微信云托管（CloudRun） | `WX/docs/backend.md:7-13` |
| `cloudrun` | 全部经 `wx.cloud.callContainer`，请求头 `X-WX-SERVICE` | 需要 CloudRun | `MP/services/api.js` |
| `http` | 自建 HTTPS 后端 `apiBase`；只有开发者工具里允许 loopback | 需要自建 HTTPS 后端 | `api.js` |

**小程序端协议实现**（非 browser 传输才用）：
- `MP/services/school/cas.js`：
  - 基址 `https://cas.jlu.edu.cn/tpass`，Cookie `last_select_type`。
  - 登录表单字段 `rsa`（TPASS 3DES `strEnc(user+pass+lt, "1", "2", "3")`）、`ul`、`pl`、`sl`、`lt`、`execution`、`_eventId`；验证码来自 `/code`。
  - 二次认证 `/recheckcode`（Cookie `recheck_djsendtime` / `recheck_mobile_error_info`），提交字段 `WxCode`。
  - 会话只在内存，2 小时。
- `MP/services/school/sms.js`：`/tpass/mobilecode`，`isPhone`（120 秒冷却）/ `isPhone2`；账号列表取 `ID_NUMBER` / `USER_NAME`；最终提交 `sl=1`，Cookie `is_mobile=true`。
- `MP/services/school/tpass.js` 加生成的 `des-tables.js`（`WX/scripts/build_tpass_constants.py`），测试向量 `WX/tests/tpass-vectors.json`。
- `MP/services/api.js`：`wx.login` → `/api/wechat/login`；同步任务每 1.5 秒轮询一次，最多 8 分钟。

**后端 `WX/server/app.py`（345 行，Python 标准库 HTTP 服务）**：

| 端点 | 行 | 说明 |
|---|---|---|
| `GET /health` | 159 | 健康检查（Dockerfile HEALTHCHECK） |
| `POST /api/wechat/login` | 161 | 用 code 调 `https://api.weixin.qq.com/sns/jscode2session`（L87）；仅在 `SUPERJLU_ALLOW_DEV_LOGIN=1` 时接受 `dev:` 前缀的 code；每 IP 每分钟 20 次（L113） |
| `POST /api/wechat/cloud-login` | 134-143 | 只信任 CloudRun 网关头：`x-wx-env == CBR_ENV_ID`、`x-wx-source`、`x-wx-appid == WECHAT_APP_ID`、`x-wx-openid`（≤128） |
| `POST /api/cas/request` / `close` / `clear` | 182-190 | hybrid 的 CAS 中继，由 `cas_transport.py` 实现 |
| `GET /api/data`、`GET /api/session`、`GET /api/refresh/status` | 193、195、171 | 读快照和状态 |
| `/api/login/start`（5 秒冷却）、`captcha`、`send_code`（60 秒）、`verify`（2 秒）、`cancel` | 200-217 | 服务端代登录（vendored `jwxt`） |
| `POST /api/refresh` | 220 | 60 秒限频，后台线程执行 `adapter.refresh()` |
| `/api/rooms`、`/api/rooms/buildings` | 232-234 | 空教室 |
| `/api/notices` | 242 | 通知 |
| `/api/grades/import` | 244 | base64 文件，≤5 MB |
| `/api/logout` | 246-253 | `shutil.rmtree` 删除该用户目录并吊销令牌 |

- **会话令牌**：`secrets.token_urlsafe(32)`（L120），有效期 7200 秒，最多 1000 个。
- **用户 ID**：`HMAC-SHA256(master_key, appid + ":" + openid)` 的 hex（L119）。
- **限制**：请求体 ≤7 MB（L297）。响应统一为 `{ok:true, …}` 或 `{ok:false, error, code}`。不写访问日志。
- **环境变量**（L37-40、333-342）：
  - `WECHAT_APP_ID`、`WECHAT_APP_SECRET`
  - `SUPERJLU_MASTER_KEY`（64 位 hex = 32 字节）
  - `SUPERJLU_DATA_DIR`（缺省 `.data`）
  - `SUPERJLU_HOST`（缺省 `127.0.0.1`）、`SUPERJLU_PORT`（缺省 `8787`）
  - `SUPERJLU_ALLOW_DEV_LOGIN`
  - `SUPERJLU_DIRECT_SCHOOL=1`：追加 `no_proxy=.jlu.edu.cn,api.weixin.qq.com,127.0.0.1,localhost`
  - `SUPERJLU_STARTUP_NETWORK_CHECK=1`：启动时运行 `network_probe.run()`
  - `CBR_ENV_ID`
  - `load_env()`（L31-40）会读取 `WX/server/.env`（utf-8-sig 编码，跳过 `#` 注释行），以 setdefault 方式写入环境变量。

**`WX/server/adapter.py`（260 行）**：在导入时 monkeypatch vendored 核心。
- `jwxt.config_dir` 和 `secure_store._config_dir` 改为 `<DATA_DIR>/<user>`。
- `secure_store._get_key = HMAC-SHA256(master_key, user)`，即每个用户一把派生密钥（L34-37,42-45）。
- `backend_name = "server-aesgcm"`。
- 每个用户的文件：
  - `academic.enc`：整份快照，`JLUT1` 格式，AAD `jlu-toolkit:academic`（L57-62,82-83,212）；
  - `session.enc`：CAS / 教务 Cookie；
  - `rooms_profile.json`：明文（L231）。
- **vendored 核心**：`WX/server/vendor/jlu_toolkit/`，固定在上游 `Runa-Asahi/SuperJLU@00f40f71a12e49f21830fd3a7a5b2df835a33152`（2026-10-16 取得，版本 `1.0.4`，`WX/server/vendor/UPSTREAM.json`）。
  - 它的 `secure_store.py` 与当前核心几乎相同：差异只有一句 docstring，以及缺少 `can_encrypt()`。
  - **因此 `JLUT1` 文件格式和 AAD 规则相同。**

**`WX/server/cas_transport.py`（202 行）**：
- 允许路径 `/tpass/login`、`/tpass/code`、`/tpass/mobilecode`、`/tpass/recheckcode`；`service` 参数只能指向 iedu。
- 入站 Cookie 白名单 `last_select_type`、`is_mobile`、`recheck_djsendtime`；出站只回传 `mobile_error_info`、`recheck_mobile_error_info`。
- 每用户最多 6 个流程，每个 ≤2 小时；每分钟 120 次。
- 冷却：短信 120 秒，verify 2 秒，recheck 60 秒。

**`WX/server/network_probe.py`（203 行）**：只做匿名连通性探针。
- `probe`：urllib，不走代理，不自动重定向，最多 5 跳；只允许跳到目标 host、cas 和 vpn；12 秒总时限（L96-133）。
- `tls_probe`：探测 cas / iedu / vpn。
- `browser_probe`：`curl_cffi` 的 `impersonate="chrome124"` 与普通 libcurl 对比 VPN 登录入口（L136-189）。
- 只输出白名单标题和布尔特征，不输出页面内容（L74-94）。

**部署**：
- `WX/Dockerfile`（11 行）：基础镜像 `python:3.12-slim`；ENV（L7）为 `PYTHONUNBUFFERED=1`、`SUPERJLU_HOST=0.0.0.0`、`SUPERJLU_PORT=8080`、`SUPERJLU_DATA_DIR=/app/.data`、`SUPERJLU_ALLOW_DEV_LOGIN=0`、`SUPERJLU_DIRECT_SCHOOL=1`、`SUPERJLU_STARTUP_NETWORK_CHECK=0`；以用户 `superjlu`（uid 10001）运行；`EXPOSE 8080`；HEALTHCHECK 每 30 秒请求 `http://127.0.0.1:8080/health`（L10）；`CMD python app.py`。镜像里**不含** `WECHAT_APP_ID`、`WECHAT_APP_SECRET`、`SUPERJLU_MASTER_KEY`，部署时需另行注入。
- 只能单实例：会话和限频都在内存里（`WX/docs/backend.md`）。
- 依赖 `WX/server/requirements.txt`：`cryptography>=42,<47`、`curl_cffi==0.16.3`。
- **结论**：
  - 缺省 browser 方案和 direct 方案**都不需要部署后端**。
  - 后端只服务 hybrid / cloudrun / http 三种试验传输。文档明说“当前没有已验证可用的云端 VPN 自动接入实现；请勿仅凭 `/health` 正常就认定教务已连通”（`WX/docs/backend.md:15,39`）。
  - 仓库没有部署脚本、IaC 或 CI 发布流程。

### 4.7 未加密缓存的具体位置

- **小程序本地**：上表 §4.3 的**全部** `superjlu.*` key 都是 `wx.setStorageSync` 明文，位于微信客户端为该 AppID 分配的本地存储（按微信用户隔离），由微信客户端管理。其中个人教务数据所在的 key：
  - `superjlu.cache.real`：课表、成绩、考试、校历、学业完成、培养方案、官方绩点全量快照；
  - `superjlu.import.<mode>`：导入的成绩单；
  - `superjlu.selection.<mode>`、`superjlu.schemes.<mode>`：勾选状态与方案，含课程名。
  README.md:120 和 `WX/README.md:70` 明确写了“本地缓存没有额外加密”。
- **系统剪贴板**：导入包 `SUPERJLU-PHONE-1…` 含全部上述数据，留在 iOS / Android 剪贴板里，直到用户点“清除剪贴板”或被别的内容覆盖。
- **Safari 页面**：同一份数据还停留在书签生成的 textarea 中，页面关闭后才消失。
- **书签本身**：只有代码，不含数据。
- **后端（若部署）**：`<DATA_DIR>/<user>/rooms_profile.json` 是明文。`academic.enc` 和 `session.enc` 加密，但密钥由服务端 master key 派生，服务器运营方可以解密。

## 5. CI 工作流（`.github/workflows/`，共 5 个）

| 工作流 | 触发 | runner | 做了什么 | secrets |
|---|---|---|---|---|
| `tests.yml` “Tests” | push 和 PR，`paths-ignore: wechat/**`（L3-9） | 矩阵 `ubuntu-latest`、`windows-latest` × Python `3.10`、`3.13`（L19-20），`fail-fast: false` | Node 20（L29）；`pip install ".[captcha]" pytest`（L30）；`pytest -q`（L32）；6 个 Node 脚本（L34-44）：`tests/js_grade_test.js`、`js_grade_import_test.js`、`js_network_test.js`、`js_schedule_edit_test.js`、`js_boot_periods_tdz_test.js`、`js_update_card_test.js`；最后把 `jlu_toolkit.ui_page.PAGE` 里的每个 `<script>` 抽成 `page{i}.js`，逐个 `node --check`（L45-49） | 无（只读权限） |
| `build-windows.yml` “Build SuperJLU.exe” | `workflow_dispatch` 和 `v*` 标签（L5-8） | `windows-latest`，Python 3.12 | `pip install ".[desktop,captcha]" pyinstaller pytest` → `pytest -q` → `python packaging/build_windows.py` → 检查 exe 存在并打印大小（L29-33，注释写“imports in frozen exe”，实际**没有运行 exe**）→ 生成 `SuperJLU.exe.sha256` → 上传 artifact `SuperJLU-windows` | 无 |
| `release-windows.yml` “Release Windows exe” | `v*` 标签和 `workflow_dispatch`（L5-8） | build：`windows-latest`，Python 3.12；release：`ubuntu-latest` | 与上一个相同的构建，另加“标签必须等于 `v${__version__}`”检查（L27-32）。release job 用 `softprops/action-gh-release@v2`，`body_path: .github/release-notes.md`，**只上传 `dist/SuperJLU.exe`**，不上传 `.sha256`（L69-71），`contents: write` | 只用隐式 `GITHUB_TOKEN` |
| `release-android.yml` “Release Android apk” | `v*` 标签；或 `workflow_dispatch`，输入 `signed: boolean`（L7-15） | `ubuntu-latest` | 详见下文 | `ANDROID_KEYSTORE_B64`、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD`（L83-86），以及 `GITHUB_TOKEN` |
| `wechat-tests.yml` “WeChat mini program” | 只有 `workflow_dispatch`（L5-6）；注释说 wechat/ “仅作为代码存档保留” | `ubuntu-latest`，Node 24，Python 3.12，工作目录 `wechat` | `npm run check` → `npm test` → 重建书签并 `git diff --exit-code -- miniprogram/data/phone-bookmark.js`（L29-32）→ `pip install -r server/requirements.txt` → `python -m unittest discover -s server -p 'test_*.py'`（L36） | 无 |

**`release-android.yml` 的步骤**：
1. 检查 `android/gradlew` 是否存在，不存在则以 notice 跳过（L29-37）。
2. `actions/setup-java@v5`：temurin 17，开 Gradle 缓存（L38-43）。
3. 用 runner 预装 SDK 中**最新版**的 `sdkmanager` 安装 `platform-tools`、`platforms;android-35`、`build-tools;35.0.0`（L44-49）。
4. Python 3.13，作为 Chaquopy buildPython（L50-53）。
5. 版本（L54-64）：
   - 从 `jlu_toolkit/__init__.py` 正则读出 `__version__`；如果是标签触发，要求 `v$v == GITHUB_REF_NAME`。
   - `JLU_VERSION_NAME=$v`，`JLU_VERSION_CODE=10000+GITHUB_RUN_NUMBER`，`APK_NAME=SuperJLU-$v.apk`。
6. 构建：
   - 未签名时 `./gradlew --no-daemon assembleDebug`，复制为 `dist/SuperJLU-debug.apk` 并生成 sha256（L65-73）。
   - 签名时 `./gradlew --no-daemon assembleRelease`（L74-79）。
7. 签名（L80-108）：
   1. 把 base64 keystore 解码到 `$RUNNER_TEMP/release.p12`。
   2. `zipalign -f -p 4`。
   3. `apksigner sign --v1-signing-enabled true --v2-signing-enabled true --v3-signing-enabled true --ks-type PKCS12 --ks-key-alias $ANDROID_KEY_ALIAS`。
   4. `verify --print-certs`，再 `verify -v --min-sdk-version 21`，逐项 grep v1/v2/v3 是否为 true。注释说明原因：部分 ROM 的安装器只认 v1。
   5. 删除 keystore 和 `.idsig`，生成 sha256。
8. 上传 artifact `SuperJLU-android`（`dist/*`）。
9. 标签触发时 release job 上传 `dist/SuperJLU-*.apk`，`fail_on_unmatched_files: true`（L115-137）。

**CI 观察**：
- 同一个 `v*` 标签会让 `build-windows.yml` 和 `release-windows.yml` **各构建一次 exe**，重复。
- 两个 release 工作流共用一个 Release，由 softprops 复用。
- 没有 Linux/macOS/iOS 构建，也没有 macOS 测试。
- 没有 Android instrumentation 测试。`testDebugUnitTest` 和 `lintDebug` **不在 CI 中**，只出现在文档要求的本地命令里（`docs/android-release.md:22`、`docs/browser-chooser-investigation.md:50`）。
- Python 根目录的 pytest 不收集 `wechat/server/test_app.py`（`WX/conftest.py`）。

## 6. 构建所需工具链版本

| 端 | 工具 | 版本 | 依据 |
|---|---|---|---|
| 核心 | Python | `>=3.10`（`pyproject.toml:8`）；CI 测 3.10 和 3.13。注意：HEAD 版 `uv.lock` L3 写的是 `requires-python = ">=3.9"`，与 pyproject 不一致，锁文件已过期 | `WF/tests.yml:20` |
| 核心 | 运行依赖 | `keyring>=24`、`cryptography>=41`、`openpyxl>=3.1`、`xlrd>=2.0`（`pyproject.toml:17-22`） | — |
| 核心 | extras | `mcp>=1.0`；`captcha = pillow>=9.0`；`ocr = pillow>=9.0, ddddocr`；`desktop = pystray>=0.19, pillow>=9.0`；`notify = plyer>=2.0`（L26-31） | — |
| 核心 | 构建后端 | `setuptools>=64`；版本号动态取 `jlu_toolkit.__version__`（= `"1.3.4"`） | `pyproject.toml:36-41` |
| 核心 | 锁文件（**HEAD 版本**，`git show HEAD:uv.lock`） | keyring 25.7.0；cryptography 47.0.0 / 50.0.2（锁文件中有两条记录，未核对各自对应的条件）；pillow 11.3.0 / 12.3.0 / 13.0.0；pystray 0.19.5；pywin32-ctypes 0.2.3；openpyxl 3.1.5；xlrd 2.0.2；ddddocr 1.5.6 / 1.6.1；mcp 2.3.0；plyer 2.1.0 | 工作区的 uv.lock 已被外部改动（§0），不作为依据 |
| 核心 | 本地启动 | `uv`（`启动SuperJLU.cmd:7-19`） | — |
| Windows | Python | 3.12（CI） | `WF/release-windows.yml:20` |
| Windows | PyInstaller | **未固定版本**（`pip install pyinstaller`） | `release-windows.yml:24` |
| Windows | 图标 | `assets/brand/superjlu.ico`（19,156 字节） | — |
| Android | JDK | 17（temurin） | `release-android.yml:41-42`；`app/build.gradle:17-19` |
| Android | Gradle | 8.11.1（wrapper） | `android/gradle/wrapper/gradle-wrapper.properties:3` |
| Android | AGP | 8.7.3 | `android/build.gradle:2` |
| Android | Chaquopy | 插件 16.1.0；内嵌 Python 3.13；构建机 Python 3.13 | `android/build.gradle:3`；`app/build.gradle:46` |
| Android | SDK | compile/target 35；build-tools 35.0.0；platform-tools | `release-android.yml:49` |
| Android | Gradle JVM | `-Xmx2g`；`android.useAndroidX=true`（项目实际不依赖 AndroidX 库） | `android/gradle.properties` |
| Android | 测试 | junit 4.13.2；robolectric 4.17 | `app/build.gradle:40-41` |
| Android | APK 内 Python 包 | cryptography 42.0.8（Chaquopy wheel）；pillow 11.0.0；openpyxl 3.x；xlrd 2.x | `app/build.gradle:50-55` |
| 小程序 | Node | `engines >=22`；README 写 22.8+；CI 用 24 | `WX/package.json`；`WX/README.md:52` |
| 小程序 | 微信开发者工具 | 未写版本；`touristappid` | `WX/project.config.json` |
| 小程序后端 | Python | 3.10+（README）；容器 `python:3.12-slim` | `WX/Dockerfile:1` |
| 小程序后端 | 依赖 | `cryptography>=42,<47`；`curl_cffi==0.16.3` | `WX/server/requirements.txt` |
| CI actions | — | `actions/checkout@v4`、`setup-python@v5`、`setup-node@v4`、`setup-java@v5`、`upload-artifact@v4`、`download-artifact@v4`、`softprops/action-gh-release@v2` | 各 workflow |

## 7. 文档中写到的已知问题、限制与 TODO

> 收集方法：对范围内全部文档 grep `待|尚未|暂不|未验证|不支持|TODO|试验|仍需|仍须|限制|已知|不保证|未实现|未做|不能替代|暂时|不代表|bug|实验`（命中 91 行，见 §11），再逐条人工归类。纯描述性的命中（例如“限制同一 Store 的并发批次”这类设计说明）不列入。代码中 `TODO|FIXME|XXX|HACK` 在平台范围内**没有命中**（唯一命中是书签 URL 编码文本和 EMAP 字段名 `XXXQ`）。

### 7.1 按文件列出

**`README.md`**
- L1-2：原作者 GitHub 账号受限，原仓库暂时无法访问；本仓库只保留官方 v1.3.4 源码并分发。
- L56：多数手机不支持锁屏小组件，替代方案是常驻通知（默认关闭）。
- L88：独立版不能覆盖原版，也不迁移原版数据；后续更新必须保持同一签名；应用内检查更新仍指向原仓库。
- L90-92：微信小程序为“实验版”。
- L115-121“目前的限制”共 5 条：
  1. 直连和云端是试验方式，没有后台自动同步。
  2. 手机浏览器模式没有实时空教室和通知。
  3. 成绩、考试未逐项真机验收，安卓浏览器未实测。
  4. 本地缓存不加密，剪贴板残留。
  5. 需要另行通过微信审核。
- L134：不支持研究生（另见 `.github/release-notes.md:11`）。
- L142-143：1.2.0 的“检查更新”有 bug，永远显示查不到新版。
- L145-146：部分国产系统小组件不刷新或时间不准，需要手动设置后台权限并在最近任务里加锁。
- L151-152：旧版“JLU Toolkit”包名不同，要先卸载。
- L159：Issues 链接仍指向不可访问的 `Runa-Asahi/SuperJLU`。

**`android/README.md`**（标题仍为“JLU Toolkit Android 原型”）
- L31-36“已知限制（原型）”：
  - 凭据明文：**已过时**，现在由 Keystore 接管。
  - 不含成绩、OA 提醒和后台任务：成绩和 OA **已有**；后台任务仍然没有。
  - 不支持 32 位：**仍然成立**。
  - 测试 `tests/test_android_bootstrap.py`。
- L11：直连教务不可达时只显示可关闭的提示；“连接检测不等于账号验证”。

**`docs/android-release.md`**
- L31-32：教务导出文件的 MIME 不准，文件选择器不按 MIME 过滤；扩展名和 5 MB 限制由网页和后端校验。
- L34-35：发布前仍需真机检查 XLSX/XLS/CSV 选择、取消重选、未登录导入、切换模板确认；JVM 测试不能替代厂商文件管理器验证。
- L49-50：需要真机验证 Chaquopy 的 Python → Java 桥、家庭 Wi-Fi 和流量下的真实登录同步、指定浏览器是否真正打开网址。
- L52-57：OPPO Find X8 Ultra / ColorOS 16 的历史问题（local.19 没有弹窗，local.20 列出全部应用）；“默认功能仍待真机验证”。
- L63：WinHTTP 12029 等校外真实会话仍须真机分别验证。
- L74：发布前仍需真机验证正式版与独立版同时安装，以及两套课表导出。

**`docs/TODO-browser-selection.md`**（整篇都是 TODO）
- L22：系统面板候选的完整性“尚未解决”（第 22 版）。
- L25-33：真机待验证项：候选来源、网址在所选浏览器中打开、保存语义、更换和清除、不改全局默认、OPPO 加一种其他系统的完整场景。
- L36：真机重启后偏好是否保留、跨系统表现，继续跟踪。
- L38-43：OEM 回退策略。

**`docs/browser-chooser-investigation.md`**
- L12：`MATCH_ALL` 不能绕过应用可见性或厂商限制，候选可能不全。
- L48：新增默认设置在进程重启后是否保留、其他系统的表现，仍需真机覆盖。

**`docs/academic-cache.md`**
- L17：重算后每 2 秒查询一次进度，最多等 2 分钟，超时就不再同步明细。
- L21：学业重算（`bysc.do` / `byscjd.do`）只用合成响应测试过，没有在真实账号上提交；维护者需要在校园网和 WebVPN 下分别验收。

**`docs/campus-service-handoff.md`**
- L32：校园缴费网站（`ip.jlu.edu.cn`）仍需独立账号登录，不支持 CAS 免登。
- L27：“经 WebVPN 打开”不代表程序验证过外部浏览器的 VPN 状态。
- L49：仍需用学校真实认证确认：教务、学在吉大、WebVPN 同浏览器、会话过期、手机默认浏览器回跳。
- L51：手机上的最终登录回跳仍需实机确认。

**`docs/offcampus-network.md`**
- L11、L73：OA 经应用内 VPN 的校外真实会话验收待完成（VPN 代理曾报 WinHTTP 12029）。
- L43：教务只支持校园网内直连，校外需要学校 VPN；不自动切换，由用户手动选择；学校要求二次认证时仍要输入验证码。
- L49：VPN 成功但教务未验证时，界面只给提示，不算登录成功。
- L67：电脑热点环境下，Python、Windows HTTPS、curl 的 TLS 都超时；只有应用内 WebVPN 能同步。
- L71：OA 刷新失败时保留缓存；`app_vpn_supported` 只在当前通道是应用内 WebVPN 且已有 VPN 会话时为真，与 `browser_vpn_supported` 不同。
- L97：最终占位版的结果“不代表 Android 真机端到端验收”。
- L101：发布前仍须在真机上分别验证家庭 Wi-Fi、流量、电脑热点、校园网。

**`docs/room-day-query.md`**
- L18：卡片上的“下节无空闲”不等于确认有课；没取得记录时显示“后续待查”。
- L48：多节时段查询的结果不能当作整栋楼各单节的完整库存。
- L66-76：维护者复测清单：全天预加载、直连和 VPN、多页、断网、缓存 5 分钟、窄屏、成绩批量勾选、正式版与独立版共存。
- L76：没有在真实学校网络上做耗时对比。

**`docs/notices-colleges-vpn.md`**
- L12-17“刻意未做 / 后续”：
  - 学院栏目页改版后需要重新对路径。
  - 拖拽排序：Android WebView 支持差。
  - WebVPN 自动隧道访问教务：**已过时**，现已实现应用内 WebVPN。
  - 小程序端。
- L10：“未实现 HTTP 代理隧道”：已过时。

**`docs/cli.md`**
- L230：吉大没有“学分绩点统计”接口；成绩接口没给单科绩点时，官方统计显示“暂不可用”；课组已获学分在教务不提供时“按成绩推算”。
- L285-298 路线图未完成项：
  - L293 `[~]` 官方绩点接口探测；
  - L295 `[ ]` 各学院绩点规则可配置；
  - L298 `[ ]` 命令行手动增删改课，以及**桌面托盘挂件**。
- L319：OA 通知“只读，实验性”。
- L335：“拟议 /api 形状……后端尚未实现”：已过时，`/api/oa/*` 已存在（ui.py:1388-1409）。
- L355：ilearn 的认证方式“待确认”。
- L361：认证列“待 sessions 注册表后续对齐”。
- L384：因为统一认证要求微信验证码，**不做**密码静默重登。
- L388：静默换票只支持 `jwxt`。
- L392：只有 App 前台约每 15 分钟保活一次，Python 端没有后台循环。
- L395：课表、成绩、考试 CSV，以及设置和 OA 缓存“暂保持原格式”（明文）。
- L423：Windows 一键版标注“测试中”。

**`wechat/README.md`**
- L1：实验版。
- L31-37 支持范围表：
  - 只有 iPhone Safari 的课表流程经过实机确认；
  - 成绩、考试等尚未实机验收；
  - 安卓浏览器书签未验证；
  - 浏览器模式没有空教室和通知；
  - 直连和云端“不保证可用”；
  - 未经微信审核。
- L39：小程序原生请求会遇到学校校验 `#E2140100001 / 非法的页面跳转`。
- L64：开发者工具编译和真机校验需要自行进行。
- L70：业务缓存不加密，剪贴板含个人数据。

**`wechat/docs/backend.md`**
- L1、L3：后端仅用于试验，部署成功不代表能通过学校校验。
- L15：CAS 在微信内可能返回网页授权页；没有已验证的云端 VPN 接入。
- L39：后端只用合成身份测试过，维护者需实际验证。

**`docs/releases/v1.3.4/`**
- `BUILD-NOTES.md:21`：独立版 APK 没有做真机登录、同步和安装复测。
- `BUILD-NOTES.md:31`：签名私钥不公开，后续更新必须沿用。
- `BUILD-NOTES.md:39`：官方签名发布流程因缺少原作者密钥而失败。
- `README.md:24`：应用内检查更新仍指向原仓库。

**`SECURITY.md`**
- 只要求通过 GitHub 私密漏洞报告提交（L3）。原仓库不可访问，这个渠道在哪个仓库生效，文档没有说明（**[推断]**）。

### 7.2 文档与代码冲突表（一律以代码为准）

共 16 行：第 1–14 行是文档与代码冲突；第 15–16 行是代码自身的注释或步骤名与行为不符。

| # | 文档说法 | 代码事实 |
|---|---|---|
| 1 | `android/README.md:8-9`：设置 `JLU_TOOLKIT_NO_KEYRING=1`，使用 127.0.0.1 随机端口；L33：凭据明文 | `jlu_android.py:1-9,17,39-42`：不再设置 NO_KEYRING，使用 Keystore；优先端口 18765 |
| 2 | `docs/offcampus-network.md:18`：“Android 界面 `127.0.0.1:随机端口`” | 同上，固定 18765，失败才用随机端口 |
| 3 | `android/README.md:26`、`docs/android-release.md:14-15`：versionName / versionCode 缺省 `0.0.0-dev` / `1` | `app/build.gradle:13-14`：versionName `"1.2.7"` / versionCode `"10000"` |
| 4 | `docs/android-release.md:15`：versionCode = run number | `release-android.yml:63`：`10000 + run number` |
| 5 | `docs/android-release.md:17`：CI 使用 `android-actions/setup-android` | `release-android.yml:44-49`：使用 runner 预装的 `sdkmanager` |
| 6 | `TODO-browser-selection.md:3,8,10,42`、`android-release.md:40-41,57`、`offcampus-network.md:87`：第 25 版去掉“每次询问”，旧 ask 偏好迁移为跟随系统 | `BrowserPicker.java:68-74,287-289`：设置列表**顶部提供**“每次询问”，`open()` 照常执行 ask 模式；测试 `settingsOfferAskEveryTimeAndSaveIt`（`BrowserPickerTest.java:448`）。commit b07fcd5（2026-10-22）在 332c6ce 之后又加回了这个选项 |
| 7 | `offcampus-network.md:79`：`BROWSER_SETTINGS_ENABLED` 关闭，卡片下线 | `MainActivity.java:50` 为 `true`；`ui_page.py:1247` 卡片存在 |
| 8 | `README.md:49-52`：两个小组件；“今日课程”显示“课程名、时间、节次、教室，以及今天还剩几节” | Manifest 有**三个** provider（含 NextWidget 2×1，`MF:62-73`）；`todayViews` 只填两行文本（`WidgetUpdater.java:120-127`），内容来自 `notifyText`（`WidgetSchedule.java:163-171`）：标题是课程名，副标题是“上课中”或“今天/明天/周X HH:MM”加“ · 教室”。**不显示节次，也不显示今天还剩几节**；本周小组件按行列出“今天 HH:MM 课名 · 教室” |
| 9 | `README.md:155`：每个安装包旁都有 `.sha256` | `release-windows.yml:69-71`、`release-android.yml:135-136` 只上传 exe 和 apk；sha256 只在 artifact 里，Aohpup 版放在 `docs/releases/v1.3.4/` |
| 10 | `README.md:131`：账号和登录状态加密存在 Windows 凭据管理器 / Android Keystore | 凭据管理器和 Keystore 里只有主密钥或包裹密钥，数据在 `.enc` 文件中；课表、成绩、考试 CSV 是明文（`docs/cli.md:395`） |
| 11 | `docs/cli.md:248`：普通 CLI / Web UI 仍支持 Python 3.9 | `pyproject.toml:8`：`requires-python >=3.10` |
| 12 | `docs/notices-colleges-vpn.md:10,16`：未实现 VPN 隧道 | 已有应用内 WebVPN（`/api/vpn/login/*`，`network-route.json`） |
| 13 | `docs/cli.md:335`：OA `/api` 后端尚未实现 | `ui.py:1382-1409` 已实现 `/api/oa/*` |
| 14 | `android/README.md:34`：不含成绩 | 共享 Web UI，成绩完整可用 |
| 15 | `jlu_android.py:1` docstring：“随机端口” | 同文件 L17、L37-42 |
| 16 | `build-windows.yml:29` 步骤名 “Smoke test (imports in frozen exe)” | 只检查文件存在并打印大小，没有运行 exe |

### 7.3 阅读代码时发现的平台层问题（非文档所列，供重写规避）

1. **`WidgetReceiver` 的 exported=true 且没有权限保护**（`MF:74`）：任意应用都可以发显式广播触发 `updateAll`。后果仅是多刷新一次，但重写时应设为 `exported=false` 或加权限；系统广播不需要 exported。
2. **快照版本号 `"v":1` 不被校验**（`WidgetSchedule.java:32-68`）。
3. **本地端口与同机应用**：127.0.0.1:18765 对同机任何应用可达，只靠令牌防护（`ui.py:64-67` 注释）。令牌长期不变（Cookie Max-Age 一年），且 `?t=` 会出现在桌面浏览器的地址历史里（服务端随后 302 去掉）。
4. **Windows 下 chmod 600 无效**：`ui_token` 和明文回退文件依赖用户目录的 ACL（**[推断]**）。
5. **两个 Windows 工作流在同一标签上重复构建**（§5）。
6. **`superjlu` 命令名与 exe 行为不同**：`pyproject.toml:34` 指向 CLI，不是托盘。
7. **小组件快照只在 WebView 渲染时推送**：用户长期不打开 App，课表内容就不会更新（§2.8）。
8. **UI 页面层的缺陷**（课表单元格缺 `data-d` / `data-p` 导致双击加课失效、`#noc` 重复等）见 `docs/rewrite/inventory/ui.md` §6（B1、B9 等）和 `docs/rewrite/inventory/core.md` §11，本报告不重复。

## 8. 老用户数据迁移需要兼容的标识

### 8.0 先说结论：能否原地升级由三件事决定

1. **签名证书**
   - 官方 `cn.superjlu.app` 的签名私钥（PKCS12，文档写别名 `jlu-toolkit`）只在原作者的 GitHub secrets 里。本仓库没有，官方签名流程已经因此失败（`BUILD-NOTES.md:39`）。
   - Aohpup 版 `cn.superjlu.app.aohpup` 用另一张证书（SHA-256 `6ddbf477…7076`），私钥由分发者私人保管（`BUILD-NOTES.md:19,31`）。
   - **拿不到对应私钥，新应用就不能以同包名覆盖安装**。也就读不到旧包的私有目录和 Keystore 别名 `jlu-toolkit-storage`。
2. **versionCode 下限**：覆盖安装要求新版本号更大。
   - 官方版是 `10000 + GITHUB_RUN_NUMBER`，具体值未知，取决于原仓库的运行次数。
   - Aohpup 版是 `2000134`。
   - 新应用的 versionCode 必须大于对应包已发布的最大值。
3. **`allowBackup="false"`**（`MF:51`）：系统备份和 adb backup 都拿不到数据，**没有任何自动导出路径**。
   - 手工能带走的只有两样：
     - 课表修改：“导出备份” `superjlu-schedule-edits.json`。`ui.py:1451`；Android 上显示在 `#kb-backup-text` 文本框里，可以复制（`ui_page.py:763`）。
     - 课表 ICS：`jlu-schedule.ics`。
   - 其余本地数据（绩点方案、界面偏好、空教室收藏、OA 订阅、多账号）都**没有导出功能**。

**分端结论**：

| 端 | 结论 |
|---|---|
| Android | 若不能复用签名，只能做成新包，用户重新登录，从学校重新同步。若能拿到原签名，则必须完整兼容下面 8.2 的文件格式与 Keystore 别名 |
| 桌面（Win/Linux/macOS） | 没有签名或包名约束：新应用只要读同一个 CFG 目录、同一个钥匙串条目、同一种 `JLUT1` 格式，就能无缝接管。这是**唯一可以零损失迁移的端** |
| 微信小程序 | storage 按 AppID 隔离。当前只有 `touristappid`，没有正式发布，现实中没有需要迁移的小程序老用户（**[推断]**）。若今后用正式 AppID 发布，`superjlu.*` 键名才需要保持 |

### 8.1 Android 标识

| 类别 | 标识 | 依据 | 改动后果 |
|---|---|---|---|
| applicationId | `cn.superjlu.app`（官方）、`cn.superjlu.app.aohpup`（独立版）、`cn.superjlu.app.local`（本地测试） | `app/build.gradle:10`；init.gradle:4；`docs/android-release.md:70` | 换了就是另一个应用 |
| 历史 applicationId | `io.github.runaasahi.jlutoolkit`（2026-10-15 之前的原型） | commit 521636d | README 要求先卸载，不兼容 |
| namespace / Java 包 | `cn.superjlu.app`；Python 硬编码 `jclass("cn.superjlu.app.NetworkStatus")`（`netstatus.py:22`）、`jclass("cn.superjlu.app.SchoolHttp")`（`network.py:108`） | — | 改包名必须同步改 Python |
| 启动 Activity | `cn.superjlu.app.MainActivity`（LAUNCHER） | `MF:52-61` | 改类名会让桌面快捷方式失效，需要 activity-alias（**[推断]**） |
| 小组件 provider | `cn.superjlu.app.TodayWidget`、`.WeekWidget`、`.NextWidget` | `MF:62-73` | 桌面按 ComponentName 绑定，改名后已放置的小组件失效（**[推断]**） |
| 广播 action | `cn.superjlu.app.WIDGET_TICK`（独立版也用这个字面值） | `WidgetUpdater.java:24` | — |
| Provider authority | `<applicationId>.exports`，例如 `cn.superjlu.app.exports`、`cn.superjlu.app.aohpup.exports` | `MF:86` | 与已安装的其它包冲突则装不上 |
| 通知 | channel `next_class`（名称“下一节课”）、notify id `4201` | `WidgetUpdater.java:25-26` | 新 channel id 会让用户对旧 channel 的设置失效 |
| PendingIntent / 请求码 | 打开 App 1；tick 2；通知权限 42；文件选择 1001 | `WidgetUpdater.java:111,182`；`MainActivity.java:473`；`TranscriptChromeClient` | 改 tick 请求码会留下孤儿闹钟（**[推断]**） |
| SharedPreferences | `superjlu_widget`：`schedule_json`（String）、`lock_notify`（boolean，缺省 false） | `WidgetUpdater.java:21-23` | — |
| SharedPreferences | `browser-preferences-v1`：`mode` ∈ `ask/system/app`（缺省 `system`）、`package` | `BrowserPicker.java:38-40,55` | — |
| SharedPreferences（旧） | `external-browser`：`selected`、`selected_component`、`selected_package`，被忽略 | `BrowserPickerTest.java:95-111` | 可以不读 |
| Keystore | AndroidKeyStore 别名 `jlu-toolkit-storage`，AES-256-GCM，不要求用户认证 | `secure_store.py:78,96-138` | — |
| 包裹密钥文件 | `files/config/jlu-toolkit/storage-key.wrapped`，格式 `JLUK1` | `secure_store.py:79-80,153-178` | — |
| 数据根 | `files/config/jlu-toolkit/`（由 `XDG_CONFIG_HOME=<filesDir>/config` 推出）；UI 数据在 `…/data/` | `jlu_android.py:32` | — |
| 缓存 | `cache/exports/jlu-schedule.ics` | `MainActivity.java:280-303` | 临时文件，无需迁移 |
| WebView 存储 | origin `http://127.0.0.1:18765` 下的 localStorage：`jlu-theme`、`jlu-grade-pinned`、`jlu-grade-policy-v1`、`jlu-room-favorites`、`jlu-room-view`、`jlu-update-auto`、`jlu-update-seen`、`superjlu.room.campus`（最后一个**不以 `jlu-` 开头，不会同步到 `ui_prefs.json`**）；Cookie `superjlu_t` | `ui_page.py` 全文 grep；`ui_prefs.py` | 端口一变，localStorage 就丢；`jlu-*` 在 `ui_prefs.json` 里有副本 |
| UA 标记 | `SuperJLU-Android`（服务端和页面都靠它判断原生环境） | `MainActivity.java:92`；`ui.py:1237`；`ui_page.py:763,830` | — |
| 内部 scheme | `superjlu://browser-settings`（只在 WebView 内拦截，Manifest 没有声明） | `MainActivity.java:486` | — |
| 版本 | versionName `1.3.4` / `1.3.4-aohpup.1`；versionCode `10000+N` / `2000134` | §2.1 | 新版本号必须更大 |
| 签名 | 官方：别名 `jlu-toolkit`，RSA 4096，PKCS12，指纹不在仓库中；独立版 SHA-256 `6ddbf4776139633b947260c2ce9f0d75f2a13ac6d55ea8577963d36b363e7076` | `docs/android-release.md:18`；`BUILD-NOTES.md:19` | — |

### 8.2 核心 / 桌面标识（Win/Linux/macOS 与 Android 共用的格式）

| 类别 | 标识 | 依据 |
|---|---|---|
| 配置根目录 | `$XDG_CONFIG_HOME/jlu-toolkit`，缺省 `~/.config/jlu-toolkit`（Windows 为 `%USERPROFILE%\.config\jlu-toolkit`）；数据子目录 `data/` | `jwxt.py:147-150`；`ui.py:54-57` |
| 钥匙串条目 | service `jlu-toolkit`，username `storage-key`，值为 base64(32 字节)；Windows TargetName 为 `jlu-toolkit`，或复合名 `storage-key@jlu-toolkit`，blob 为 UTF-16；macOS 通用密码 service/account；Linux Secret Service 属性 `service` / `username` / `application="Python keyring library"` | `secure_store.py:22-23`；§3.4、§3.5 **[仓库外]** |
| 加密文件格式 | `<name>.enc` = `"JLUT1"` + nonce(12) + AES-256-GCM(ciphertext‖tag16)，AAD = `"jlu-toolkit:"+name`（UTF-8）；明文是 `json.dumps(obj, ensure_ascii=False)` 的 UTF-8 | `secure_store.py:24,237-314` |
| 明文回退 | `<name>.json`（indent=2，chmod 600）；下次能加密时透明迁移成 `.enc` 并删除明文 | 同上 |
| SecretFile 逻辑名 | CFG 下：`credentials`、`session`、`session-pay` / `session-xsxk` / `session-ilearn` / `session-vpn` / `session-lib` / `session-cas`（实际只写 cas 和 vpn）；data 下：`official_gpa`、`completion`、`plan_courses` | `jwxt.py:153-158`；`sessions.py:77-81`；`secure_store.py:320` |
| 带版本号的明文 JSON | `network-route.json` `{"version":2,"mode":…}`（兼容旧值 `auto`）；`data/schedule_overlay.json` `{"version":2,"terms":{…}}`（兼容 v1 `{"version":1,"ops":[…]}`）；OA / 学院详情缓存 `DETAIL_VERSION = 2`；文件名带版本的 `plan_profile2.json`、`room_fields2.json` | `webvpn.py:20-45`；`overlay.py:12-30`；`oa.py:558`；`college.py:27` |
| 其它明文（CFG 根下） | `session_status.json`、`sessions_status.json`、`browser-handoff.json`、`network-route.json`、`ui_token`、`desktop.json`、`desktop.log` | `jwxt.py:267-268`；`sessions.py:126`；`ui.py:83-84` |
| 其它明文（CFG/data 下，`ui.data_dir()`） | `cache_meta.json`、`settings.json`、`ui_prefs.json`（只存 `jlu-` 前缀键；key ≤64 字符、value ≤2048、≤32 个、总计 ≤16 KB）、`schedule.csv` / `grades.csv` / `exams.csv`（UTF-8-BOM）、`calendar.json`、`periods.json`、`schedule_meta.json`、`schedule_adjustments.json`、`schedule_overlay.json` / `.undo.json`、`schemes.json`、`scheme_rules.json`、`imported_grades.json`、`academic_meta.json`、`bootstrap_done`、空教室与 OA / 学院各缓存。完整 schema 见 `core.md` §4.5-4.7、`ui.md` §1.10 | `ui.py:54-57`；`ui_prefs.py:15`；`secure_store.py:321` |
| 本地服务 | 端口 8765（桌面）/ 18765（Android）；Cookie `superjlu_t`；请求头 `X-SuperJLU-Token`；URL 参数 `?t=`；令牌文件 `CFG/ui_token`（正则 `^[A-Za-z0-9_-]{32,128}$`）；Server 头 `SuperJLU-UI`（新）/ `JLUToolkitUI`（旧） | `ui.py:68-110,1187`；`desktop.py:25,112` |
| 桌面单实例 | `CFG/desktop.json` `{"port","pid"}`；日志 `CFG/desktop.log` | `desktop.py:28-33` |
| 导出文件 | `superjlu-schedule-edits.json`（课表修改备份）、`jlu-schedule.ics` | `ui.py:1451,1461` |
| 环境变量 | `XDG_CONFIG_HOME`、`HOME`、`JLU_TOOLKIT_NO_KEYRING`、`JLU_TOOLKIT_QUIET_STORE`、`SUPERJLU_APP_VERSION` | `secure_store.py:30,47`；`jlu_android.py:29-33` |
| 产品名 | exe `SuperJLU.exe`；托盘名 `SuperJLU`；Python 包 `jlu-toolkit`；CLI `jlu-toolkit` / `superjlu` / `jlu-toolkit-mcp`；旧名“JLU Toolkit” | `pyproject.toml:2,33-35` |
| 更新源 | `https://api.github.com/repos/Runa-Asahi/SuperJLU/releases/latest`，退回页面 `https://github.com/Runa-Asahi/SuperJLU/releases/latest`，只信任该仓库 releases 下的链接；结果缓存 6 小时，失败后 30 分钟不重试 | `update_check.py:30-35,52-54` |

### 8.3 微信小程序标识

| 类别 | 标识 |
|---|---|
| AppID | `touristappid`（占位，`WX/project.config.json`） |
| storage key | `superjlu.mode`、`superjlu.consent`、`superjlu.hybridConsent`、`superjlu.cache.real`（`.demo`）、`superjlu.monday.<mode>`、`superjlu.selection.<mode>`、`superjlu.schemes.<mode>`、`superjlu.import.<mode>`，格式见 §4.3 |
| 剪贴板包 | 前缀 `SUPERJLU-PHONE-1\n`；JSON `version: 1`；`origin: "https://iedu.jlu.edu.cn"`；`capturedAt`；`data{…}`；快照 `connectionSource: "phone-browser"` |
| 书签 | 名称“同步到 SuperJLU”；页面 DOM id `superjlu-phone-sync` |
| 成绩 key | `JSON.stringify([term, name, nature, n])`，被 `selection` / `schemes` 引用。改变算法会让已保存的勾选和方案失效 |
| 后端用户目录 | `<SUPERJLU_DATA_DIR>/<hex HMAC-SHA256(master_key, appid+":"+openid)>/`，内有 `academic.enc`（AAD `jlu-toolkit:academic`）、`session.enc`、`rooms_profile.json`；文件密钥 = `HMAC-SHA256(master_key, user)`。更换 master key 或 AppID，所有用户数据都无法再定位或解密 |

## 9. 放弃的备选方案及原因

| 备选 | 放弃原因 |
|---|---|
| 构建 APK / exe 后反编译核对（apktool、pyinstxtractor） | 任务要求只读、不改仓库，构建会在仓库内生成 `build/` 和 `dist/`。已发布的二进制需要联网下载，违反“不访问网络”。改为从源码和 CI 推导，二进制层的结论标为未验证 |
| 运行 `./gradlew testDebugUnitTest` / `pytest` / `npm test` 取得测试结果 | 会写 `.gradle/`、`build/`、`.pytest_cache`，Gradle 和 Robolectric 首次运行还要联网下载依赖。另外，工作区已经被并行会话改动过（§0），再写入会让归因更混乱 |
| 在真机或模拟器上观察小组件刷新、国产 ROM 行为 | 本环境没有设备，且属于对外可见的操作。ROM 分析因此分成 [代码] 和 [推断] 两层 |
| 访问 GitHub 查原仓库 Release、签名指纹、Actions 记录 | 违反“不访问网络”。官方签名证书指纹因此缺失（§12） |
| 用 `pip download` 或网上文档确认 keyring 后端行为 | 违反离线约束。改为读本机 uv 缓存中现成的 keyring 25.7.0 源码（`~/.cache/uv/archive-v0/qj1O4UvYTmQ4j59yO3hij/keyring/`），并标注 [仓库外] |
| 把核心存储的全部 schema 写进本报告 | 与兄弟清单 `core.md` §4、`ui.md` §1.10 重复，重复维护容易产生分歧。本报告只列迁移需要的标识，schema 引用该文件 |
| 以文档为准描述行为 | 发现 14 处文档与代码冲突，另有 2 处代码内注释或步骤名与行为不符（§7.2），以文档为准会误导重写 |
| 使用工作区的 `uv.lock` 版本 | 该文件在盘点期间被外部改写；改用 `git show HEAD:uv.lock` |

## 10. 改动清单

- **仓库**：零改动。本会话只执行只读命令：`nl`、`sed -n`、`grep`、`ls`、`wc`、`stat`、`git log`、`git show`、`git diff --stat`、`git status`、`git rev-parse`、`git remote -v`，没有任何写入或网络命令。
- **工作区现状**：`M uv.lock`，以及新出现的 `.venv/`、`.pytest_cache/`、`jlu_toolkit.egg-info/`、`android/.gradle/`。转录审计显示本会话没有执行任何会产生它们的命令（§0、§11-(8)），已保留未动。
- **新建文件**：只有本报告 `docs/rewrite/inventory/platforms.md`。
- **未改动兄弟文件**：同目录的 `core.md`、`ui.md`、`parts/`、`tools/`、`_notes.md` 来自其它盘点任务，只读引用。

## 11. 真实验证输出

全部是本会话实际执行的只读命令，输出原样摘录（为排版去掉了部分空行）。

**(1) 代码基线**：`git status --short; git rev-parse HEAD; git rev-parse 'v1.3.4^{commit}'; git diff --stat v1.3.4..HEAD | tail -1`
```
 M uv.lock
41bf926c060b6759d44362d2cf9d4ae9045858c2
3ac6e7d82a0e8348b752979fc4b78c91b5963304
 6 files changed, 81 insertions(+), 5 deletions(-)
```
- `git diff --stat v1.3.4..HEAD` 改动的 6 个文件：`README.md`（13 行）、`docs/releases/v1.3.4/BUILD-NOTES.md`（+39）、`docs/releases/v1.3.4/README.md`（+24）、两个 `.sha256`、`android-independent.init.gradle`（+8）。**没有代码文件。**
- `git remote -v` 输出 `origin https://github.com/Aohpup/SuperJLU.git`。
- `git tag` 只有 `v1.3.4`。`git rev-list --count HEAD` = 341。`git ls-files | wc -l` = 428。
- `git cat-file -s HEAD:uv.lock` → `511136`；`wc -c < uv.lock` → `383613`；`git show HEAD:uv.lock | grep -n requires-python` → `3:requires-python = ">=3.9"`。
- mtime（`stat -f '%Sm %N' -t '%H:%M:%S'`）：`22:07:42 README.md`、`22:11:19 .venv`、`22:11:21 jlu_toolkit.egg-info`、`22:11:31 uv.lock`、`22:13:28 .pytest_cache`、`22:16:23 android/.gradle`。
- 工作区 `uv.lock` 的改动：`git diff --stat` 显示 `uv.lock | 813 ++++++----------------------------------------------------`，`1 file changed, 65 insertions(+), 748 deletions(-)`。不是本会话所为（§0）。

**(2) “没有后台组件”的否定性证据**：
```
$ git log --oneline -S WorkManager | wc -l
       0
$ grep -rn -E "WorkManager|JobScheduler|FOREGROUND_SERVICE|SCHEDULE_EXACT_ALARM|RTC_WAKEUP|setExact" android/app/src | wc -l
       0
$ grep -c "<service" android/app/src/main/AndroidManifest.xml
0
```

**(3) Android 原生代码规模**：`wc -l android/app/src/main/java/cn/superjlu/app/*.java android/app/src/main/python/jlu_android.py | tail -1` → `1844 total`。测试 Java：`wc -l .../src/test/.../*.java | tail -1` → `1058 total`。

**(4) vendored 后端的 secure_store 与当前核心的差异**：`diff jlu_toolkit/secure_store.py wechat/server/vendor/jlu_toolkit/secure_store.py | grep -c '^[<>]'` → `8`。差异内容：第 7 行 docstring 措辞；当前版多出 `can_encrypt()`（L218-222）；末尾一个空行。加密格式相关代码完全一致。

**(5) keyring 后端来源**（仓库外，本机 uv 缓存）：`~/.cache/uv/archive-v0/qj1O4UvYTmQ4j59yO3hij/keyring-25.7.0.dist-info/METADATA:3: Version: 25.7.0`。`Windows.py` 关键行：
```
    def _compound_name(username, service):
        return f'{username}@{service}'
    ...
        credential = dict(
            Type=win32cred.CRED_TYPE_GENERIC,
            TargetName=target,
            UserName=username,
            CredentialBlob=password,
            Comment="Stored using python-keyring",
            Persist=self.persist,
        )
```
- 缺省 Persist：`return getattr(keyring, '_persist', win32cred.CRED_PERSIST_ENTERPRISE)`。
- blob 解码：先 `cred.decode('utf-16')`，失败再试 UTF-8，并警告“this library only writes credentials in UTF-16”。
- `SecretService.py:31`：`appid = 'Python keyring library'`；L90：`label = f"Password for '{username}' on '{service}'"`。

**(6) 本报告“文件:行号”引用自检**：脚本从报告正文（不含本节）提取形如 `<文件>:<行>` 的引用，展开缩写（`J/ AT/ RES/ MP/ WX/ WF/ MF`），在 `git ls-files` 中定位文件，并检查最大行号不超过文件行数。
```
{ n: 225, files: 57, cnt: { ok: 222, missing: 3 },
  bad: [ 'notes.md:11 missing', 'NOTES.md:14,26 missing', 'init.gradle:4 missing' ] }
```
3 个 “missing” 是正则把带前缀的路径截断造成的误报，已人工核对：
- `.github/release-notes.md` 有 11 行，L11 是研究生说明；
- `docs/releases/v1.3.4/BUILD-NOTES.md` 有 39 行；
- `android-independent.init.gradle` 有 8 行，L4 是 applicationId。

**结论：可解析的引用全部落在实际行数之内。** 局限：
- 只验证“文件存在、行号不越界”，不验证行内容。行内容靠取证时的 `nl -ba` 输出保证。
- 写在小标题下的裸 `Lnn`（例如 §2.4 中的“L71-124”）不在自检范围内。

**(7) “所有已知问题”覆盖自检**：
- 命令：
  ```
  grep -n -E "待|尚未|暂不|未验证|不支持|TODO|试验|仍需|仍须|限制|已知|不保证|未实现|未做|不能替代|未进行|没有进行|暂时|不代表|bug|实验" README.md SECURITY.md android/README.md docs/*.md docs/releases/v1.3.4/*.md wechat/README.md wechat/docs/backend.md .github/release-notes.md
  ```
  共 **91** 行命中。
- 脚本按 §7 各小标题下的 `Lnn` 和全文的 `文件:行` 计算覆盖：**68 / 91** 行已在报告中引用。
- 未引用的 23 行已逐条人工判定为不属于问题/限制/TODO：android/README.md:22、README.md:67、README.md:168、docs/browser-chooser-investigation.md:7、docs/browser-chooser-investigation.md:13、docs/browser-chooser-investigation.md:21、docs/browser-chooser-investigation.md:36、docs/campus-service-handoff.md:12、docs/campus-service-handoff.md:17、docs/campus-service-handoff.md:44、docs/android-release.md:3、docs/android-release.md:7、docs/android-release.md:10、docs/android-release.md:39、docs/android-release.md:42、docs/room-day-query.md:11、docs/room-day-query.md:36、docs/room-day-query.md:59、docs/room-day-query.md:64、docs/offcampus-network.md:89、docs/cli.md:135、docs/cli.md:158、docs/TODO-browser-selection.md:12。分为四类：
  - 关键字误命中，例如 “debug” 里的 “bug”、“实验室”、“限制并发”；
  - 设计描述，例如 MATCH 标志、偏好文件内容；
  - 历史验证记录，例如“580 项 pytest 通过”；
  - 仅含文档链接的行。
- 代码中 `TODO|FIXME|XXX|HACK`：在 `android/app/src`、`wechat/miniprogram`、`wechat/server/*.py`、`wechat/phone-browser`、`wechat/scripts`、`packaging`、`start_local.py`、`.github` 范围内，只命中书签 URL 编码文本和字段名 `XXXQ`，**没有真正的 TODO 注释**。

**(8) 本会话转录审计**（证明工作区改动不是本会话所为）：解析 `<会话转录>` 中全部 assistant 的 tool_use：
```
{ toolUses: 917, byName: { REPL: 218, Bash: 458, Poll: 214, Write: 20, Read: 7 } }
{ bashCount: 458, offenders: 0, list: [] }
```
- offenders 的判定：把每条 Bash 命令按 `&&`、`;`、`||`、换行拆成段，统计以 `uv`、`pytest`、`gradlew`、`pip`、`npm`、`npx`、`node --test`、`python -m pytest|pip|PyInstaller|unittest`、`python packaging/…`、`git checkout|reset|stash|clean|add|commit|push|restore|switch|pull|fetch`、`curl`、`wget`、`ssh` 开头的段。
- 统计结果中没有 Agent 类调用，即本会话没有派发子代理。
- 其中 `Write` 的 20 次调用都写本报告：REPL 的 `write()` 在转录里记为 Write。

**(9) 未执行**：没有执行任何构建、测试、安装或网络访问（原因见 §9）。

## 12. 存疑或未验证的部分

1. **官方 APK 签名证书指纹**：仓库里没有，原仓库也访问不到，无法给出。
2. **官方已发布的最大 versionCode**：取决于原仓库的 `GITHUB_RUN_NUMBER`，未知。
3. **Windows 凭据管理器条目的真实形态**：来自 keyring 25.7.0 源码推导，没有在 Windows 上 `cmdkey /list` 实测。CI 用 `pip install`，不受锁文件约束，旧版 exe 打包的 keyring 版本可能不同（WinVault 的 TargetName 规则多年未变，**[推断]**）。
4. **macOS 和 Linux 的钥匙串行为**：同样来自 keyring 源码。Linux 实际选中哪个后端（SecretService、KWallet、无后端）取决于桌面环境。
5. **国产 ROM 行为**：§2.8 的平台层面全部是推断，包括划卡后闹钟是否被清、自启动拦截、`DATE_CHANGED` 在 Android 8+ 上能否投递给清单接收器。
6. **Aohpup APK 是否与源码一致**：只依据 `BUILD-NOTES.md` 的自述，没有比对二进制。
7. **`pillow==11.0.0` 在 Chaquopy 3.13 上是否有预编译 wheel**：没有验证，只看了 gradle 声明。
8. **Android 上的验证码 OCR**：没装 ddddocr，推断没有 OCR，具体走哪条识别路径（数字模板 `digit_templates.json` 还是手动输入）没有追踪。
9. **未逐一细读的文件**：
   - `WX/tests/*.test.js`（9 个，564 行）；
   - `WX/server/test_app.py`（350 行）；
   - `WX/scripts/check.js`、`package.py`、`prepare_assets.py`；
   - vendored 核心中除 `secure_store.py` 以外的模块；
   - 根目录 `tests/test_android_*.py` 的断言细节；
   - 小程序各页面 `index.js` 的完整逻辑（wxml 和存储相关行已读）。
10. **“小程序没有老用户”**：只是依据 AppID 为 `touristappid` 的推断。如果有人用自己的 AppID 私下发布过，就会有存量用户。
11. **wx storage 的容量上限**（单 key 1 MB、总计 10 MB）：属于平台常识，没有在仓库内核实。
12. **`uv.lock` 外部改动的来源**：无法确定是哪个会话或进程。
13. **schema 指针依赖兄弟清单**：`core.md` 和 `ui.md` 由其它任务生成，本报告只核对了它们的章节标题和 §1.10 表格，没有逐条复核其内容。

## 13. 遗留风险

1. **Android 签名断档**（最高）：
   - 官方包 `cn.superjlu.app` 的老用户，只要原作者不提供签名密钥，就无法被任何新应用原地升级。`allowBackup=false` 又让数据无法导出。
   - 重写版只能作为新包发布，用户要重新登录、重新同步。本地独有的课表修改、绩点方案、空教室收藏、OA 订阅会丢失；课表修改可以手工导出 JSON 备份。
   - Aohpup 版同理，依赖分发者的私钥。
2. **桌面迁移是“无声兼容”**：
   - 新应用如果改了 CFG 路径（例如按平台规范改用 `%APPDATA%` 或 `~/Library/Application Support`），或改了钥匙串 service / username，旧 `.enc` 会变成不可解密的孤儿文件。
   - 旧代码读到 `.enc` 却拿不到密钥时会直接报错，要求“删除该文件后重新登录”。
   - 建议重写时保留 `jlu-toolkit / storage-key` 读路径，并提供一次性迁移。
3. **跨语言 keyring 差异**：Rust 或 Node 的 keyring 库对 Windows TargetName、blob 编码（UTF-16 还是 UTF-8）、Linux 属性名的约定可能和 python-keyring 不同（**[推断]**），需要专门写兼容读取层，并用真实旧数据测试。
4. **小组件可靠性**：现有设计依赖单条非唤醒闹钟链，国产 ROM 上的投诉会延续到任何照搬该设计的重写版本。
5. **数据明文**：
   - 桌面和 Android 上的课表、成绩、考试 CSV 与设置都是明文；导入的完整成绩单 `data/imported_grades.json` 也是明文（`ui.md` §1.10）；Windows 上 chmod 无效。
   - 小程序的全部缓存和剪贴板是明文。
   - 如果重写版宣称“全部加密”，需要处理旧明文文件的迁移与清理。
6. **更新渠道失效**：旧版本的检查更新指向不可访问的原仓库，老用户无法被引导到新应用，需要其它渠道通知。
7. **文档不可信**：14 处文档与代码冲突（外加 2 处代码内注释不符）。重写团队若参考 `docs/`，需要先读 §7.2。
8. **学校侧约束**（来自文档）：
   - 教务只能在校内直连，校外要走 WebVPN；
   - 统一认证需要微信二次验证码，不能静默重登；
   - 小程序原生请求会被 `#E2140100001` 拦截。
   这些与重写技术栈无关，原生五端都会遇到；iOS 端没有任何先例代码。