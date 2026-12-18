<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/superjlu-wordmark-dark.png">
    <img src="assets/brand/superjlu-wordmark.png" alt="SuperJLU" width="420">
  </picture>
</p>

<h3 align="center">吉大人的一站式服务</h3>

<p align="center">
  <a href="https://github.com/sweetcornna/SuperJLU-atlas/releases/latest"><img src="https://img.shields.io/github/v/release/sweetcornna/SuperJLU-atlas?label=%E6%9C%80%E6%96%B0%E7%89%88&color=c4622d" alt="最新版"></a>
  <img src="https://img.shields.io/badge/%E5%B9%B3%E5%8F%B0-Windows%20%7C%20macOS%20%7C%20Linux%20%7C%20Android%20%7C%20iOS-5a5a5a" alt="平台">
  <a href="https://testflight.apple.com/join/6uMPNnpf"><img src="https://img.shields.io/badge/iPhone-TestFlight-0a84ff" alt="TestFlight"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-2f7d32" alt="MIT"></a>
</p>

<p align="center">
  课表、成绩、绩点、学业进度、考试、空教室、校园通知……<br>
  以前要在好几个网站之间来回跳，现在打开一个 App 就够了。
</p>

<p align="center">
  <a href="https://github.com/sweetcornna/SuperJLU-atlas/releases/latest"><b>⬇️ 立即下载</b></a>
  ·
  <a href="#它能帮你做什么">看看能做什么</a>
  ·
  <a href="#从-v1-升级">从旧版升级</a>
  ·
  <a href="#常见问题">常见问题</a>
</p>

> [!NOTE]
> **SuperJLU Atlas** 是在 MIT 许可下对 [SuperJLU](https://github.com/Runa-Asahi/SuperJLU) v1.3.4 的重写。SuperJLU 的原作者是 [@Runa-Asahi](https://github.com/Runa-Asahi)，原作者署名和 [MIT 许可证](LICENSE) 保持不变。
>
> Atlas 把登录、同步、解析和绩点计算都放进一套 TypeScript 核心，再配上 Windows、macOS、Linux、Android、iOS 五端原生外壳和微信小程序。App 里显示的名字仍是 SuperJLU。

---

## 为什么用 SuperJLU？

- **登录一次就够了。** 输入账号密码、收一条微信验证码就行。图形验证码会自动识别，识别不了也可以自己看图输入。登录状态加密保存在本机，下次打开不用重登；勾选「记住密码」后，会话失效时会自动重新登录。
- **没网也能看。** 课表、成绩、考试、学业和通知都加密缓存在你自己的设备上，断网、登录过期的时候照样能查。
- **你的数据只在你手里。** App 直接和学校服务器通信，没有自建服务器、统计、广告或第三方 SDK。加密用的主密钥交给系统的钥匙串、Keystore 或凭据库保管，各平台具体存在哪里见 [隐私与数据](#隐私与数据)。
- **手机电脑都能用。** Windows、macOS、Linux、Android 和 iPhone 都有原生 App，功能和计算逻辑是同一套，换设备算出来的结果也一样；界面观感各随本平台的原生设计（Android 是 Material 3，iPhone 和 Mac 是 Apple 的样式，Windows 是 Fluent，Linux 是 GNOME）。浅色、深色可以跟随系统，字号也能单独调。
- **更轻更快。** 不再内置 Python 和本机网页服务，Android 安装包从 v1 的约 40 MB 缩小到几百 KB，具体对比见下表。

| 对比 v1.3.4 | v1 | Atlas 2.0 | 提升 |
| --- | ---: | ---: | ---: |
| Android 安装包 | 40.1 MB | 377 KB | 小 106 倍 |
| Windows 程序 | 23.9 MB | 1.1 MB | 小 21 倍 |
| Windows 启动到窗口可见 | 4.8 s | 0.48 s | 快 10 倍 |
| Windows 内存（工作集） | 799 MiB | 314 MiB；仅托盘 25 MiB | 少 2.5 倍 |
| Android 启动到内容稳定 | 2.8 s | 1.4 s | 快 2 倍 |
| Android 内存（PSS） | 94 MB | 49 MB | 少 1.9 倍 |
| 全量同步（校园网 30 ms 延迟） | 2.1 s · 64 次请求 | 0.20 s · 28 次请求 | 快 10 倍 |
| 登录（校园网 30 ms 延迟） | 0.42 s · 12 次请求 | 0.29 s · 10 次请求 | 快 1.5 倍 |

<sub>Windows 数据来自 GitHub Actions 的 Windows Server 2025 运行器，Android 数据来自同一台模拟器，登录与同步在本机模拟教务服务器上测得，均为 5 次以上的中位数。测量方法见 [docs/rewrite/baseline.md](docs/rewrite/baseline.md)。</sub>

<p align="center">
  <img src="docs/rewrite/shots/final/iphone15-light-schedule.webp" alt="iPhone 上的课表（浅色）" width="31%">
  <img src="docs/rewrite/shots/final/pixel8-dark-grades.webp" alt="Android 上的成绩与绩点（深色）" width="31%">
  <img src="docs/rewrite/shots/final/pixel8-light-notices.webp" alt="Android 上的校园通知（浅色）" width="31%">
</p>
<p align="center">
  <img src="docs/rewrite/shots/final/macos-light-schedule.webp" alt="macOS 上的课表（浅色）" width="94%">
</p>
<p align="center"><sub>截图中的课程、成绩和通知均为示例数据</sub></p>

## 它能帮你做什么

### 📅 课表：今天上什么课，一眼就知道

按周翻看课表，今天高亮，课表上方会显示正在上或下一节课，以及这节课还剩多久。

<p align="center">
  <img src="docs/rewrite/shots/final/windows-dark-schedule.webp" alt="Windows 上的课表（深色），带调课、停课和自定义课程标记" width="94%">
</p>
<p align="center"><sub>Windows · 深色：调课、停课和自己添加的课都直接标在课表上</sub></p>
<p align="center">
  <img src="docs/rewrite/shots/final/iphone15-light-sheet.webp" alt="iPhone 上的课程详情" width="31%">
  <img src="docs/rewrite/shots/final/pixel8-dark-schedule.webp" alt="Android 上的课表（深色）" width="31%">
  <img src="docs/rewrite/shots/final/iphone15-light-text200-schedule.webp" alt="iPhone 上 200% 字号的课表" width="31%">
</p>
<p align="center"><sub>课程详情 · Android 深色 · 200% 大字号</sub></p>

- **翻周**：点「上一周 / 下一周」或直接选周次。手机上只有明确的横向快划才翻周，轻扫、斜划和上下滚动不会误翻；电脑上也可以用方向键或触控板横向滑动。
- **自己改课表**：双击或长按空白格添加自己的课；已有的课可以修改（只改这一周或所有周）、标记「本周不上」或隐藏。这些修改在刷新课表后也不会被覆盖，误操作可以马上撤销。
- **调课和停课**：教务发布的调课、停课会直接标在课表上。想看原始安排，可以在课表菜单里关掉。
- **读不到校历时**：可以手动设置第 1 周的周一，课表照样按周显示。
- **导出到日历**：把整个学期的课程导出成 `.ics` 文件，可以带上课前提醒。

### 📊 成绩与绩点：保研、评奖学金前不用再手算

- 内置「保研加权（不含限选课程）」「奖学金加权」「所有课程」三种方案，加权平均分和平均学分绩点马上算好，没计入的课程和原因也会列出来。
- 想按自己学院的规则算？勾选要计入的课程，保存成自定义方案，下次直接用。
- 绩点规则可以选「吉大旧版」或「教务单科绩点」，也可以按入学年级自动选择，还能把几种规则的结果放在一起对比。「吉大新版」要等学校公布正式的换算细则，暂未启用。没有对照学校正式文件核实的规则会标上「未核实」，结果仅供参考，以教务为准。
- 不登录也能用：导入教务导出的成绩单（`.xlsx`、`.xls` 或 `.csv`，不超过 5 MB），在本机计算绩点。导入的成绩不会被教务同步覆盖，随时可以切回教务成绩。

<p align="center">
  <img src="docs/rewrite/shots/final/iphone15-light-grades.webp" alt="iPhone 上的成绩与绩点（浅色）" width="31%">
  <img src="docs/rewrite/shots/final/iphone15-dark-grades.webp" alt="iPhone 上的成绩与绩点（深色）" width="31%">
  <img src="docs/rewrite/shots/final/iphone15-light-text200-grades.webp" alt="iPhone 上 200% 字号的成绩页" width="31%">
</p>

### 🎓 学业进度：离毕业还差多少学分

按培养方案列出每一类课组已修了多少、还差多少，点开就能看到具体是哪几门课，也可以按课程状态筛选。这里还会显示教务官方绩点（只读）。课程统计不完整时，可以让教务重新计算。

<p align="center">
  <img src="docs/rewrite/shots/final/pixel8-dark-academic.webp" alt="Android 上的学业进度（深色）" width="31%">
  <img src="docs/rewrite/shots/final/iphone15-light-academic.webp" alt="iPhone 上的学业进度（浅色）" width="31%">
</p>

### ⏰ 考试安排：倒计时提醒

所有考试的时间、地点和座位集中在一页，按开考时间倒计时，正在进行、已结束和时间待定的考试分开标出。点一下就能把考试全部加入日历。

<p align="center">
  <img src="docs/rewrite/shots/final/iphone15-light-exams.webp" alt="iPhone 上的考试倒计时（浅色）" width="31%">
  <img src="docs/rewrite/shots/final/pixel8-dark-exams.webp" alt="Android 上的考试倒计时（深色）" width="31%">
</p>

### 🏫 空教室：找个地方自习

选好日期（今天、明天、后天，或半年内的其他日子）、节次（1–14 节可多选）和校区，就能列出空着的教室。还可以多选楼宇、收藏常去的楼、按座位数筛选，并排除实验室、机房等专用教室。点一间教室能看到整栋楼当天的占用情况。

空教室需要登录并联网实时查询。教务返回的数据不完整时，App 会明确告诉你，而不是给出残缺的结果。

<p align="center">
  <img src="docs/rewrite/shots/final/pixel8-light-rooms.webp" alt="Android 上的空教室查询（浅色）" width="31%">
  <img src="docs/rewrite/shots/final/iphone15-dark-rooms.webp" alt="iPhone 上的空教室查询（深色）" width="31%">
</p>

### 📢 通知：重要消息不再错过

把吉大 OA 校内通知和学院官网的通知汇总在一起，置顶通知会单独标出，可以搜索，也能只看未读。订阅「推免」「奖学金」这类关键词后，标题或发布单位里出现它们的通知会标出来，并计入「订阅命中」。打开通知就能看到正文和附件，正文在不运行脚本的隔离区域里显示。

<p align="center">
  <img src="docs/rewrite/shots/final/macos-dark-notices.webp" alt="macOS 上的校园通知（深色）" width="94%">
</p>
<p align="center"><sub>macOS · 深色：校内通知和学院通知汇总，置顶和订阅命中单独标出</sub></p>

### 🔗 校园服务一键直达

教务系统、学在吉大、校园 VPN 可以一键免登录进入；选课、校园网缴费、图书馆也能一键打开。登录时选了「校外 WebVPN」的话，需要校内网络的服务会经 WebVPN 打开。

### 📱 小组件、菜单栏与托盘

小组件、菜单栏和托盘显示的是 App 同步后保存在本机的课表快照，其中 Android 和 iPhone 的小组件自己不联网。**打开过一次 App 并同步课表后**它们才有内容，之后课表一变就会自动更新。如果已同步的课表到期了（比如新学期的课表还没同步），会提示「打开 SuperJLU 更新课表」。日期一律按北京时间计算。

**Android 桌面小组件**：长按桌面空白处 →「小组件」（有的手机叫「窗口小工具」）→ 找到 SuperJLU，有三种可选：

| 小组件 | 默认大小 | 显示内容 |
| --- | --- | --- |
| **今日课程** | 2×2 | 标题「今天 · 月/日」，下面列出今天的全部课程，每行是课程名和「月/日 时:分 · 地点」 |
| **下一节课** | 2×1 | 正在上或下一节课的课程名，下面是「正在上 · 地点」或「下一节 · 开课时间 地点」，并显示距开课或距下课的倒计时 |
| **本周剩余课程** | 4×2 | 标题「本周剩余 · 起止日期」，列出本周还没结束的课程，每行格式和今日课程相同 |

- 点今日课程或本周剩余课程里的课程行，会直接打开课表。没有课时分别显示「今天没有课」「本周没有剩余课程」「近期没有课」。
- 每节课开始和结束时自动刷新，另有午夜刷新和系统每 30 分钟一次的兜底刷新。开机、改时间、切换时区和更新应用后会重新安排。**在系统设置里强行停止应用后，要重新打开一次 App 才会恢复刷新。**
- 小组件会跟随系统的浅色和深色。
- **锁屏**：多数手机不支持锁屏小组件。可以在「更多 → 提醒与小组件」打开「锁屏显示下一节课」，用一条常驻通知显示下一节课的时间和教室（默认关闭）。

**iPhone 小组件**：在主屏幕或锁屏添加「SuperJLU 课表」，可选的尺寸和内容如下。刷新时机由 iOS 按课程时刻安排。

| 位置与尺寸 | 显示内容 |
| --- | --- |
| 主屏幕 · 小 | 正在上或下一节课的课程名、起止时间和地点 |
| 主屏幕 · 中 / 大 | 今天的课程（中号最多 3 节，大号最多 7 节），每行是开始时间、课程名和地点 |
| 锁屏 · 矩形 | 下一节课的课程名、开始时间和地点 |
| 锁屏 · 单行 | 下一节课的课程名和开始时间 |
| 锁屏 · 圆形 | 下一节课的开始时间；没课时显示「无课」，需要更新时显示「待更新」 |

**macOS 菜单栏**：macOS 版没有桌面小组件，入口在菜单栏。运行时，屏幕顶部的菜单栏会显示日历图标和正在上或下一节课的课程名；点开可以看到正在上或下一节课、今天的全部课程，以及「打开 SuperJLU」「同步」「设置…」「退出 SuperJLU」。程序坞图标上的数字是今天还没上完的课数。关掉主窗口后菜单栏入口仍然常驻。主窗口里可以用 ⌘1–⌘7 切换页面，⌘R 同步，⌘, 打开设置。

**Windows 托盘**：运行时会在任务栏通知区域显示图标，悬停可以看到下一节课。右键菜单会列出今天的课程（开始时间、课程名、地点），以及「打开课表」「同步」「仅保留托盘」「开机启动」「退出」。

- 「仅保留托盘」会彻底关掉界面以节省内存，托盘照样显示课程、发送提醒。
- 开机启动默认关闭。便携版直接在托盘菜单里勾选；MSIX 安装版的这一项叫「开机启动设置」，会打开系统设置。
- 图标被收起时，点任务栏右侧的「^」，把它拖到常显区域。

**Linux 托盘**：运行时托盘会显示正在上或下一节课（跨天的课会标出日期），菜单里有「打开 SuperJLU」「后台设置」「退出」。关掉窗口后应用留在后台，提醒照常发送。

- 「后台设置」也可以从桌面启动器或按 Ctrl+, 打开，里面可以开启「登录时启动」（默认关闭）。Flatpak 版的后台权限由桌面环境管理。
- 看不到托盘图标时，请确认桌面环境支持 StatusNotifier 托盘。

### 🔔 上课提醒

在「更多 → 提醒与小组件 → 上课提醒」选择提前几分钟提醒（默认关闭），下面会显示提醒已经安排到哪一天。提醒晚到但还没下课时照常发出，下课后就不再补发。

- **Android**：Android 13 及以上开启时会请求通知权限。Android 12 及以上可以在「更多 → 提醒与小组件 → 小组件与后台设置 → 准时提醒」授权精确闹钟；不授权时，系统可能把提醒推迟几分钟。
- **iPhone**：系统同时能登记的提醒数量有限，App 会先登记最近的一批，之后每次打开 App 或被系统在后台唤醒时自动续上。
- **Windows 和 Linux**：提醒由常驻的托盘程序发送。想开机后也能收到提醒，请打开上面说的开机启动或登录时启动。
- 不想让 App 常驻？可以在「更多 → 数据与备份」选「导出到日历（iCal）」，把整个学期的课程连同课前提醒交给系统日历。

## 三步开始

1. **下载**：到 [Atlas 的 Releases 页面](https://github.com/sweetcornna/SuperJLU-atlas/releases/latest) 下载对应平台的文件。下表中的 `<版本>` 是版本号，例如 `2.0.0`。

   | 平台 | 下载哪个文件 | 说明 |
   | --- | --- | --- |
   | **Windows** x64 | `superjlu.exe`（便携版） | 放到任意文件夹，双击运行。需要系统的 Microsoft Edge WebView2 Runtime，缺少时会提示你下载。 |
   | | `SuperJLU-Atlas-x64.msix`（安装版） | 需要 Windows 10 2004 或更新版本，双击安装。和便携版共用同一份数据，二选一即可。 |
   | **macOS** 13 及以上 | `SuperJLU-<版本>-macOS-universal.dmg` | Apple 芯片和 Intel 都能用。打开后把 SuperJLU 拖进「应用程序」。 |
   | **Linux** x64 | `superjlu-atlas_<版本>_amd64.deb` | Debian、Ubuntu 等。会安装 Ubuntu 24.04 需要的 AppArmor 规则。 |
   | | `superjlu-atlas-<版本>-1.x86_64.rpm` | 使用 RPM 的发行版。 |
   | | `SuperJLU-<版本>-x86_64-system-webkit.AppImage` | 免安装，需要系统已装 GTK 4 和 WebKitGTK 6.0。 |
   | | `SuperJLU-<版本>-x86_64.flatpak` | 依赖 Flathub 的 GNOME Platform 49。添加 Flathub 源后，用 `flatpak install --user SuperJLU-<版本>-x86_64.flatpak` 安装。 |
   | **Android** 7.0 及以上 | `SuperJLU-<版本>.apk` | 下载后点开安装。Atlas 使用新的包名，会作为新应用安装，可以和旧版共存。 |
   | **iPhone** iOS 17 及以上 | [TestFlight 公开测试](https://testflight.apple.com/join/6uMPNnpf) | 先在 App Store 安装 TestFlight，再在 Safari 里打开链接加入（微信 / QQ 内置浏览器可能无法跳转）。 |

   每个版本的发布说明里都有一张下载表，「发布状态」一栏写明了各安装包的签名情况。未签名的 `superjlu.exe` 可能触发 Windows SmartScreen 提示，请先确认是从本仓库下载并核对 SHA-256；未签名的 MSIX 无法按常规流程安装，这时请改用便携版。

   macOS 版暂未经过 Apple 公证。第一次打开时请在「应用程序」里按住 Control 点按 SuperJLU，选「打开」；或者到「系统设置 → 隐私与安全性」点「仍要打开」。之后正常双击即可。

2. **登录**：第一次打开时，点课表页的「登录并同步」或「更多」账号卡片里的「登录」。账号是你的**吉大邮箱前缀**（不是学号）。连着校园网时选「校园网直连」，在家、用流量或热点时选「校外 WebVPN」。输入密码后，到「智慧吉大」的「统一身份认证」消息里查看微信验证码，填进去就行。
3. **探索**：登录后会自动把课表、成绩、考试、学业等数据同步下来，接下来就随便点点看吧 ✨ 想先看看效果，可以点课表页的「先看看演示」或「更多 → 进入演示模式」，用内置示例数据体验各个页面，不联网。

<p align="center">
  <img src="docs/rewrite/shots/final/iphone15-light-login.webp" alt="iPhone 上的登录页（浅色）" width="31%">
  <img src="docs/rewrite/shots/final/pixel8-dark-login.webp" alt="Android 上的登录页（深色）" width="31%">
  <img src="docs/rewrite/shots/final/pixel8-light-more.webp" alt="Android 上的「更多」页（浅色）" width="31%">
</p>
<p align="center"><sub>登录页 · 深色 · 「更多」页</sub></p>

### 校验下载的文件

每个版本都附带一个 `SHA256SUMS` 文件，记录了全部安装包的 SHA-256。把它和安装包放在同一个文件夹里，再运行：

- Linux：`sha256sum -c SHA256SUMS`
- macOS：`shasum -a 256 -c SHA256SUMS`
- Windows（PowerShell）：`Get-FileHash -Algorithm SHA256 .\superjlu.exe`，把输出的值和 `SHA256SUMS` 或下载表里对应的值逐字核对

只下载了一个安装包时，`-c` 会把其他没下载的文件报告为缺失。这时单独计算那一个文件（Linux 用 `sha256sum 文件名`，macOS 用 `shasum -a 256 文件名`），再和表里的值核对即可。

## 从 v1 升级

适用于 SuperJLU v1.x，包括原仓库发布的版本和 v1.3.4 的 Android 独立分发版。

- **旧版 App 里检查不到 Atlas，请手动下载。** v1.2.0 的「检查更新」本身有 bug，不管有没有新版都会显示查不到；旧版的应用内检查更新也只会去原仓库找。请直接到 [Atlas 的 Releases 页面](https://github.com/sweetcornna/SuperJLU-atlas/releases/latest) 下载。装上 Atlas 之后，桌面版和 Android 版会在 Atlas 的发布页检查新版本（可以在「更多」里关闭自动检查），iPhone 版由 TestFlight 负责更新。
- **桌面版（Windows、macOS、Linux）**：第一次启动时会自动读取旧版数据目录里的课表修改与设置。旧文件只读不删，旧版可以继续保留。
  - Windows 读取 `%USERPROFILE%\.config\jlu-toolkit`。
  - Linux 读取 `~/.config/jlu-toolkit`（设置了 `XDG_CONFIG_HOME` 时读取其下的 `jlu-toolkit`）。
  - macOS 优先读取 `$XDG_CONFIG_HOME/jlu-toolkit`；从访达（Finder）启动时，查找 `~/.config/jlu-toolkit` 和 `~/Library/Application Support/jlu-toolkit`。读取旧版密钥时，系统可能弹出钥匙串授权提示。
- **手机**：Android 版 Atlas 是新包名的新应用，不会覆盖旧版，也读不到旧版的数据。先在旧版里「导出课表修改」，再到 Atlas 的「更多 → 数据与备份 → 导入课表修改」选择备份文件（`superjlu-schedule-edits.json`）或粘贴备份文本。导入前会先预览，导入后可以撤销一次。确认无误后，可以自行卸载旧版。iPhone 版是全新的 App，没有旧数据需要迁移。
- **旧版的登录需要重新完成一次。** 旧登录不能直接沿用。重新登录后，成绩、课表、考试等会从教务重新同步。如果旧版的课表修改无法确认属于当前账号，Atlas 不会自动并入，「更多 → 数据与备份」会给出提示：先退出登录，「导出课表修改」，再登录这个账号「导入课表修改」。

## 隐私与数据

SuperJLU 不收集、不上传任何个人数据。App 只会连接吉林大学及附属医院的官方网站、学校 WebVPN，以及 GitHub（仅桌面版和 Android 版检查新版本时，匿名读取公开的发布信息）。完整说明见 [隐私说明](docs/privacy.md)。

本机上的数据分三类，存放位置不同：

- **主密钥**：一把随机生成的 32 字节密钥，交给系统的安全存储保管，不和数据文件放在一起。
- **加密档案**：账号、保存的密码、登录会话，以及课表、成绩等同步下来的数据，用主密钥做 AES-256-GCM 加密后存成文件。
- **不加密的文件**：少量非敏感的偏好设置；另外，macOS 菜单栏和 Linux 托盘使用的课表快照也不加密，见下表。

| 平台 | 主密钥存在哪里 | 加密档案存在哪里 | 其他本机文件 |
| --- | --- | --- | --- |
| Windows | Windows 凭据管理器，服务名 `SuperJLU.Atlas`，用户名 `storage-key` | `%LOCALAPPDATA%\SuperJLU\Atlas`。便携版和 MSIX 共用，卸载 MSIX 后仍会保留 | 托盘用的课表快照和提醒计划加密保存在同一目录；非敏感偏好不加密 |
| macOS | 登录钥匙串，服务 `io.github.sweetcornna.superjlu`，账户 `storage-key` | `~/Library/Application Support/io.github.sweetcornna.superjlu`，App 和自带的命令行共用 | 菜单栏用的课表快照 `widget-snapshot.json` 和非敏感偏好不加密 |
| Linux | Secret Service（例如 GNOME Keyring），服务 `superjlu-atlas` | `~/.config/superjlu-atlas`（设置了 `XDG_CONFIG_HOME` 时在其下）；Flatpak 版在它沙箱内的配置目录 | 托盘快照、提醒计划和通知记录是仅本人可读写（权限 0600）的不加密缓存；非敏感偏好不加密 |
| Android | 主密钥由 Android Keystore 里的密钥包裹，包裹后的文件放在应用私有目录 | 应用私有目录，不参与云备份和换机迁移 | 小组件快照和提醒计划加密保存；非敏感偏好不加密 |
| iPhone | App 私有的钥匙串访问组，只在这台设备上、首次解锁后可用 | App 容器内的「应用程序支持」目录，不进入备份 | 小组件快照通过共享钥匙串访问组交给小组件；非敏感偏好不加密 |

在「更多」的账号卡片里可以随时退出登录，并选择同时删除保存的密码。想在电脑上彻底清除数据，可以手动删除上表中的数据目录和对应的钥匙串或凭据条目。

## 微信小程序（实验版）

仓库的 [`wechat/`](wechat/README.md) 目录是原生微信小程序，共 12 个页面：课表、成绩与绩点、考试、培养方案、校园链接、通知、空教室、个人设置、隐私说明等。不想装 App 时，也能在手机上离线查看自己的教务数据。小程序现在复用 Atlas 核心的解析、绩点和课表计算，计算口径和 App 一致。

小程序还要经过微信平台审核才能正式上架。在那之前，可以用微信开发者工具导入 `wechat/` 目录运行，步骤见 [`wechat/README.md`](wechat/README.md)。

### 怎么用

1. 在手机浏览器（如 Safari）里登录学校教务系统，打开学校自己的课表页面。
2. 把这个页面添加为书签，命名为「同步到 SuperJLU」。在小程序「我的 → 手机浏览器同步」点「复制同步书签脚本」，回到浏览器编辑这个书签，把「网址」完整替换为复制的内容（不要粘贴到搜索框）。**之前保存过旧书签的同学，也请这样替换成新版**：导入时如果看到「书签已更新，请替换书签后重新读取以获得完整成绩」，就说明还在用旧书签。
3. 在已登录的课表页运行书签，点「复制本次结果」，回小程序粘贴，核对预览后确认导入。结果需要在 30 分钟内导入。

导入后可以离线查看。想更新数据时，重新读取一次即可，**不需要电脑开着**。

### 隐私与安全

- 同步书签只在学校教务域名下运行，不加载远程脚本，不读取或导出 Cookie、密码、验证码，也不把结果上传到任何自建云端。
- 导入时会校验来源、时间、大小和字段，读取失败的模块会明确标出来。
- 默认不调用微信登录，也不访问任何后端。
- 本地缓存用微信提供的加密存储保存（需要微信基础库 2.21.3 及以上），旧版留下的明文缓存会在迁移成功后删除。
- 导入成功、取消或离开同步页时，小程序会尝试清空剪贴板。iOS 上微信可能拒绝写入空内容，这时同步结果会留在剪贴板里，请按提示手动复制别的内容覆盖掉。

### 目前的限制

- 小程序直连教务、云端查询这两种方式还在试验阶段，暂不支持后台自动同步。
- 手机浏览器模式不提供实时的空教室和通知查询。
- 成绩、考试等模块还没逐项在真机上验收，安卓浏览器的书签操作也还没实测。

## 常见问题

**登录要用什么账号？**
吉大统一身份认证的账号，也就是你的吉大邮箱 `@` 前面那部分，不是学号。

**会不会泄露我的账号密码？**
不会。SuperJLU 只和学校的服务器直接通信，没有任何中间服务器。账号、密码和登录状态加密保存在你自己的设备上，主密钥由系统的钥匙串、Keystore 或凭据库保管，具体位置见 [隐私与数据](#隐私与数据)。代码完全开源，欢迎检查。

**研究生能用吗？**
目前还不行。SuperJLU 现在只支持本科生教务。

**在校外能用吗？**
能。登录时选「校外 WebVPN」就行，之后也可以在「更多 → 网络与连接」里切换。连不上时点「检测连接」，它会检查统一认证、教务、OA 和 WebVPN 是否可达，并建议该用哪种连接方式。

**数据不是最新的怎么办？**
点页面右上角的同步按钮（课表页在「⋯」菜单里），会重新从教务同步一次。电脑上也可以用托盘或菜单栏里的「同步」，macOS 可以按 ⌘R。

**算出来的绩点和教务不一样？**
App 按所选规则换算，「吉大旧版」等规则还没对照学校正式文件核实。可以把规则换成「教务单科绩点」，或者到「学业」页查看教务官方绩点。

**小组件或托盘不刷新、时间不准？**
小组件和托盘只显示本机已同步的课表，先打开 App 同步一次。Android 上，部分国产系统会限制后台：到「更多 → 提醒与小组件 → 小组件与后台设置」，App 会按手机品牌显示说明，并尝试打开对应的后台管理页（入口失效时打开应用信息页）。常见设置如下：

| 系统 | 需要的设置 |
| --- | --- |
| 小米、红米、POCO 的 MIUI / HyperOS | 允许自启动，省电策略选「无限制」。必要时在最近任务里把 SuperJLU 加锁。 |
| 华为 EMUI、荣耀 MagicOS | 应用启动管理改为手动，允许自启动、关联启动和后台活动。 |
| OPPO、真我、一加的 ColorOS 系列 | 允许自启动和后台运行。必要时在最近任务里加锁。 |
| vivo、iQOO 的 OriginOS | 在 i 管家允许自启动，在电池设置里允许后台高耗电。 |
| 三星 One UI、魅族 Flyme | 三星把应用加到「从不休眠的应用」。魅族允许自启动和后台运行。 |

最近任务里的「加锁」只能在系统界面手动操作，App 无法代为设置。各厂商设置页的名称会随系统版本变化；按上面设置后仍不刷新，欢迎带上手机型号和系统版本到 [Issues](https://github.com/sweetcornna/SuperJLU-atlas/issues) 反馈。

**课表左右滑动老是误翻周？**
只有明确的横向快速长划才会翻周，轻扫、斜划、上下滚动都不会触发；也可以直接点「上一周 / 下一周」按钮。

**装过旧版 SuperJLU 或「JLU Toolkit」？**
Atlas 的 Android 版使用新的包名，会作为一个新应用安装，不会覆盖旧版，也不需要先卸载旧版。课表修改的迁移方法见 [从 v1 升级](#从-v1-升级)。

**Windows 提示「已保护你的电脑」，或者 MSIX 装不上？**
这是因为该版本的安装包还没有签名，下载表的「发布状态」一栏会写明。请先确认文件是从本仓库的 Releases 页面下载的，并 [核对 SHA-256](#校验下载的文件)。未签名的 MSIX 无法按常规流程安装，请改用便携版 `superjlu.exe`。

**Linux 上打不开？**
AppImage 使用系统自带的 GTK 4 和 WebKitGTK 6.0，缺少时可以改用 deb 或 Flatpak。Ubuntu 24.04 默认限制非特权用户命名空间，AppImage 检测到后会提示改用 deb 或 Flatpak。另外，SuperJLU 需要一个可以解锁的 Secret Service（例如 GNOME Keyring）来保存主密钥，缺少时错误提示会说明如何处理。

**怎么确认下载的文件没被篡改？**
每个版本都附带 `SHA256SUMS`，核对方法见 [校验下载的文件](#校验下载的文件)。

## 遇到问题或有好点子？

欢迎到 [Issues](https://github.com/sweetcornna/SuperJLU-atlas/issues) 反馈 bug 或提建议，截图越详细越好。发现安全问题请按 [安全策略](SECURITY.md) 私下报告，不要贴在公开 issue 里。也非常欢迎提交 Pull Request 一起改进 SuperJLU ❤️

## 给开发者和极客

### 命令行与 MCP

桌面版自带 `superjlu` 命令行，和 App 共用同一份账号、会话和同步数据。可以用它登录、同步，查课表、成绩、考试、空教室和通知，或者导出日历：

```sh
superjlu today
superjlu sync --what grades --json
superjlu gpa --list-rules
superjlu ics --reminder-minutes 15 > schedule.ics
superjlu --demo today --week 1 --weekday 1
```

运行 `superjlu mcp` 可以把它作为 MCP 服务接入支持 MCP 的 AI 客户端，让 AI 助手直接回答「我明天有什么课」「这学期绩点多少」。MCP 只读取 App 已同步的数据，不会写入、迁移或重写本地档案；登录、连接方式和订阅管理请在 App 或命令行里完成，学业重算只能在 App 里操作。空教室查询、通知详情和显式刷新会用已保存的校园会话联网，查询结果只保留在 MCP 进程的内存里。

| 系统 | 命令所在位置 |
| --- | --- |
| macOS | `/Applications/SuperJLU.app/Contents/Helpers/superjlu`，可以用符号链接放进 `PATH` |
| Windows | 便携版的 `superjlu.exe` 本身就是命令行，例如 `superjlu.exe mcp` |
| Linux | deb、rpm 安装后为 `/usr/bin/superjlu` |

全部命令、退出码和客户端配置示例见 [命令行与 MCP 文档](docs/cli-atlas.md)。

### 从源码构建

需要 Node.js 24 或更新版本（CI 使用 Node 26）。在仓库根目录执行：

```sh
npm ci
npm run build
npm run typecheck
npm test
```

自动化测试和性能对比都使用 `packages/sim` 里的学校模拟器，不会访问真实的学校系统。各端外壳的构建和验收步骤见：

| 平台 | 工具链 | 文档 |
| --- | --- | --- |
| Windows | CMake、MSVC、WebView2 | [bridge-windows.md](docs/rewrite/bridge-windows.md) |
| macOS、iOS | XcodeGen、Xcode | [bridge-apple.md](docs/rewrite/bridge-apple.md) |
| Linux | Meson、GTK 4、WebKitGTK 6.0 | [bridge-linux.md](docs/rewrite/bridge-linux.md) |
| Android | Gradle、JDK 17 | [bridge-android.md](docs/rewrite/bridge-android.md) |
| 微信小程序 | 微信开发者工具 | [wechat/README.md](wechat/README.md) |

打包与发布流程见 [发布手册](docs/release.md)。

### 仓库结构

| 目录 | 内容 |
| --- | --- |
| `packages/core` | TypeScript 核心：登录、同步、解析、绩点、课表、命令行与 MCP |
| `packages/ui` | 五端共用的界面 |
| `packages/design` | 设计令牌，生成各端的样式 |
| `packages/sim` | 学校模拟器，供测试和性能对比使用 |
| `apps/windows`、`apps/apple`、`apps/linux`、`apps/android` | 各端原生外壳（`apps/apple` 包含 iOS、小组件和 macOS） |
| `wechat` | 微信小程序 |
| `jlu_toolkit`、`android`、`start_local.py`、`启动SuperJLU.cmd` | **Legacy**：v1 的 Python 实现、旧 Android 工程和本地启动器，冻结为差分测试的参照，不再发布。CI 用 `uv run --frozen` 运行旧版测试，以免改写锁文件 |

## 特别鸣谢

- **[@Runa-Asahi](https://github.com/Runa-Asahi)**：SuperJLU 原作者（[原仓库](https://github.com/Runa-Asahi/SuperJLU)，MIT 许可）。
- **[@Aohpup](https://github.com/Aohpup)**：成绩加权分析、模板与导入等（[PR #44](https://github.com/Runa-Asahi/SuperJLU/pull/44)、[#45](https://github.com/Runa-Asahi/SuperJLU/pull/45)、[#67](https://github.com/Runa-Asahi/SuperJLU/pull/67)、[#81](https://github.com/Runa-Asahi/SuperJLU/pull/81)、[#85](https://github.com/Runa-Asahi/SuperJLU/pull/85)）。
- **[@Dramadan-wow](https://github.com/Dramadan-wow)**：微信小程序端（[PR #82](https://github.com/Runa-Asahi/SuperJLU/pull/82)）。

欢迎关注他们的 GitHub ⭐ 第三方代码的许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

---

<p align="center"><sub>SuperJLU 是同学自发开发的开源项目，与吉林大学官方无关。</sub></p>
