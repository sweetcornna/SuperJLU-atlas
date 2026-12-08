<!-- bench:begin（由 node bench/report.mjs 生成，勿手改） -->
# SuperJLU v1.3.4 基线测量（全部打学校模拟器，不访问真实学校服务器）

> 由 `node bench/report.mjs` 根据 `bench/results/v1-*.json` 生成；数值为中位数（括号内 最小–最大）。生成时间 2026-12-08T08:09:08.795Z。

## 0. 环境与口径

- 机器：Apple M5 Pro（15 核，24 GB），Darwin 27.0.0 arm64；Node v26.3.0；v1 Python 3.13.12 OpenSSL 3.5.5 27 Jan 2026（`uv run --frozen --extra captcha`，不改 uv.lock）。
- 测量时 1/5/15 分钟负载 10.63 / 15.27 / 15.44（同机还有其他 Agent 在构建，数值有噪声，看中位数）。git ba9a566。
- 学校侧全部由 `packages/sim` 模拟：每个 HTTP 请求固定延迟 RTT（不含 TCP/TLS 握手、服务端处理抖动），数据为真实规模合成学生（25 门课 / 80 条成绩 / 12 场考试 / 200 条通知 / 1030 间教室）。
- v1 进程隔离：HOME、XDG_CONFIG_HOME 指向 scratchpad 临时目录，JLU_TOOLKIT_NO_KEYRING=1；所有主机名解析被替换为模拟器，非回环地址一律拒绝（fail closed）；代理变量清空。
- 场景：`local-0`（RTT 0，只剩客户端 + 本机开销 = **可控部分**）、`campus-30`（校园网直连 30 ms）、`campus-80`（直连 80 ms）、`webvpn-80`（校外 WebVPN 路由，80 ms）。
- "往返数" = v1 进程发出的 HTTP 请求数（http.client.putrequest 计数；run.mjs 对每次迭代断言它与模拟器侧计数相等）；v1 用 urllib，每个请求新建一条连接（连接数 = 请求数）。

## 1. 主 Agent 已测（真机/构建产物）

以下数字由主 Agent 测得并提供，本任务未复测（方法栏只写任务书给出的信息）。

| 指标 | v1 基线 | 方法 |
|---|---|---|
| Android APK 体积 | 40,074,210 B | 主 Agent 提供 |
| Windows EXE 体积 | 23,854,816 B | 主 Agent 提供 |
| Android 冷启动到内容稳定 | 2.70 / 2.95 / 2.99 s | Android 模拟器 sjlu35，截屏差分 |
| Android 内存 | PSS 121 MB / RSS 290 MB | 主 Agent 提供 |
| 源码桌面空数据启动 | 28–31 ms | 主 Agent 提供 |
| 首页 HTML | 246,482 B | 主 Agent 提供；本基准实测 246,482 B |
| pytest | 677 过 1 败（台账 X1） | 主 Agent 提供 |
| Android 构建 | 9 分钟 | 主 Agent 提供 |

## 2. 登录（密码 + 图形码自动识别 + 微信码）

一次完整登录 = 取登录页 → 提交 rsa → 二次认证页 → 取图形码 → 本地识别 → recheckcode 发微信码 → 提交微信码 → 回跳教务 → 预进入课表/成绩应用。微信码由模拟器控制面读取，**不计入耗时**（真实场景还要加用户看手机输入的时间）。

| 场景 | 总耗时 ms（进程内首次） | 总耗时 ms（热态） | 往返数 | 图形码尝试 | 密码步 ms | 发码步 ms | 验证步 ms |
|---|---|---|---|---|---|---|---|
| local-0 | 60（59–80） | 37（35–69） | 12（密码 2 / 发码 2 / 验证 8） | 1 | 14 | 26 | 20 |
| campus-30 | 422（417–428） | 421（402–429） | 12（密码 2 / 发码 2 / 验证 8） | 1 | 72 | 86 | 265 |
| campus-80 | 1,040（1,019–1,059） | 1,029（997–1,047） | 12（密码 2 / 发码 2 / 验证 8） | 1 | 173 | 194 | 671 |
| webvpn-80 | 1,106（1,097–1,117） | 1,086（1,078–1,123） | 13（密码 2 / 发码 2 / 验证 9） | 1 | 172 | 185 | 747 |

"热态"为同一进程第二次登录（流程相同：同样 12/13 个往返、同样走二次认证）。两者之差推测主要来自 Pillow 与验证码模板的惰性导入（未单独测量），桌面版每次启动后的第一次登录都要付。

## 3. 同步（v1 `ui.refresh_from_jwxt`，即界面"刷新"的全量同步）

| 场景 | 首次同步 ms | 往返数 | 经 WebVPN | 再次同步 ms（学业缓存命中） | 往返数 |
|---|---|---|---|---|---|
| local-0 | 77（74–83） | 64 | 0 | 55（53–58） | 39 |
| campus-30 | 2,136（2,121–2,180） | 64 | 0 | 1,272（1,246–1,339） | 39 |
| campus-80 | 5,347（5,294–5,410） | 64 | 0 | 3,296（3,288–3,313） | 39 |
| webvpn-80 | 5,369（5,296–5,378） | 64 | 64 | 3,258（3,226–3,300） | 39 |

各模块（首次同步；term = 取当前学期，含其他模块内部再次调用的累计）：

| 模块 | local-0 ms | campus-30 ms | webvpn-80 ms | 往返数 |
|---|---|---|---|---|
| term | 6.0 | 194 | 501 | 6 |
| schedule | 3.0 | 96 | 249 | 3 |
| grades | 3.1 | 97 | 250 | 3 |
| exams | 2.8 | 99 | 249 | 3 |
| calendar | 2.7 | 98 | 247 | 3 |
| periods | 3.0 | 100 | 250 | 3 |
| official_gpa | 8.6 | 334 | 835 | 10 |
| completion | 8.8 | 332 | 827 | 10 |
| plan_courses | 16.5 | 597 | 1,493 | 18 |
| schedule_adjustments | 4.1 | 104 | 252 | 3 |
| oa_notices | 9.1 | 173 | 425 | 5 |

结果：课表 35 行（25 门）、成绩 79 条（80 行中 0 学分 1 条被 v1 丢弃）、考试 12、节次 11、官方绩点 official、学业课组 10、培养方案课程 60、调停课 3（应用 3）、校内通知 75 条（5 页；v1 全局刷新只取前 5 页，模拟器共 200 条）。

**可控 vs 网络受限**：local-0 首次同步 77 ms 是客户端 + 本机开销（可控部分）；campus-30 比它多出的 ≈ 2,059 ms ≈ 往返数 64 × 30 ms，属网络受限部分。新实现要明显缩短同步耗时，必须减少串行往返数（并行 / 复用连接与会话 / 不重复进入应用和门户），只优化本地代码最多省下 local-0 这一小块。

## 4. 查询（本地）

| 项目 | 结果 |
|---|---|
| 绩点计算 `core.gpa`（79 条成绩） | 0.020（0.010–0.020） ms |
| `/api/data` 快照生成（`Store.snapshot`） | 1.80（1.78–1.87） ms，114,137 B |
| 通知搜索（本地缓存 75 条，关键词"通知"命中 71） | 1.00（0.79–1.09） ms |
| 空教室查询（无缓存：元数据发现 + 方案试探） | 1,134（1,121–1,147） ms，34 个往返，70 间 |
| 空教室查询（profile 缓存命中） | 103（96–116） ms，3 个往返 |
| 空教室查询（再次） | 106（97–122） ms，3 个往返 |

空教室查询含网络（RTT 30 ms）。v1 首次查询（无 rooms_profile/rooms_meta 缓存）先进入应用，`emap.discover` 不论命中与否抓取全部 13 个候选视图脚本（上限 30），随后 `rooms.fetch_meta` 把 4 个候选模块（kxjscx/kxjas/kxjs/jscx）× 4 种取法（POST、GET ?*json=1、POST *json=1、GET）共 16 个请求全部发出并合并（命中后不停止）。下列地址在模拟器上 404（模拟器只实现 `kxjscx.do` 元数据与 `cxkxjs.do`；真实服务器上存在的视图脚本还会把其中引用的脚本继续入队，所以首次往返数是下限估计）：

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

## 5. 页面切换与首屏（Playwright）

7 个 tab：kb 课表 / cj 成绩 / xy 学业 / js 空教室 / ks 考试 / oa 通知 / sz 设置。ms = 点击→双 rAF；settledMs = 点击→页面内 fetch 全部完成→双 rAF。interactive = 导航开始→课表网格出现第一个课程块（#grid .cls）→双 rAF；layoutMs = 点击→强制样式与布局完成（不受帧率量化）。预置 localStorage 跳过成绩页首访说明弹窗。

浏览器：chromium 159.0.8154.6（bundled），webkit 27.2（bundled）（headless，视口 1280×860）。

| 数据集 | 首页 HTML B（gzip / br） | /api/data B（gzip / br） |
|---|---|---|
| demo | 246,482（76,620 / 63,471） | 15,257（2,710 / 2,163） |
| synced | 246,482（76,620 / 63,471） | 114,137（9,297 / 6,637） |

| 数据集 / 引擎 | 首屏可交互 ms | DOMContentLoaded ms | 切换：双 rAF ms | 切换：JS+样式布局 ms | 切换含数据加载 ms | 首次进入 tab（双 rAF）ms |
|---|---|---|---|---|---|---|
| demo / chromium | 92（91–95） | 38（35–41） | 33.3（32.8–33.6） | 1.40（0.70–2.60） | 66.6（66.1–66.9） | 33.3（29.6–33.4） |
| demo / webkit | 92（90–93） | 42（40–42） | 33.0（32.0–41.0） | 2.00（1.00–5.00） | 67.0（65.0–68.0） | 34.0（33.0–42.0） |
| synced / chromium | 93（91–96） | 40（35–44） | 33.4（31.6–35.1） | 1.60（0.80–4.70） | 66.6（65.4–68.2） | 33.4（30.7–34.0） |
| synced / webkit | 92（86–106） | 41（39–49） | 34.0（32.0–50.0） | 3.00（1.00–8.00） | 67.0（66.0–68.0） | 36.0（32.0–45.0） |

说明：headless 下 rAF 按 60 Hz 触发，双 rAF 读数下限约 2 帧（33 ms）；"含数据加载"在没有 fetch 时等于 4 帧（约 67 ms）；WebKit 的 performance.now 精度为 1 ms。

各 tab 稳态切换（点击→JS+样式布局完成，中位 ms；双 rAF 读数被帧率量化，见上表）：

| 数据集 / 引擎 | kb | cj | xy | js | ks | oa | sz |
|---|---|---|---|---|---|---|---|
| demo / chromium | 1.50 | 2.10 | 1.20 | 1.20 | 0.80 | 1.60 | 1.40 |
| demo / webkit | 3.00 | 4.00 | 2.00 | 2.00 | 1.00 | 3.00 | 2.00 |
| synced / chromium | 1.50 | 3.50 | 2.30 | 1.40 | 1.00 | 2.40 | 1.50 |
| synced / webkit | 3.00 | 7.00 | 4.00 | 2.00 | 1.00 | 4.00 | 2.00 |

页面脚本错误：无。被拦截的外部请求：无。

## 6. 内存（v1 桌面内核进程 RSS）

| 时点 | RSS |
|---|---|
| 启动后空闲（已登录、尚无数据） | 34.2（34.1–34.2） MiB |
| 全量同步后（UI 进程内 POST /api/refresh） | 41.5（41.2–41.6） MiB |
| 同步后再取 3 次 /api/data | 41.5（41.2–41.6） MiB |

这是源码运行的 Python 进程（macOS `ps -o rss`），不含浏览器/WebView 进程；Windows EXE（PyInstaller 解包）与 Android（Chaquopy + WebView，PSS 121 MB）更大，见 §1。

<!-- bench:end -->

## 7. 解读：v1 的时间花在哪里（手写，基于上表与模拟器按路径统计）

一次 sync 的 64 个往返按路径分（local-0，模拟器 `/__sim/stats` byPath）：

| 类别 | 往返数 | 说明 |
|---|---|---|
| 门户 `emaphome/portal/index.do` | 19 | `JwxtClient` 每次进入应用后都再 GET 一次门户（代码注释："部分部署会在此写入通用 Cookie"），与进入应用次数一一对应 |
| 进入应用 `*default/index.do` | 19 | wdkb 6、xywccx 6、xsfacx 4、cjcx 2、studentWdksapApp 1：同一应用在一次 sync 中被反复进入 |
| 数据接口（教务） | 21 | 去重后 16 个接口；`dqxnxq` 2 次、`grpyfacx` 3 次、`cxxsscfa` 3 次 |
| OA 通知列表 | 5 | 前 5 页 × 15 条 |

登录 12 个往返中，验证步 8 个：CAS 提交 → 回跳 iedu（2 次 `/`）→ 门户 3 次 → 预进入 wdkb、cjcx。

**结论（给新核心）**：
1. 64 个往返里约 60% 是"导航"（门户 + 进入应用），真正取数据的只有 21 + 5 个。会话内每个应用只进一次、去掉进入后的门户请求，sync 可降到 ≈ 5（进 wdkb/xywccx/xsfacx/cjcx/studentWdksapApp 各一次）+ 16（去重数据接口）+ 5（OA）≈ 26 个往返；同学期第二次 sync 还可以省掉学期/校历/培养方案。
2. v1 全部串行且每请求新建 TCP+TLS 连接（`http.client` 统计连接数 = 请求数）。模拟器默认不额外计握手（`connectRtts=0`），所以表中网络耗时 ≈ 往返数 × RTT 是**偏乐观的 v1 基线**；真实网络下 v1 每个请求还要多 1–2 个 RTT 握手，新实现复用连接的收益会比本表显示的更大。模拟器的 `connectRtts` 选项（`node packages/sim/src/cli.ts --connect-rtts 2`）可以看这部分（run.mjs 目前未暴露该参数）。
3. 互不依赖的模块（课表/成绩/考试/OA/学业）可并行：**假设学校服务器容忍同一会话的并发请求**（未验证），在 30 ms RTT 下理论下限约为"依赖链深度 × RTT"（学期 → 进应用 → 数据 ≈ 3–4 个 RTT ≈ 0.1 s），而 v1 是 2.1 s。这一部分受网络约束，不能只靠本地代码优化达到。
4. 本地可控部分（各表 local-0 行与 §4）：登录几十毫秒、sync 约 80 ms、快照约 2 ms、绩点 0.02 ms、通知搜索约 1 ms（同机负载高时 local-0 读数会上下浮动 20–50%）——v1 本地计算已经很快，**新实现的主要收益在往返数与并行，而不是本地计算**。页面侧见 §5：本机 Playwright（Chromium 159 / WebKit 27.2，headless）上 v1 首屏可交互约 92 ms（中位，两引擎两数据集），tab 切换的 JS + 样式布局 1.4–3 ms（中位），双 rAF 读数被 60 Hz 帧率钉在约 33 ms（两帧），所有 tab 一致——v1 页面切换本身不是瓶颈，新前端在这一项上很难"显著更快"，应以首屏体积、首屏时间和不退化为目标。 Android 冷启动 2.7–3.0 s 与本机浏览器首屏之间的差距来自哪里（Chaquopy/Python 启动、WebView 初始化还是页面），本任务没有测，只能推测，留给 Android 外壳任务用 `ui.ready` 打点确认。
5. 空教室首次查询 34 个往返（≈1.1 s @30 ms），其中 29 个是发现/元数据探测（13 个视图脚本 + 16 个元数据请求），23 个在模拟器上 404（见 §4）；新核心应内置元数据或只取已知接口。
6. 体积：首页 HTML 246,482 B（gzip 76,620 B）每次启动全量下发；`/api/data` 同步后 114,137 B。注意 v1 首页 brotli 后已是 63,471 B，**已经低于** plan-v2 的"brotli 后 < 120 KB"目标，所以这个目标本身不构成相对 v1 的体积改进，新前端应以"首屏只含课表所需代码、比 v1 更小"为准。

## 8. 存疑与不确定（如实标注）

- 延迟模型：每请求固定 RTT，不含握手、服务端处理时间、抖动、丢包；真实教务在选课季的服务端耗时可能远大于 RTT。新旧对比用同一模型，**比值**比绝对值可信。
- 模拟器行为取自 v1 代码与 fixtures，真实服务器的未知行为（会话过期后 XHR 的响应、OA 每页条数、错密锁定阈值、微信码有效期）是假设值，见 `packages/sim/README.md` "存疑"。
- 成绩 80 → 79：v1 `jwxt.row_to_grade` 对 `XF <= 0` 返回 None，0 学分课程的成绩行不进成绩列表（因此也不显示）。这里只记录现象，是否属于 bug 请主 Agent 判断后再决定是否进台账。
- 登录"进程内首次"与"热态"差约 20 ms（local-0），**推测**主要是 Pillow 与验证码模板的惰性导入（未单独测量）；源码桌面版第一次登录要付这部分，Android（Chaquopy）上会更大，这里没有测。
- 测量时同机还有其他 Agent 在构建（loadavg 7–14），min–max 区间反映了这部分噪声；网络场景的耗时主要由注入的 RTT 决定，受影响小。
- UI 套件在 macOS 上跑 Playwright 自带的 Chromium/WebKit（headless），不等于 Android WebView / WKWebView 真机；双 rAF 读数受 headless 帧率限制（60 Hz）。
- RSS 是源码运行的 Python 进程（macOS），不是 PyInstaller EXE 或 Android 进程。
