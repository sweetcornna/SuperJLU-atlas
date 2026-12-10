# 05 · 结果（2026-12-09）

> 分支 `redesign/route1`（基于 rewrite/v2 419d3fc，未推送）。方案见 04-plan.md，路线依据见 03-route-decision.md。

## 1. 路线：R1（共享 Web UI 深度原生化）

判定规则测量前写定（03-route-decision-rule.md），数据在 03 与 `data/route-bench-2026-12-09.json`。要点（iOS 模拟器，同一组 XCUITest 真触摸）：

| | 现状 UI | **R1** | R2 SwiftUI 原型 | R3 混合 |
|---|---|---|---|---|
| 翻周掉帧（rAF / CADisplayLink） | 2.7–2.9% | **0.5–0.7%** | 7.9–8.3% | 7.3–7.7% |
| sheet 开合掉帧（录屏） | 4.7–5.1% | **3.4%** | 1.9–4.6% | 3.4–8.3% |
| 冷启动到内容（中位） | 832 / 720 ms | **835 / 706 ms** | 451 ms | 525 ms |
| 内存 footprint | 20 + 35 MB | **20 + 35 MB** | 39 MB | 42 + 24 MB |
| 九页 UI 要写几套 | 1 | **1** | 4（SwiftUI / Compose / WinUI 3 / GTK4），展示逻辑每端重写 | 2 |

R1 的流畅度过线（比原生原型还少掉帧），R2 只在启动与内存上占优（约快 400 ms、省约 30% 内存，来自不起 WebContent 进程），不满足规则里“R1 调优后仍明显掉帧”的前提，而且要四套 UI 工具包，所以选 R1。R2 的启动优势可以由宿主预热 WebView 去追（03 §3 的清单）。

## 2. 底线核对

| 底线 | 结果 |
|---|---|
| 功能一个不少、数据与计算不变、core 不分叉 | `git diff rewrite/v2 -- packages/core` 为空；只改 packages/ui、packages/design、文档与原生验收脚本。被合并或挪位置的入口逐项在 e2e 里找到新入口（§6 行为变化） |
| `npm test` | 全过：core 877、design 20、sim 22、ui 单测 134 × 3、e2e 205（最后一轮在 HEAD 上跑 ui 单测与 e2e；core / design / sim 在只改 UI 与文档之前的上一轮已全过） |
| `npm run typecheck` / `typecheck:real` | 通过 |
| smoke（真实核心） | `smoke:real` 四个组合（Chromium / WebKit × iOS / Windows）全过：CSP 零违规、零外部请求、零控制台错误 |
| 原生测试 | 本机：Apple XCTest macOS 61（1 跳过）、iOS 模拟器 60 全过（iOS 直接调 `xcodebuild test` 跑：仓库脚本 `scripts/release/test-apple.sh` 挑模拟器时解析本机运行时名会崩，CI 上不受影响）。CI（Atlas CI，合入 rewrite/v2 的 16170bf）：android（构建 + JVM 测试 + 小组件清单）、windows / package、windows / smoke、linux / shell、apple (macOS)、apple (iOS) 全部通过；apple (iOS) 在 16170bf 和 d6cf3ba 上第一次都失败、重跑通过：两次分别是 `Round3Tests.testUIFailedRPCRevealsWebErrorPage` 和 `BridgeTests.testProductionBootErrorConfirmationClearsUnreadableArchiveAndReloads`（后者加载正式 UI），报的是同一个 WebKit 错误 `InvalidTransition { phase: idle, targetPhase: failed(deinit) }`。改版前的 419d3fc 在 CI 上也出过同一错误（run 48240739107），通过时 R7A-1 启动错误页耗时改版前后都是约 1.4 秒，本机两条各跑 5 次全过，所以按 CI 模拟器的偶发失败看待，根因没查到。Android / Windows 验收脚本里改版后变了的选择器已同步修改 |
| 对比度 | 令牌对比度测试（design.test）与页面级对比度审计（e2e r4，含新的范围菜单）通过；新增颜色组合都用令牌里已核过的 ink / ink2 / ink3 / accent |
| 触控目标 | 手机上量了以下状态里的所有可点元素（iPhone 44 pt / Pixel 48 dp）：九个主页面、课程详情 sheet、计算范围 sheet、通知范围菜单、学业状态菜单、考试行菜单、教室查询后、通知详情、账号子页、登录 sheet，并与改版前同一脚本对比。量出的 4 处变小（周次按钮、sheet 关闭钮、登录连接方式分段、Android 课程详情“编辑”宽 47）都已修，修后**这些状态里没有一个比改版前小**；改版前偏小、这次被去掉的：成绩三个筛选胶囊（34 px）、学业分段控件（30 px）、通知芯片行（36 px）、课表上 / 下一周按钮（36 px 宽）、已结束考试折叠行（32 px）。改版前就偏小、这次没动的见 §7 第 5 条 |
| 键盘可达 | 现有键盘 / 焦点相关 e2e 全过（翻周方向键与 T、浮层焦点、sheet 中档里 Tab 走到底部行会自动展开）；范围按钮是原生 button，菜单沿用原有菜单组件的键盘处理，本轮没有为它单独加键盘用例 |
| 减少动态效果 | 弹簧全部直接落位、翻周按钮 / 方向键直接换周、手势仍可用。除 motion.test 外的全部 e2e 都在减少动态效果下跑（功能在该模式下全部可用）；“直接落位”本身没有单独断言 |
| 200% 字号 | 九个状态都有 iPhone 200% 截图（final/iphone15-light-text200-*，改版前只有课表、成绩两张）；账号子页另外预览过。本轮修了两处：“正在上”横条折行时标签对齐、列表行箭头单独掉到下一行 |
| 性能 | `npm run perf` 新旧交替各两轮，全部在噪声内（见下表） |
| 体积 | **未达标**：见 §2.1 |
| 商标 | 只借视觉语言：系统字体栈、自有 SuperJLU 标志与图标，没有任何 Apple / Anthropic / Claude 的商标、logo、星芒或专有字体 |

### 2.1 性能与体积（brotli）

| | 改版前（rewrite/v2） | 改版后 | 变化 |
|---|---|---|---|
| 首帧（iPhone 尺寸、CPU 4× 降速，两轮中位） | 171.6 / 161.2 ms | 165.6 / 161.0 ms | 持平 |
| tab 切换 / 翻周（同上） | 6.1–6.2 / 7.7–7.8 ms | 6.0–6.2 / 7.2–7.4 ms | 持平 |
| 首次进入成绩 200 门（手机，主线程合计） | 172.9 / 170.7 ms | 185.5 / 144.7 ms | 噪声内 |
| 首屏（mock 核心构建） | 45.0 KB | 47.3 KB | **+2.3 KB** |
| 总计（mock 核心构建） | 126.0 KB | 131.4 KB | **+5.4 KB** |
| 启动必需（真实核心，smoke:real） | 85.7 KB | 88.0 KB | **+2.3 KB**（目标 100 KB 内） |

体积“不比现在差”没做到。路线没变，所以不适用“换路线重定预算”那条；构建预算从 45 / 126 调到 47.5 / 132 只是为了让闸门继续拦后续回归，不代表这条底线达成。增量来自弹簧引擎（motion.ts，+2.6 KB 原始）、跟手翻周（+2.3）、iOS 可交互返回与推入转场（+1.3）、导航栏大标题收起（+0.7）；浮层拆成懒加载块、删掉 --hero / --rise 与芯片样式抵掉了一部分。能继续压的方向：把 WeekPager 的拖动分支拆成首次触摸时再加载。

## 3. 改了哪些页面

| 页面 | 改了什么 | 提交 |
|---|---|---|
| 外壳 | iOS 左缘右滑返回（跟手、可中途反悔、下层页视差）、弹簧推入 / 出栈、Android 共享 X 轴转场；导航栏大标题随滚动收起；底栏选中改为强调色图标 + 淡中性底；去掉切 tab 时的入场上浮动画 | 0c7237e、03b9a6e |
| 浮层 | sheet 两档（中档 56% / 全高），跟手拖动、按速度吸附、下拉关闭；实现拆成懒加载块；关闭钮触控区 44 / 48 | 71604ad、602bfb2 |
| 课表 | 跟手分页翻周（拖过一半或快划翻，斜划 / 轻扫弹回，翻页途中可接住，连按排队）；表头“星期 + 日”、今天实心圆；“正在上”改成细横条；导航栏“第 N 周 ⌄”是周次选择 | 4d634f1、ba1a29f、a44a5a4 |
| 课程详情 | 分组列表（地点 / 教师 / 周次 / 调课），操作行在下 | 4d634f1 |
| 成绩 | 平均学分绩点是 display 主数字；方案、规则、学期三个胶囊合并成一个“计算范围 ⌄”按钮 → sheet | 002c2d0、7bbb151 |
| 考试 | 页首“下一场 / 7 天后”主数字（无卡片）；其余为即将开考 / 时间待定 / 已结束（折叠）分组列表；每行下载图标改为行菜单“加入日历”，导出全部与同步进“⋯” | 39254e2 |
| 学业 | 已修学分主数字 + 4 px 进度条；官方绩点改分组列表（桌面右栏吸顶）；五段分段控件改成“全部 · 26 门 ⌄”范围菜单；状态用文字色代替徽标 | 8e855c4、0c88826 |
| 教室 | 手机上查到结果后条件收成一行摘要按钮（写的是这份结果的条件）；记住了校区时进入页面自动按上次条件查一次；结果行去阴影 | 4a88eba、e419c72 |
| 通知 | 芯片行改成“全部通知 ⌄”范围菜单（未读 / 订阅命中 / 各频道带计数）；行内元信息合成一行（置顶 · 来源 · 订阅 · 单位）+ 右侧时间；列表去边框阴影，桌面限宽 760 | 4121d2a、10b8eff |
| 更多 | 顶部账号行 → “账号”子页（验证教务会话、退出登录）；外观与提醒合并；“校外需 WebVPN”改成行副标题；桌面限宽 640 | 7ef0d5e、44505de |
| 登录 | iOS 账号 / 密码改为行内标签的分组输入；连接方式挪到输入组下方；手机去掉“取消”（sheet 可下拉 / ×） | 57487ef、da8fc1b |

## 4. 截图与录屏（docs/rewrite/shots/）

- `before/`（改版前）与 `final/`（改版后）各 74 张，同名对照：`<设备>-<主题>-<状态>.webp`，设备 iphone15 / pixel8 / macos / windows，主题 light / dark，状态 schedule、sheet（课程详情）、grades、exams、academic、rooms、notices、more、login，另有 `iphone15-light-text200-{schedule,grades}`。例：`before/iphone15-light-grades.webp` ↔ `final/iphone15-light-grades.webp`。
- `recordings/ios-r1-gestures.mp4`（最终构建，iOS 模拟器真触摸，31 s）：慢拖 40% 松手回弹 → 拖过一半翻周 → 打开课程详情、从内容区下拉关闭 → 成绩“计算范围”sheet 上拉到全高、下拉回中档、再下拉关闭 → 打开一条通知、左缘右滑一小段回弹、再滑过一半返回。
- `recordings/ios-compare-before-r1-r2.mp4`：选路线阶段的三栏对比（左：改版前；中：当时的 R1，只改了课表 / 成绩；右：R2 SwiftUI 原型），用于 03 的录屏帧统计。
- 两段录屏底部的“本机数据无法解密，已重置”是原型宿主在模拟器钥匙串上的提示，与 UI 无关。

## 5. 令牌改了什么（packages/design/tokens.json → 各端生成物）

| 令牌 | 改动 | 生成物 |
|---|---|---|
| `motion.spring` | 新增 ios / android / desktop × nav / sheet / snap / fade（response + damping） | TS `spring`、Swift `SJSpring`、Android `sj_spring_*_{damping,stiffness}` |
| `motion.gesture` | 新增 sheetMedium 0.56、parallax 0.3、androidEnter 0.15、androidUnder 0.1、desktopEnter 24 | TS `gesture`、Swift `SJGesture`、Android `sj_gesture_*` |
| `layout` | 新增 navBarIos 44、navBarAndroid 64、navBarDesktop 52、edgeSwipe 24 | CSS `--l-*`、TS、Swift、Android、C 头 |
| `type.display` | 新增 56/60（手机）、48/52（桌面）衬线 600，整页唯一主数字 | CSS `--fs/lh/fw-display`、Swift、Android、小程序 |
| `shadow.*.edge` | 新增 iOS 推入页左缘阴影（浅 / 深） | CSS `--sh-edge` |
| CSS `--hero` / `--rise` | 删除（base.css 里的派生变量，不在 tokens.json） | — |

C 头文件没有生成弹簧 / 手势常量（托盘等 C 代码不做动画），与 04 §6 的写法不同。设计语言文档已同步（design-language.md §1、§3、§4、§5、§7、§9、§10）。

## 6. 行为变化（功能都在，入口变了）

- 课表：慢慢拖过一半也会翻周（以前只认快划）；减少动态效果下翻周直接换；页标题从“课表”变成“第 N 周 ⌄”（点开选周），表格左上角不再显示月份。
- 课程详情：“修改”变成 sheet 标题栏右侧的“编辑”。
- 成绩：方案 / 规则 / 学期三个胶囊合并进“计算范围”sheet。
- 考试：下一场不再重复出现在列表里；单场下载改到行菜单，导出全部与（手机上的）同步进“⋯”。
- 学业：操作在导航栏；状态筛选从分段控件变成菜单。
- 教室：手机上查询后条件收起；记住了校区时进入页面会自动查一次（会访问教务系统；离线、会话过期、首次使用时不自动查）。
- 通知：芯片行变成菜单，不能再“再点一次取消筛选”（菜单里选“全部通知”）。
- 更多：验证教务会话、退出登录挪到“账号”子页。
- 登录：手机上没有“取消”按钮（下拉或点 × 关闭）。

## 7. 没做到位的

1. **体积**超出改版前（§2.1），底线未达成。
2. **R2 的启动与内存优势**还在（模拟器上快约 400 ms、省约 30%）；宿主预热 WebView 没做。
3. **没测到的平台**：Android、Windows、Linux 没有帧率 / 启动数据（原生测试只在 CI 上跑过，见 §2）；macOS 只有 headless WebKit 参考值；所有帧数据来自模拟器，只能作路线间相对比较。
4. **和 04 方案的偏差**：
   - 通知页头仍是两个图标（刷新、频道与订阅），没有收成“⋯”；置顶没有单独分组（行内“置顶 ·”前缀）；搜索框不随滚动收起。
   - 更多页只合并了“外观与提醒”，没有按“数据 / 连接 / 关于”重组。
   - 登录：Android 没有改成填充式输入框；连接方式仍是分段控件，不是“连接方式 自动 ›”一行。
   - 学业课组展开没有高度弹簧（直接展开）。
   - 教室：手机条件是页内折叠，不是 sheet；桌面左栏条件没改成紧凑列表，1280 × 800 窗口里“查询空教室”按钮在首屏以下（final/macos-*-rooms 截图里页面是滚下去的状态）。
   - 没做下拉刷新；iOS 底栏仍是 Web 画的玻璃，不是系统 tab bar。
5. **改版前就偏小、这次没动的触控目标**：教室日期 / 节次 / 校区 / 楼宇 / 座位芯片（36 px）、教室结果排序分段（30 px）、更多与登录里的分段控件（iOS 36 px、Android 40 px）、开关（51 × 31，所在行不是点击区）、搜索框（42 px）、登录密码“显示”按钮（30 px）、通知详情“打开原文 / 复制链接”（30 px）。
6. 两段录屏都只有 iOS；Android 返回键、桌面键盘的动效没有录屏。
7. 截图里的 macOS / Windows 教室页和 Pixel 学业页是滚动后的状态：截图脚本要点“查询空教室”、展开第一个课组，Playwright 会先把它们滚进视口（教室这一点就是第 4 条说的桌面问题）。

## 8. 过程说明

- 改版前的体积、性能与触控基线是在 rewrite/v2 419d3fc 的检出上用同一套脚本（build、smoke:real、perf、触控审计）测的，只写了被 git 忽略的 `packages/ui/dist`。
- 原型在本地分支 `proto/proto-swiftui`（含测量与录屏用的 BenchFlow.swift）、`proto/proto-compose`、`proto/proto-desktop`，没有推送。
