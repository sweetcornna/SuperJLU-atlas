# SuperJLU Atlas 重写计划 v2（反思后，开发依据）

## 0. 目标与量化口径
| 目标 | 口径（新旧同条件） | 基线 |
|---|---|---|
| 体积 | 各端安装包字节数；运行时 RSS/PSS | APK 40.1 MB，EXE 23.9 MB，Android PSS 121 MB |
| 启动 | 冷启动到首屏内容稳定（截屏差分）+ 宿主 ui.ready 打点 | Android 2.7–3.0 s |
| 登录/同步 | 模拟器 packages/sim（录制样例 + 注入 RTT 30/80 ms），统计耗时与 HTTP 往返数 | 待测（旧 Python 核心对模拟器） |
| 页面切换/查询 | Playwright 同一 WebView 引擎，performance.now 打点 | 待测 |
| Widget 刷新 | 原生侧从快照到 RemoteViews/Timeline 的耗时 | 待测 |
| bug | 台账 docs/rewrite/bugs.md：已知 + 新发现，逐条复现测试 → 修复 | 1 败测 + B1–B58 + UI B1–B20 + S1–S5 + 文档 7.2/7.3 |
网络往返受学校服务器约束，报告里分开写"可控部分"和"受网络限制部分"，不夸大。

## 1. 架构
- packages/core：TypeScript、零运行时依赖（允许 vendored 微依赖：fflate inflate），可直接被 Node 26 type-stripping 运行测试。构建：ESM（WebView）、IIFE（JavaScriptCore/隐藏 WebView2 无界面宿主）、CJS ES2017（微信小程序）。
- packages/ui：Preact + @preact/signals + esbuild，单份前端，按 AppInfo.platform 切换导航与交互；首屏只加载课表所需代码，其余按 tab 懒加载；构建产物 brotli 后目标 < 120 KB。
- packages/design：tokens.json → CSS / WXSS / Swift / Android XML / C 头文件；Claude Desktop 视觉语言（暖白/暖炭灰、陶土橙强调色、衬线标题 + 系统无衬线正文、细边框少阴影、克制动效），不使用 Anthropic/Claude 商标与 logo。不打包 CJK 字体。
- packages/sim：Node 零依赖学校模拟器（CAS 含图形码+微信码两步、EMAP 各接口、WebVPN 前缀路由、OA/学院页面），数据来自 tests/fixtures 与合成数据，可注入延迟/错误/限流。所有自动化测试、E2E、性能对比都打它，不碰真实学校系统。
- 宿主契约：packages/core/src/host.ts（HostBridge）；核心 API：packages/core/src/api.ts。v1 冻结，改动需主 Agent 批准。
- apps/apple（XcodeGen）：iOS App + WidgetKit 扩展 + macOS App（菜单栏常驻）+ superjlu CLI/MCP（JavaScriptCore）。Keychain 主密钥兼容 v1 条目 jlu-toolkit/storage-key（仅 macOS）。
- apps/android：纯 Java、无 AndroidX/Kotlin；WebView + WebMessagePort 桥；AndroidKeyStore 包裹主密钥；AppWidget 原生按快照渲染（Chronometer 倒计时自走、整日列表在错过刷新时仍正确、setAndAllowWhileIdle 节点刷新 + updatePeriodMillis 兜底 + BOOT/TIME_SET/TIMEZONE 广播），通知；R8 全开，仅 arm64-v8a + armeabi-v7a 无 so。
- apps/windows：C++17 Win32 + WebView2（静态 loader）+ WinHTTP + 凭据管理器（兼容 Python keyring 的 jlu-toolkit/storage-key）+ BCrypt AES-GCM + 托盘 + Toast；MSIX（商店）与便携 exe 两种产物；superjlu.exe mcp 用隐藏 WebView2 跑核心。
- apps/linux：C + GTK4 + WebKitGTK 6.0（libsoup3 发请求、libsecret 兼容 keyring SecretService）+ StatusNotifier 托盘 + GNotification；deb / rpm / AppImage（体积如实报告）/ Flatpak；CLI/MCP 用 JavaScriptCoreGTK。
- wechat：保留原生小程序，复用 core 的 CJS 构建（解析、绩点、课表计算），样式改用 design 生成的 WXSS；存储改为 wx.setStorage({encrypt:true}) 并迁移旧明文键；导入后清空剪贴板。
- jlu_toolkit（Python）与旧 android/：冻结为差分测试参照实现，不再发布；最终版 README 标注 legacy。

## 2. 关键设计决定与理由
1. Cookie jar、CAS 状态机、DES/AES、解析都在 TS 核心：五端一致、可测；原生只做 raw HTTP（不跟随重定向、不存 Cookie）、加密存储、图片解码、通知、Widget。
2. 秘密：主密钥只在钥匙串/Keystore；JS realm 只加载自带代码（CSP script-src 'self'，无 eval、无远端脚本）；通知正文在 sandbox iframe（无 allow-scripts，CSP default-src 'none'; img-src blob: data:）里渲染；http 白名单由原生强制。比 v1（本机 HTTP + 长期令牌 Cookie）更强：没有本机端口、没有令牌。
3. 图形验证码：宿主 image.decodeGray（CGImageSource / BitmapFactory / WIC / gdk-pixbuf / 小程序 OffscreenCanvas）+ 核心模板匹配（沿用 digit_templates.json）。
4. 成绩导入：.csv（UTF-8/GB18030）、.xlsx（fflate + 最小 XML 读取）、.xls（BIFF8 最小读取器）全部在核心实现，体积 < 20 KB。
5. 绩点：一套函数服务所有界面/MCP/CLI；规则可插拔 jlu-2016 / jlu-new / reported（教务单科绩点），按入学年级 auto 选择并可手动切换；jlu-new 细则待用户提供官方文件，未核实前在 UI 标"未核实"。统一 v1 四套口径的差异（core.md §6.7）。
6. 迁移：桌面首启读取 ~/.config/jlu-toolkit（原生解密 JLUT1）→ 核心转换 → 新加密存储；不删除旧文件。Android 新包名（无旧签名），提供"从旧版导入课表修改"入口。iOS 全新。
7. 演示模式：内置 data/demo 等价数据，供 Beta 审核与截图（CAS 需微信码，审核员无法登录）。
8. iOS ATS：学校主机均 TLS1.2+/ECDHE/SHA-256（已探测），无需 ATS 例外；http-only 的学院站点通过 https 改写或在 UI 中外链打开。vpn.jlu.edu.cn 在本机握手被断开，需在校园网/真机复测。
9. 更新检查：桌面/Android 查 sweetcornna/SuperJLU-atlas Releases；iOS 不做应用内更新检查（TestFlight/App Store 负责）。

## 3. 目录所有权（避免返工与冲突）
| 路径 | 所有者 |
|---|---|
| packages/core/**（host.ts/api.ts 除外） | 后端（Codex gpt-6.2-sol xhigh） |
| apps/*/ 原生桥、网络、存储、构建配置、CLI/MCP 宿主 | 后端 |
| packages/ui/**、packages/design/** | 前端（Opus 5.5 xhigh） |
| apps/apple/Widget/*View*.swift、apps/android/res/layout|drawable|values*（widget/通知/启动页视觉）、托盘菜单文案与图标、wechat/miniprogram/**/*.wxml|wxss | 前端 |
| packages/sim、bench/、.github/workflows、签名、发布、docs/rewrite/** | 主 Agent |
| host.ts、api.ts | 主 Agent（变更走评审） |

## 4. 协作约定
- 每个子任务一个分支 + 独立 worktree：`.claude/worktrees/<name>`（已在 .git/info/exclude 忽略）；不得在 ~/project 顶层建目录。完成后主 Agent 合并到 rewrite/v2，合并后 git worktree remove。
- 不访问真实学校系统；需要样例就用 packages/sim 和 tests/fixtures。
- 每修一个 bug 先写能复现它的测试；新代码必须有单测；解析器必须有 fast-check 性质测试与模糊测试入口。
- 提交信息中文、小步提交；不得改动他人目录；不得提交任何密钥。
- 每个任务交付：改动清单、测试命令与输出、未完成项与风险。

## 5. 阶段
1. 契约冻结 + 骨架（本提交）。
2. 并行开发：核心 4 路（网络认证 / 教务数据 / 通知空教室学业 / 绩点课表 ICS 导入 MCP CLI 迁移演示）、外壳 4 路（Apple / Android / Windows / Linux）、前端 3 路（设计系统+外壳+课表 / 成绩学业考试 / 空教室通知更多登录）+ 小程序；主 Agent 同时做模拟器、旧版基线、CI。
3. 集成：五端真机/模拟器跑通 E2E（模拟器数据），性能体积测量，签名公证，TestFlight。
4. 多 reviewer 全量审 → 按分工修 → 复审，直到一轮无问题。

## 6. 风险
- 学校接口变化/真实环境差异（vpn TLS、微信码）只能在真机真实账号上最终确认 → 列为用户验收项。
- Windows 无本地机器：构建与 UI 测试走 GitHub Actions windows runner。
- jlu-new 绩点规则缺官方来源。
- App Store 名称占用、Beta 审核对"非官方"应用的要求。
