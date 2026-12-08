<!-- bench:begin（由 node bench/report.mjs 生成，勿手改） -->
# SuperJLU v1.3.4 基线测量（全部打学校模拟器，不访问真实学校服务器）

> 由 `node bench/report.mjs` 根据 `bench/results/v1-*.json` 生成；数值为中位数（括号内 最小–最大）。生成时间 2026-12-08T07:39:43.672Z。

## 0. 环境与口径

- 机器：Apple M5 Pro（15 核，24 GB），Darwin 27.0.0 arm64；Node v26.3.0；v1 Python 3.13.12 OpenSSL 3.5.5 27 Jan 2026（`uv run --frozen --extra captcha`，不改 uv.lock）。
- 测量时 1/5/15 分钟负载 13.32 / 13.58 / 11.33（同机还有其他 Agent 在构建，数值有噪声，看中位数）。git 57533c5。
- 学校侧全部由 `packages/sim` 模拟：每个 HTTP 请求固定延迟 RTT（不含 TCP/TLS 握手、服务端处理抖动），数据为真实规模合成学生（25 门课 / 80 条成绩 / 12 场考试 / 200 条通知 / 1030 间教室）。
- v1 进程隔离：HOME、XDG_CONFIG_HOME 指向 scratchpad 临时目录，JLU_TOOLKIT_NO_KEYRING=1；所有主机名解析被替换为模拟器，非回环地址一律拒绝（fail closed）；代理变量清空。
- 场景：`local-0`（RTT 0，只剩客户端 + 本机开销 = **可控部分**）、`campus-30`（校园网直连 30 ms）、`campus-80`（直连 80 ms）、`webvpn-80`（校外 WebVPN 路由，80 ms）。
- "往返数" = v1 进程发出的 HTTP 请求数（http.client.putrequest 计数，与模拟器侧计数交叉核对一致）；v1 用 urllib，每个请求新建一条连接（连接数 = 请求数）。

## 1. 主 Agent 已测（真机/构建产物）

| 指标 | v1 基线 | 方法 |
|---|---|---|
| Android APK 体积 | 40,074,210 B | 发布产物字节数 |
| Windows EXE 体积 | 23,854,816 B | PyInstaller 单文件 |
| Android 冷启动到内容稳定 | 2.70 / 2.95 / 2.99 s | 模拟器 sjlu35，截屏差分法 |
| Android 内存 | PSS 121 MB / RSS 290 MB | dumpsys meminfo |
| 源码桌面空数据启动 | 28–31 ms | 本地 UI 服务启动 |
| 首页 HTML | 246,482 B | GET / |
| pytest | 677 过 1 败（X1） | uv run pytest |
| Android 构建 | 9 分钟 | Gradle + Chaquopy |

## 2. 登录（密码 + 图形码自动识别 + 微信码）

一次完整登录 = 取登录页 → 提交 rsa → 二次认证页 → 取图形码 → 本地识别 → recheckcode 发微信码 → 提交微信码 → 回跳教务 → 预进入课表/成绩应用。微信码由模拟器控制面读取，**不计入耗时**（真实场景还要加用户看手机输入的时间）。

| 场景 | 总耗时 ms（进程内首次） | 总耗时 ms（热态） | 往返数 | 图形码尝试 | 密码步 ms | 发码步 ms | 验证步 ms |
|---|---|---|---|---|---|---|---|
| local-0 | 48（47–77） | 28（28–28） | 12（密码 2 / 发码 2 / 验证 8） | 1 | 11 | 22 | 15 |
| campus-30 | 424（414–437） | 410（401–421） | 12（密码 2 / 发码 2 / 验证 8） | 1 | 71 | 84 | 265 |
| campus-80 | 1,029（1,016–1,045） | 1,008（998–1,024） | 12（密码 2 / 发码 2 / 验证 8） | 1 | 172 | 195 | 665 |
| webvpn-80 | 1,108（1,098–1,143） | 1,091（1,074–1,160） | 13（密码 2 / 发码 2 / 验证 9） | 1 | 171 | 183 | 754 |

"进程内首次"包含 Pillow 与验证码模板的惰性导入（桌面版每次启动后的第一次登录都要付），"热态"为同一进程第二次登录。

## 3. 同步（v1 `sync_all` 全部模块）

| 场景 | 首次同步 ms | 往返数 | 再次同步 ms（学业缓存命中） | 往返数 |
|---|---|---|---|---|
| local-0 | 75（71–84） | 64 | 58（53–63） | 39 |
| campus-30 | 2,145（2,070–2,251） | 64 | 1,332（1,272–1,395） | 39 |
| campus-80 | 5,393（5,336–5,413） | 64 | 3,289（3,211–3,346） | 39 |
| webvpn-80 | 5,339（5,293–5,349） | 64 | 3,277（3,271–3,288） | 39 |

各模块（首次同步；term = 取当前学期，含其他模块内部再次调用的累计）：

| 模块 | local-0 ms | campus-30 ms | webvpn-80 ms | 往返数 |
|---|---|---|---|---|
| term | 6.1 | 197 | 498 | 6 |
| schedule | 2.8 | 96 | 247 | 3 |
| grades | 3.0 | 98 | 254 | 3 |
| exams | 2.6 | 101 | 248 | 3 |
| calendar | 2.7 | 102 | 247 | 3 |
| periods | 3.0 | 102 | 247 | 3 |
| official_gpa | 8.2 | 348 | 826 | 10 |
| completion | 8.8 | 328 | 828 | 10 |
| plan_courses | 15.5 | 594 | 1,482 | 18 |
| schedule_adjustments | 3.9 | 102 | 249 | 3 |
| oa_notices | 9.1 | 176 | 428 | 5 |

结果：课表 35 行（25 门）、成绩 79 条（80 行中 0 学分 1 条被 v1 丢弃）、考试 12、节次 11、官方绩点 official、学业课组 10、培养方案课程 60、调停课 3（应用 3）、校内通知 75 条（5 页；v1 全局刷新只取前 5 页，模拟器共 200 条）。

**可控 vs 网络受限**：local-0 首次同步 75 ms 是客户端 + 本机开销（可控部分）；campus-30 比它多出的 ≈ 2,071 ms ≈ 往返数 64 × 30 ms，属网络受限部分——新实现要快 100 倍，必须同时减少往返数（并行 / 复用会话 / 不重复进入应用和门户）而不只是优化本地代码。

## 4. 查询（本地）

| 项目 | 结果 |
|---|---|
| 绩点计算 `core.gpa`（79 条成绩） | 0.020（0.020–0.020） ms |
| `/api/data` 快照生成（`Store.snapshot`） | 1.87（1.80–4.57） ms，114,137 B |
| 通知搜索（本地缓存 75 条，关键词"通知"命中 71） | 0.97（0.82–1.01） ms |
| 空教室查询（无缓存：元数据发现 + 方案试探） | 1,102（1,081–1,108） ms，34 个往返，70 间 |
| 空教室查询（profile 缓存命中） | 98（96–98） ms，3 个往返 |
| 空教室查询（再次） | 99（98–100） ms，3 个往返 |

空教室查询含网络（RTT 30 ms）。v1 首次查询会把 4 个元数据模块 × 4 种取法全部试一遍，模拟器对其中不存在的返回 404：

- `GET https://iedu.jlu.edu.cn/jwapp/sys/kxjas/public/js/main.js`
- `GET https://iedu.jlu.edu.cn/jwapp/sys/kxjas/modules/kxjscx/kxjscx.js`
- `GET https://iedu.jlu.edu.cn/jwapp/sys/kxjas/modules/kxjscx.js`
- `GET https://iedu.jlu.edu.cn/jwapp/sys/kxjas/kxjscx/kxjscx.js`
- `GET https://iedu.jlu.edu.cn/jwapp/sys/kxjas/pages/kxjscx/kxjscx.js`
- `GET https://iedu.jlu.edu.cn/jwapp/sys/kxjas/kxjscx.js`
- `GET https://iedu.jlu.edu.cn/jwapp/sys/kxjas/index.js`
- `GET https://iedu.jlu.edu.cn/jwapp/sys/kxjas/config.js`
- `GET https://iedu.jlu.edu.cn/jwapp/sys/kxjas/router.js`
- `GET https://iedu.jlu.edu.cn/jwapp/sys/kxjas/public/js/index.js`
- `GET https://iedu.jlu.edu.cn/jwapp/sys/kxjas/public/js/config.js`
- `GET https://iedu.jlu.edu.cn/jwapp/sys/kxjas/modules/kxjscx/kxjscx.html`
- `GET https://iedu.jlu.edu.cn/jwapp/sys/kxjas/kxjscx/kxjscx.html`
- `GET https://iedu.jlu.edu.cn/jwapp/sys/kxjas/*default/config.json`
- `POST https://iedu.jlu.edu.cn/jwapp/sys/kxjas/modules/kxjas.do`
- `GET https://iedu.jlu.edu.cn/jwapp/sys/kxjas/modules/kxjas.do?*json=1`
- `GET https://iedu.jlu.edu.cn/jwapp/sys/kxjas/modules/kxjas.do`
- `POST https://iedu.jlu.edu.cn/jwapp/sys/kxjas/modules/kxjs.do`
- `GET https://iedu.jlu.edu.cn/jwapp/sys/kxjas/modules/kxjs.do?*json=1`
- `GET https://iedu.jlu.edu.cn/jwapp/sys/kxjas/modules/kxjs.do`
- `POST https://iedu.jlu.edu.cn/jwapp/sys/kxjas/modules/jscx.do`
- `GET https://iedu.jlu.edu.cn/jwapp/sys/kxjas/modules/jscx.do?*json=1`
- `GET https://iedu.jlu.edu.cn/jwapp/sys/kxjas/modules/jscx.do`

## 6. 内存（v1 桌面内核进程 RSS）

| 时点 | RSS |
|---|---|
| 启动后空闲（已登录、尚无数据） | 34.4（34.4–34.7） MiB |
| 全量同步后（UI 进程内 POST /api/refresh） | 41.6（41.5–42.6） MiB |
| 同步后再取 3 次 /api/data | 41.6（41.5–42.6） MiB |

这是源码运行的 Python 进程（macOS `ps -o rss`），不含浏览器/WebView 进程；Windows EXE（PyInstaller 解包）与 Android（Chaquopy + WebView，PSS 121 MB）更大，见 §1。

<!-- bench:end -->

## 7. 解读：v1 的时间花在哪里（手写，基于上表与模拟器按路径统计）

一次 sync 的 64 个往返按路径分（local-0，模拟器 `/__sim/stats` byPath）：

| 类别 | 往返数 | 说明 |
|---|---|---|
| 门户 `emaphome/portal/index.do` | 19 | 每个模块（甚至同模块内多次）都先 GET 门户"保活/确认会话" |
| 进入应用 `*/default/index.do` | 19 | wdkb 6、xywccx 6、xsfacx 4、cjcx 2、studentWdksapApp 1：同一应用在一次 sync 中被反复进入 |
| 数据接口（教务） | 21 | 去重后 16 个接口；`dqxnxq` 2 次、`grpyfacx` 3 次、`cxxsscfa` 3 次 |
| OA 通知列表 | 5 | 前 5 页 × 15 条 |

登录 12 个往返中，验证步 8 个：CAS 提交 → 回跳 iedu（2 次 `/`）→ 门户 3 次 → 预进入 wdkb、cjcx。

**结论（给新核心）**：
1. 64 个往返里约 60% 是"导航"（门户 + 进入应用），真正取数据的只有 21 + 5 个。会话内每个应用只进一次、去掉门户保活，sync 可降到 ≈ 6（进应用）+ 16（数据）+ 5（OA）≈ 27 个往返；同学期第二次 sync 还可以省掉学期/校历/培养方案。
2. v1 全部串行且每请求新建 TCP+TLS 连接（`http.client` 统计连接数 = 请求数）。模拟器默认不额外计握手（`connectRtts=0`），所以表中网络耗时 ≈ 往返数 × RTT 是**偏乐观的 v1 基线**；真实网络下 v1 每个请求还要多 1–2 个 RTT 握手，新实现复用连接的收益会比本表显示的更大。用 `--connect-rtts 2` 可以看这部分。
3. 互不依赖的模块（课表/成绩/考试/OA/学业）可并行：在 30 ms RTT 下，理论下限约为"依赖链深度 × RTT"（学期 → 进应用 → 数据 ≈ 3–4 个 RTT ≈ 0.1 s），而 v1 是 2.1 s。这一部分受网络约束，不能只靠本地代码优化达到。
4. 本地可控部分（local-0）：登录 28–48 ms、sync 75 ms、快照 1.9 ms、绩点 0.02 ms、通知搜索 1 ms——v1 本地计算已经很快，**新实现的主要收益在往返数与并行，而不是本地计算**。页面切换的 JS 同步耗时约 0.4 ms，双 rAF 读数被 60 Hz 帧率量化在 ~33 ms（两帧），说明 v1 切换 tab 本身不是瓶颈；首屏可交互 ~100 ms（源码桌面版，本机 HTTP），Android 冷启动 2.7–3.0 s 的大头在 Chaquopy/Python 启动而不在页面。
5. 空教室首次查询 34 个往返（≈1.1 s @30 ms），其中 23 个是元数据发现的探测（见 §4）；新核心应内置元数据或只取已知接口。
6. 体积：首页 HTML 246,482 B（gzip 76,620 B）每次启动全量下发；`/api/data` 同步后 114,137 B。新前端目标"brotli 后 < 120 KB 首屏 + 按 tab 懒加载"。

## 8. 存疑与不确定（如实标注）

- 延迟模型：每请求固定 RTT，不含握手、服务端处理时间、抖动、丢包；真实教务在选课季的服务端耗时可能远大于 RTT。新旧对比用同一模型，**比值**比绝对值可信。
- 模拟器行为取自 v1 代码与 fixtures，真实服务器的未知行为（会话过期后 XHR 的响应、OA 每页条数、错密锁定阈值、微信码有效期）是假设值，见 `packages/sim/README.md` "存疑"。
- 成绩 80 → 79：v1 `jwxt.row_to_grade` 对 `XF <= 0` 返回 None，0 学分课程的成绩行不进成绩列表（因此也不显示）。这里只记录现象，是否属于 bug 请主 Agent 判断后再决定是否进台账。
- 登录"进程内首次"与"热态"差 20 ms（local-0），主要是 Pillow 与验证码模板的惰性导入；源码桌面版第一次登录要付这部分，Android（Chaquopy）上会更大，这里没有测。
- 测量时同机还有其他 Agent 在构建（loadavg 7–14），min–max 区间反映了这部分噪声；网络场景的耗时主要由注入的 RTT 决定，受影响小。
- UI 套件在 macOS 上跑 Playwright 自带的 Chromium/WebKit（headless），不等于 Android WebView / WKWebView 真机；双 rAF 读数受 headless 帧率限制（60 Hz）。
- RSS 是源码运行的 Python 进程（macOS），不是 PyInstaller EXE 或 Android 进程。
