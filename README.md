<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/superjlu-wordmark-dark.png">
    <img src="assets/brand/superjlu-wordmark.png" alt="SuperJLU" width="420">
  </picture>
</p>

<h3 align="center">课表、成绩、考试、空教室，一个 App。</h3>

<p align="center">
  <a href="https://github.com/sweetcornna/SuperJLU-atlas/releases/latest"><img src="https://img.shields.io/github/v/release/sweetcornna/SuperJLU-atlas?label=%E6%9C%80%E6%96%B0%E7%89%88&color=0d0d0d" alt="最新版"></a>
  <a href="https://testflight.apple.com/join/6uMPNnpf"><img src="https://img.shields.io/badge/iPhone-TestFlight-0a84ff" alt="TestFlight"></a>
  <img src="https://img.shields.io/badge/%E5%B9%B3%E5%8F%B0-Windows%20%7C%20macOS%20%7C%20Linux%20%7C%20Android%20%7C%20iOS-5a5a5a" alt="平台">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-5a5a5a" alt="MIT"></a>
</p>

<p align="center">
  <a href="#下载安装"><b>下载安装</b></a> ·
  <a href="#能做什么">能做什么</a> ·
  <a href="#从-v1-升级">从旧版升级</a> ·
  <a href="#隐私与数据">隐私与数据</a> ·
  <a href="#常见问题">常见问题</a>
</p>

SuperJLU 是给吉林大学本科生用的教务工具。打开就能看到最想知道的那件事：现在上什么课、还有多久下课、下一场考试在几天后、绩点多少、哪间教室空着。

<p align="center">
  <img src="docs/rewrite/shots/final/iphone15-light-schedule.webp" alt="iPhone 上的课表（浅色）" width="31%">
  <img src="docs/rewrite/shots/final/pixel8-dark-grades.webp" alt="Android 上的成绩与绩点（深色）" width="31%">
  <img src="docs/rewrite/shots/final/iphone15-light-exams.webp" alt="iPhone 上的考试倒计时（浅色）" width="31%">
</p>
<p align="center">
  <img src="docs/rewrite/shots/final/macos-light-schedule.webp" alt="macOS 上的课表（浅色）" width="94%">
</p>
<p align="center"><sub>截图里的课程、成绩和通知都是示例数据</sub></p>

- **登录一次就够。** 输入账号密码和微信验证码即可，图形验证码自动识别。登录状态加密保存在本机；勾选「记住密码」后，会话失效会自动重新登录。
- **没网也能看。** 课表、成绩、考试、学业和通知都缓存在你的设备上。
- **数据只在你手里。** App 直接和学校服务器通信，没有自建服务器、统计、广告或第三方 SDK。
- **小而快。** Android 安装包约 400 KB，v1 是 40 MB。

> [!NOTE]
> 本仓库（SuperJLU Atlas）是在 MIT 许可下对 [SuperJLU](https://github.com/Runa-Asahi/SuperJLU) v1.3.4 的重写，原作者是 [@Runa-Asahi](https://github.com/Runa-Asahi)。App 里显示的名字仍是 SuperJLU。本项目由同学自发开发，与吉林大学官方无关。

## 能做什么

### 搜索

想到什么直接搜。输入「周五下午」会列出那时的课和空档，输入「空教室 5-6节」会带着条件打开教室页，输入「绩点」「学分」「下一场考试」会直接给出答案。课程、考试、成绩、通知和常用操作也能按名称找到。搜索只读本机已有的数据。

入口：iPhone 在标签栏右侧，Android 在页面右上角，电脑在侧边栏第一行，也可以按 <kbd>⌘K</kbd> / <kbd>Ctrl+K</kbd>。

### 课表

- 顶部显示正在上或下一节课、地点和倒计时，下面是整周课表。手机上可以切换「周 / 日」，日视图会标出当天的空档和考试。
- 教务发布的调课、停课直接标在课表上。
- 长按（电脑上双击）空白格可以加自己的课；已有的课可以改时间地点、标记「本周不上」或隐藏。刷新课表不会覆盖这些修改。
- 整个学期可以导出成 `.ics` 日历文件，并带上课前提醒。

### 成绩与绩点

- 内置「保研加权（不含限选课程）」「奖学金加权」「所有课程」三种方案，也可以自己勾选课程存成方案。没计入的课程会列出原因。
- 按学期画出绩点变化，点某个学期就能看那一段成绩。
- 绩点规则可以选「吉大旧版」或「教务单科绩点」，也可以按入学年级自动选。「吉大新版」要等学校公布细则，暂未启用。没有对照学校正式文件核实的规则会标「未核实」，请以教务为准。
- 不登录也能算：导入教务导出的成绩单（`.xlsx`、`.xls`、`.csv`，不超过 5 MB）。

### 考试、学业、空教室、通知

- **考试**：时间、地点、座位集中在一页，按开考时间倒计时，可以一键加入日历。
- **学业**：按培养方案列出每一类修了多少学分、还差多少，点开能看到具体课程，并显示教务官方绩点。
- **空教室**：选日期、节次和校区，列出空着的教室；可以按楼宇、座位数筛选，点一间能看整天的占用。需要登录并联网。
- **通知**：汇总学校 OA 和学院官网的通知，可以搜索、只看未读，也可以订阅「推免」「奖学金」这类关键词。

手机上，考试和学业在「更多」页顶部。

<p align="center">
  <img src="docs/rewrite/shots/final/pixel8-light-rooms.webp" alt="Android 上的空教室查询（浅色）" width="31%">
  <img src="docs/rewrite/shots/final/iphone15-dark-academic.webp" alt="iPhone 上的学业进度（深色）" width="31%">
  <img src="docs/rewrite/shots/final/pixel8-light-notices.webp" alt="Android 上的校园通知（浅色）" width="31%">
</p>

### 小组件、菜单栏、托盘和提醒

不打开 App 也能看到下一节课。同步过一次课表后，它们会自动更新。

| 平台 | 可以放在哪里 |
| --- | --- |
| **Android** | 桌面小组件「今日课程」「下一节课」「本周剩余课程」；长按图标直达空教室、成绩、考试、通知；可选用常驻通知在锁屏显示下一节课 |
| **iPhone** | 主屏幕小组件（小 / 中 / 大）和锁屏小组件（矩形 / 单行 / 圆形） |
| **macOS** | 菜单栏显示正在上或下一节课，点开是今天的全部课程；程序坞图标上的数字是今天还没上完的课数 |
| **Windows** | 任务栏托盘，右键列出今天的课程；「仅保留托盘」会关掉界面以节省内存 |
| **Linux** | 桌面托盘（需要支持 StatusNotifier） |

上课提醒在「更多 → 上课提醒」里打开，默认关闭。

<details>
<summary>提醒收不到、小组件不刷新时看这里</summary>

- **Android**：Android 13 及以上需要通知权限；Android 12 及以上可以在「更多 → 小组件与后台设置」授权准时提醒，不授权时系统可能推迟几分钟。在系统设置里强行停止应用后，要重新打开一次才会恢复刷新。
- **iPhone**：系统限制同时登记的提醒数量，App 会先登记最近的一批，之后每次打开或被系统唤醒时续上。
- **Windows 和 Linux**：提醒由托盘程序发送，想开机后也能收到，请打开开机启动（Linux 上叫「登录时启动」）。
- 不想让 App 常驻，可以用「更多 → 导出到日历（iCal）」把提醒交给系统日历。

国产安卓系统常会限制后台，需要手动放行：

| 系统 | 需要的设置 |
| --- | --- |
| 小米、红米、POCO 的 MIUI / HyperOS | 允许自启动，省电策略选「无限制」。必要时在最近任务里把 SuperJLU 加锁。 |
| 华为 EMUI、荣耀 MagicOS | 应用启动管理改为手动，允许自启动、关联启动和后台活动。 |
| OPPO、真我、一加的 ColorOS 系列 | 允许自启动和后台运行。必要时在最近任务里加锁。 |
| vivo、iQOO 的 OriginOS | 在 i 管家允许自启动，在电池设置里允许后台高耗电。 |
| 三星 One UI、魅族 Flyme | 三星把应用加到「从不休眠的应用」。魅族允许自启动和后台运行。 |

设置页的名称会随系统版本变化。按上面设置后仍不刷新，欢迎带上手机型号和系统版本到 [Issues](https://github.com/sweetcornna/SuperJLU-atlas/issues) 反馈。

</details>

### 每个平台都像它自己

五端用同一套内容和计算逻辑，导航和控件跟随各自的系统：

- **iPhone 和 Mac**：iOS 26、macOS 26 起，标签栏、菜单和侧边栏用系统的 Liquid Glass；更早的系统显示同样布局的普通样式。
- **Android**：Material 3，Android 12 起容器颜色跟随壁纸，Android 14 起支持预测性返回。
- **Windows / Linux**：控件分别按 Fluent 和 GNOME 的样式。

深浅色跟随系统，也可以单独设置；字号可以放大到 200%。

<p align="center">
  <img src="docs/rewrite/shots/final/windows-dark-schedule.webp" alt="Windows 上的课表（深色），带调课、停课和自定义课程标记" width="94%">
</p>

## 下载安装

到 [Releases 页面](https://github.com/sweetcornna/SuperJLU-atlas/releases/latest) 下载对应平台的文件，`<版本>` 是版本号。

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

**第一次打开被系统拦住？** 每个版本的发布说明里都写明了签名情况。请先确认文件来自本仓库。

- **macOS**：未经 Apple 公证的版本，请到「系统设置 → 隐私与安全性」点「仍要打开」。
- **macOS 登录或启动时提示钥匙串无法访问**。请从菜单栏选择「SuperJLU → 允许访问钥匙串…」。确认系统弹窗显示的是你信任的 SuperJLU 后，按提示解锁。要让后续静默读写也能成功，请选择「始终允许」。回到应用重试登录，或在启动失败页点「重新启动」。重置数据无法恢复钥匙串权限。[Apple 的钥匙串授权说明](https://support.apple.com/zh-cn/guide/mac-help/kychn002/mac)
- **Windows**：未签名的 `superjlu.exe` 可能触发 SmartScreen 提示，核对 SHA-256 后再运行。未签名的 MSIX 装不上，请用便携版。

<details>
<summary><a id="校验下载的文件"></a>核对下载的文件（SHA-256）</summary>

每个版本都附带 `SHA256SUMS`。把它和安装包放在同一个文件夹里，再运行：

- Linux：`sha256sum -c SHA256SUMS`
- macOS：`shasum -a 256 -c SHA256SUMS`
- Windows（PowerShell）：`Get-FileHash -Algorithm SHA256 .\superjlu.exe`，把输出的值和 `SHA256SUMS` 或下载表里对应的值逐字核对

只下载了一个安装包时，`-c` 会把其他没下载的文件报告为缺失。这时单独计算那一个文件（Linux 用 `sha256sum 文件名`，macOS 用 `shasum -a 256 文件名`），再和表里的值核对即可。

</details>

### 登录

1. 点课表页的「登录并同步」。账号是你的**吉大邮箱前缀**（`@` 前面那部分），不是学号。
2. 连着校园网选「校园网直连」，在家或用流量时选「校外 WebVPN」。
3. 到微信「智慧吉大」的「统一身份认证」消息里查看验证码，填进去。

想先看看效果，点课表页的「先看看演示」，用内置的示例数据体验各个页面，不联网。

## 从 v1 升级

旧版的「检查更新」找不到 Atlas，请到 [Releases 页面](https://github.com/sweetcornna/SuperJLU-atlas/releases/latest) 手动下载。装好以后，桌面版和 Android 版会自动检查新版本，iPhone 由 TestFlight 更新。

- **桌面版（Windows、macOS、Linux）**：第一次启动时会自动读取旧版数据目录里的课表修改与设置。旧文件只读不删，旧版可以继续保留。
  - Windows 读取 `%USERPROFILE%\.config\jlu-toolkit`。
  - Linux 读取 `~/.config/jlu-toolkit`（设置了 `XDG_CONFIG_HOME` 时读取其下的 `jlu-toolkit`）。
  - macOS 优先读取 `$XDG_CONFIG_HOME/jlu-toolkit`；从访达（Finder）启动时，查找 `~/.config/jlu-toolkit` 和 `~/Library/Application Support/jlu-toolkit`。读取旧版密钥时，系统可能弹出钥匙串授权提示。
- **手机**：Android 版 Atlas 是新包名的新应用，不会覆盖旧版，也读不到旧版的数据。先在旧版里「导出课表修改」，再到 Atlas 的「更多 → 数据与备份 → 导入课表修改」选择备份文件（`superjlu-schedule-edits.json`）或粘贴备份文本。导入前会先预览，导入后可以撤销一次。确认无误后，可以自行卸载旧版。iPhone 版是全新的 App，没有旧数据需要迁移。
- **旧版的登录需要重新完成一次。** 旧登录不能直接沿用。重新登录后，成绩、课表、考试等会从教务重新同步。如果旧版的课表修改无法确认属于当前账号，Atlas 不会自动并入，「更多 → 数据与备份」会给出提示：先退出登录，「导出课表修改」，再登录这个账号「导入课表修改」。

## 隐私与数据

SuperJLU 不收集、不上传任何个人数据。App 只连接吉林大学及附属医院的官方网站、学校 WebVPN，以及 GitHub（桌面版和 Android 版检查新版本时匿名读取发布信息）。完整说明见 [隐私说明](docs/privacy.md)。

账号、密码、登录会话和同步下来的数据用 AES-256-GCM 加密存成文件，密钥交给系统的钥匙串、Keystore 或凭据管理器保管。在「更多」的账号页可以随时退出登录，并选择同时删除保存的密码。

<details>
<summary>各平台的数据存在哪里、怎么彻底删除</summary>

| 平台 | 主密钥存在哪里 | 加密档案存在哪里 | 其他本机文件 |
| --- | --- | --- | --- |
| Windows | Windows 凭据管理器，服务名 `SuperJLU.Atlas`，用户名 `storage-key` | `%LOCALAPPDATA%\SuperJLU\Atlas`。便携版和 MSIX 共用，卸载 MSIX 后仍会保留 | 托盘用的课表快照和提醒计划加密保存在同一目录；非敏感偏好不加密 |
| macOS | 登录钥匙串，服务 `io.github.sweetcornna.superjlu`，账户 `storage-key` | `~/Library/Application Support/io.github.sweetcornna.superjlu`，App 和自带的命令行共用 | 菜单栏用的课表快照 `widget-snapshot.json` 和非敏感偏好不加密 |
| Linux | Secret Service（例如 GNOME Keyring），服务 `superjlu-atlas` | `~/.config/superjlu-atlas`（设置了 `XDG_CONFIG_HOME` 时在其下）；Flatpak 版在它沙箱内的配置目录 | 托盘快照、提醒计划和通知记录是仅本人可读写（权限 0600）的不加密缓存；非敏感偏好不加密 |
| Android | 主密钥由 Android Keystore 里的密钥包裹，包裹后的文件放在应用私有目录 | 应用私有目录，不参与云备份和换机迁移 | 小组件快照和提醒计划加密保存；非敏感偏好不加密 |
| iPhone | App 私有的钥匙串访问组，只在这台设备上、首次解锁后可用 | App 容器内的「应用程序支持」目录，不进入备份 | 小组件快照通过共享钥匙串访问组交给小组件；非敏感偏好不加密 |

手机上卸载 App 会删除应用数据。电脑上卸载不会删除数据目录，需要时请按上表手动删除目录和对应的钥匙串或凭据条目。

</details>

## 常见问题

**研究生能用吗？**
目前只支持本科生教务。

**在校外能用吗？**
能。登录时选「校外 WebVPN」，之后也可以在「更多 → 网络与连接」里切换。连不上时点「检测连接」，它会告诉你该用哪种方式。

**数据不是最新的？**
点页面右上角的同步按钮（课表页在「⋯」菜单里）。电脑上也可以按 <kbd>⌘R</kbd> / <kbd>Ctrl+R</kbd>。

**算出来的绩点和教务不一样？**
App 按所选规则换算，部分规则还没对照学校正式文件核实。可以把规则换成「教务单科绩点」，或者到「学业」页看教务官方绩点。

**Linux 上打不开？**
AppImage 需要系统自带 GTK 4 和 WebKitGTK 6.0，缺少时改用 deb 或 Flatpak；Ubuntu 24.04 上也建议用 deb 或 Flatpak。另外需要一个可以解锁的 Secret Service（例如 GNOME Keyring）来保存密钥。

**还有问题或想法？**
欢迎到 [Issues](https://github.com/sweetcornna/SuperJLU-atlas/issues) 反馈。安全问题请按 [安全策略](SECURITY.md) 私下报告。

## 微信小程序（实验版）

[`wechat/`](wechat/README.md) 是原生微信小程序，可以离线查看课表、成绩、考试等数据，计算口径和 App 一致。它还没有通过微信审核上架，目前要用微信开发者工具运行。数据由你在手机浏览器里登录学校网站后，用书签读取并粘贴导入，不经过任何自建服务器。步骤和已知限制见 [小程序说明](wechat/README.md)。

## 给开发者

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

<details>
<summary>和 v1.3.4 的性能对比</summary>

| | v1.3.4 | Atlas 2.0 |
| --- | ---: | ---: |
| Windows 程序 | 23.9 MB | 1.1 MB |
| Windows 启动到窗口可见 | 4.8 s | 0.48 s |
| Windows 内存（工作集） | 799 MiB | 314 MiB；仅托盘 25 MiB |
| Android 启动到内容稳定 | 2.8 s | 1.4 s |
| Android 内存（PSS） | 94 MB | 49 MB |
| 全量同步（校园网 30 ms 延迟） | 2.1 s · 64 次请求 | 0.20 s · 28 次请求 |
| 登录（校园网 30 ms 延迟） | 0.42 s · 12 次请求 | 0.29 s · 10 次请求 |

安装后的耗时和内存是 2.0.0 的实测中位数，后续版本没有全部重测。测量方法见 [baseline.md](docs/rewrite/baseline.md)。

</details>

## 特别鸣谢

- **[@Runa-Asahi](https://github.com/Runa-Asahi)**：SuperJLU 原作者（[原仓库](https://github.com/Runa-Asahi/SuperJLU)，MIT 许可）。
- **[@Aohpup](https://github.com/Aohpup)**：成绩加权分析、模板与导入等（[PR #44](https://github.com/Runa-Asahi/SuperJLU/pull/44)、[#45](https://github.com/Runa-Asahi/SuperJLU/pull/45)、[#67](https://github.com/Runa-Asahi/SuperJLU/pull/67)、[#81](https://github.com/Runa-Asahi/SuperJLU/pull/81)、[#85](https://github.com/Runa-Asahi/SuperJLU/pull/85)）。
- **[@Dramadan-wow](https://github.com/Dramadan-wow)**：微信小程序端（[PR #82](https://github.com/Runa-Asahi/SuperJLU/pull/82)）。

欢迎关注他们的 GitHub ⭐ 第三方代码的许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

---

<p align="center"><sub>SuperJLU 是同学自发开发的开源项目，与吉林大学官方无关。</sub></p>
