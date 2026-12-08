# v1.3.4 基线逐条证据

基线行为在 `ae31238` 上复验。下表文件路径相对于仓库根目录。测试用例名或修复提交用于定位证据，可用 `rg -n '<ID>' packages apps wechat scripts tests` 和 `git log --grep='<ID>' ae31238` 查找。平台未在本机重跑的用例引用已有回归和平台验收记录。

[状态定义、统计和后续审查轮次](bugs.md)

## README 与基线实跑

| ID | 基线条目 | 状态 | 证据与现状 |
|---|---|---|---|
| R1 | 应用内更新指向原仓库 | fixed | `packages/core/test/update/update.test.ts` 的「R1：安卓版只请求 Atlas 的公开正式发布」核对请求地址。`packages/ui/test/e2e/more.test.mjs` 的 R1 用例验证「检查更新」可打开 Atlas 发布页。iOS 由商店提供更新。 |
| R2 | v1.2.0 错报无更新，用户需要手动升级入口 | fixed | 已装的 v1.2.0 无法远程修正，改由文档引导：根 `README.md` 新增「从 v1 升级」一节（`64b6a0b`），写明旧版应用内检查更新只查原仓库、需要到 Atlas Releases 手动下载，以及桌面首启迁移与 Android 导出/导入课表修改的步骤。R1 的核心测试覆盖 Atlas 自身的版本比较。 |
| R3 | 部分国产 ROM 上小组件停止刷新 | open | `apps/android/app/src/main/java/io/github/sweetcornna/superjlu/Widgets.java` 用课程边界闹钟重绘，清单登记开机、校时、时区改变等恢复事件。原生后台设置也已接通。`docs/rewrite/bridge-android.md` 记录 Android 15 模拟器验收，国产 ROM 的后台限制仍待对应真机验证。强行停止后须再打开应用。 |
| R4 | 微信小程序业务缓存未加密 | fixed | `wechat/tests/storage.test.js` 的 5 个 R4 用例，验证新业务记录以 `encrypt: true` 写入、迁移旧明文、成功后删除旧键、低版本拒写和失败保留待迁数据。加密能力由微信提供，旧明文要等迁移成功才清除。 |
| R5 | 微信小程序导入数据残留剪贴板 | open | `wechat/miniprogram/pages/browser-sync/index.js` 在导入成功、取消或离页时尝试清空。`wechat/tests/phone-sync.test.js` 的「R5: iOS refusal to write empty text leaves an actionable message」确认微信拒绝空写入时，应用只能提示手动覆盖，原文仍会留在剪贴板。 |
| X1 | OA 详情丢失有效的相对附件链接 | fixed | `packages/core/test/notices/notices.test.ts` 的「X1：更新缓存详情时空附件结果保留有效的相对链接」，修复见 `dfdd1ab`。冻结的 v1 用例 `tests/test_ui_oa.py::test_notice_detail` 在基线检查中仍以预期失败保留。 |
| X2 | v1 测试会接触真实钥匙串 | fixed | `8248ac8` 让 `tests/conftest.py` 使用内存后端。`ce5d3ad` 和 `tests/test_keyring_isolation.py::test_storage_key_lands_in_memory_backend` 验证默认关闭钥匙串的 CI 也确实测到内存写入。与 core-B57 同源。 |
| X3 | 普通 `uv run` 改写旧锁文件 | open | CI 和 v1 浏览器复现使用 `--frozen`，但根 `README.md` 仍有普通 `uv run`。本次执行 `uv lock --check --offline` 报锁文件需要更新，`git diff --exit-code -- uv.lock` 确认检查未写入。 |

## 核心

对应[核心盘点 §11](inventory/core.md#11-todo--fixme--已知缺陷--可疑-bug)。

| ID | 基线条目 | 状态 | 证据与现状 |
|---|---|---|---|
| core-B1 | 考试端点常量名称颠倒 | wontfix | v1 的 `jlu_toolkit/jwxt.py::fetch_exams` 已正确配对实际路径、参数和结果键。Atlas 保留该行为，`packages/core/test/jwxt/replay.test.ts` 的 core-B1 用例分别断言两套接口形态。 |
| core-B2 | 带“周”字的单双周漏掉奇偶筛选 | fixed | `packages/core/test/timetable/schedule.test.ts` 的「core-B2：带周字的单双周仍按奇偶筛选」。 |
| core-B3 | 可读百分成绩未计入 GPA | fixed | `639f7ac`。`packages/core/test/grades/grades.test.ts` 的「core-B3：同一门课的百分成绩带空格、全角数字和分字都计入旧版 GPA」也覆盖越界拒绝。 |
| core-B4 | 重复导出课表会生成新日历 UID | fixed | `90639f6`。`packages/core/test/timetable/schedule.test.ts` 的「REV3-10：改周次沿用课次 UID，导出的修改仍使用 v1 能读取的操作」。 |
| core-B5 | 日历缺时区、文本转义与折行 | fixed | `90639f6`、`fef5f05`。`packages/core/test/ics/export.test.ts` 的 core-B4/B5/B6 和 F-5 用例覆盖时区定义、内容转义、控制字符和 UTF-8 字节折行。 |
| core-B6 | 缺节次时间的课程在日历中静默消失 | fixed | `84fc8d5`。「课表」和「更多」导出都传入 `onSkipped`，导出后提示「N 节课没有上课时间，未写入日历」并列出课名。`packages/ui/test/e2e/r10-ui-real.test.mjs` 用真实核心导出含第 15–16 节无时间课程的课表并断言提示；核心回调仍由 `packages/core/test/ics/export.test.ts` 的 R3-14 覆盖。 |
| core-B7 | GBK 错误页按 UTF-8 解码 | fixed | `packages/core/test/net/regressions.test.ts` 的「core-B7 decodes a GBK error page using the response charset」。 |
| core-B8 | 教务成功 JSON 应避开登录页判定 | wontfix | v1 `jlu_toolkit/jwxt.py::_post_form` 已避免这个误判。Atlas 保留行为，`packages/core/test/net/flow.e2e.test.ts` 的 core-B8 用例覆盖无 Content-Type 且含认证字样的业务 JSON。 |
| core-B9 | 不知当前学期仍发送空学期考试请求 | fixed | `packages/core/test/jwxt/replay.test.ts` 的「core-B9/B35：查询学期不可用时先保留缓存，有学期才发考试请求」。 |
| core-B10 | VPN 档案多存 CAS Cookie 副本 | fixed | `packages/core/test/vpn/session.test.ts` 的「core-B10 validates the VPN portal before switching and keeps CAS out of VPN storage」。 |
| core-B11 | 非 BMP 字符的登录加密与浏览器不一致 | fixed | `packages/core/test/crypto/des.test.ts` 的「core-B11 uses browser UTF-16 units for supplementary characters」。 |
| core-B12 | 未调用的本地 DES 帮助函数写死存储密钥 | n/a | `packages/core/src/crypto/des.ts` 用于 CAS 协议。账号档案加密交给原生 `host.store`。旧本地 DES 帮助函数未移植。 |
| core-B13 | 空的 Pillow OCR 扩展点 | n/a | Atlas 由宿主提供灰度像素并在核心用模板识别，旧 Pillow 空函数未移植。见 `packages/core/src/captcha/`。 |
| core-B14 | 验证码完全平票时偏向小数字 | wontfix | `packages/core/src/captcha/solver.ts` 保留旧识别器的确定性排序，以复现基准识别结果。盘点无证据表明更换决胜规则会提高实际识别率。 |
| core-B15 | 默认 CAS service 参数调用写法 | wontfix | v1 `jlu_toolkit/web_login.py::start` 省略时由被调用函数提供默认值，盘点确认无功能影响。Atlas 通过 `packages/core/test/net/flow.e2e.test.ts` 的 core-B15 用例直接核对两条登录路由的完整 service。 |
| core-B16 | 首次发码限流后还能带空图形码验证 | fixed | `packages/core/test/auth/otp.test.ts` 的「core-B16 protects verification after a rate-limited initial send」。 |
| core-B17 | 空 Cookie jar 隐式触发磁盘迁移 | n/a | `packages/core/src/migrate/index.ts` 单独转换旧档，旧会话迁移表达式未移植。 |
| core-B18 | 交错写站点会话状态可能丢记录 | fixed | `packages/core/test/app/transactions.test.ts` 的「core-B18：两个站点检查交错持久化，重开后都保留检查时间」和「FX-R5 / core-B18：不同实例同时保存 CAS 和 VPN 检查时间」。 |
| core-B19 | 校园探测输出 WebVPN 协议常量 | fixed | `packages/core/test/cli/regression.test.ts` 的「core-B19：campus --probe 只报告名称、结果、耗时和诊断」。 |
| core-B20 | Python cryptography 不可用时 VPN 与会话导入失败 | n/a | Atlas 的 WebVPN 编解码在 `packages/core/src/vpn/`，与 Python 的 cryptography 环境无关。 |
| core-B21 | HTTPS 退避占住调用线程 | fixed | `packages/core/test/net/transport.test.ts` 的「core-B21：退避期间独立任务先运行，随后才发出下一次 HTTP 请求」。 |
| core-B22 | Windows 文本状态行转换异常泄漏到调用层 | fixed | `apps/windows/tests/native.cpp::http_test` 在回环夹具上断言数字 302 与结构化超时。WinHTTP 状态码由原生数值接口取得，旧 Python 文本拆分路径已退出发行。 |
| core-B23 | WebVPN 门户故障被报成登录失效 | fixed | `e77772c`。`packages/core/test/vpn/session.test.ts` 的「core-B23：WebVPN 门户 HTTP 503 保留状态码并报告服务端故障」。 |
| core-B24 | 官方绩点两种端点写法的主备顺序不一致 | fixed | `packages/core/test/jwxt/replay.test.ts` 的「core-B24：编码路径优先，上次成功路径优先，错误路径在成功后替换」。 |
| core-B25 | 学业等只读请求遇教务会话过期时不自动续期 | fixed | `6543f04`。`packages/core/test/net/flow.e2e.test.ts` 的「core-B25 resumes a read-only academic POST after CAS renewal and re-entry」。 |
| core-B26 | 培养方案回退走错教务应用与 Referer | fixed | `packages/core/test/jwxt/replay.test.ts` 的「core-B26：方案课回退进入正确的教务应用，拒绝全校规模的数据」。 |
| core-B27 | 培养方案读取不可达的旧缓存形态 | n/a | `packages/core/src/jwxt/plan.ts` 从接口结果重建课组，旧版 `best["done"]` 分支没有移植。 |
| core-B28 | 培养方案含糊状态被当成已修 | fixed | `packages/core/test/app/app.test.ts` 的「core-B28：培养方案状态优先采用明确文字，裸代码不算作完成」。用例覆盖明确失败文字。教务裸数字的实际含义仍待可信样例。 |
| core-B29 | 教室方案页大小被分页层改写 | fixed | `ff44685`。`packages/core/test/rooms/rooms.test.ts` 的「core-B29：第 1 页 200 条、第 2 页 1 条，后续页仍按 200 条请求」。 |
| core-B30 | 空教室查询的空结果永久固化所用方案 | n/a | `packages/core/src/rooms/index.ts` 按路由和有效期缓存元数据。旧版根据查询结果永久写入 profile 的流程未移植。 |
| core-B31 | 教务重算完成后换客户端确认容易失去会话 | fixed | `packages/core/test/academic/academic.test.ts` 的「core-B31：确认请求沿用原客户端，确认失败只保留一次提交」。 |
| core-B32 | 考试刚开始就标为结束 | fixed | `packages/core/test/jwxt/jwxt.test.ts` 的 ui-B13/core-B32/B33 用例验证结束时间与进行中状态，前端回归见 ui-B13。 |
| core-B33 | 仅有考试日期时显示零点开考 | fixed | 同一 `packages/core/test/jwxt/jwxt.test.ts` 用例验证时间为空。微信在 `e81564f` 补上仅有日期与旧午夜占位的兼容处理。 |
| core-B34 | 全校整体调课未纳入课表 | fixed | `packages/core/test/app/app.test.ts` 的「core-B34：整体改期在个人接口为空时更新课表、提醒和日历」，用模拟教务数据验证。 |
| core-B35 | 查当前学期失败导致各模块失去可用数据 | fixed | `packages/core/test/app/app.test.ts` 的「core-B35：学期查询超时只回用已知学期，真实会话过期仍按过期处理」。无已知学期时仍需确认学期。 |
| core-B36 | 核心探索工具反向导入 UI 取校历 | n/a | `packages/core/src/jwxt/diagnostics.ts` 和 `packages/core/src/cli/index.ts` 使用核心接口，旧 Python 探索工具的依赖方向未沿用。 |
| core-B37 | OA 缓存直接覆盖，交错读写会丢失正文或列表 | fixed | `f66019d`。`packages/core/test/notices/notices.test.ts` 的「core-B37：列表写入阻塞期间读取通知附件，重开后列表和附件都完整」。 |
| core-B38 | OA 分页去重每条重建集合 | fixed | `f66019d`。`packages/core/test/notices/notices.test.ts` 的「core-B38：跨页重复的 OA ID 只做线性次数的身份查找」。 |
| core-B39 | OA 只读请求检查不完整 | fixed | `dfdd1ab`。`packages/core/test/notices/notices.test.ts` 的「REV2-8 OA details use the article identity and block non-read redirects and image paths」核对请求边界。受控搜索走 `packages/core/src/notices/oa.ts` 的专用路径。 |
| core-B40 | OA 附件编码须保留三层 Base64 和折行 | wontfix | v1 已经正确编码。Atlas 继续沿用该格式，`packages/core/test/notices/differential.test.ts` 的「core-B40：OA 三层编码与服务端向量逐字节相同」验证兼容。 |
| core-B41 | 旧通知被挤出 2000 条历史后置顶再次提醒 | fixed | `f66019d`。`packages/core/test/notices/notices.test.ts` 的「core-B41：超过 2000 条后重开，旧通知置顶时不再次命中」。 |
| core-B42 | 关键词订阅只匹配标题和单位 | fixed | `f66019d`。`packages/core/test/notices/notices.test.ts` 的「core-B42：首次取回正文后匹配正文独有的关键词并保存结果」。正文取得后才参与匹配。 |
| core-B43 | 同日期学院通知以字符串比较数字 ID | fixed | `f66019d`。`packages/core/test/notices/notices.test.ts` 的「core-B43：同日期同栏目的通知 ID 用数值倒序，无日期放最后」。 |
| core-B44 | 学院目录和解析器注册使用不同兜底 | fixed | `f66019d`。`packages/core/test/notices/notices.test.ts` 的「core-B44：学院列表和目录共享抓取地址、解析器与外链标记」。 |
| core-B45 | 旧 Python 超时类型影响重试 | n/a | 盘点涉及 Python 3.9 及更早版本。Atlas 由宿主返回结构化 `timeout`，见 `packages/core/src/net/transport.ts`。冻结 v1 要求 Python 3.10 起。 |
| core-B46 | 旧 Python 成绩计算函数闲置，前端另算 | n/a | Atlas 的界面、CLI、MCP 和微信均复用核心计算。旧 `calculate_selection` 和 `load_courses` 未移植。见 `docs/rewrite/gpa-semantics.md`。 |
| core-B47 | MCP 自定义成绩方案不读基础规则和覆盖项 | fixed | `b742694`。`packages/core/test/mcp/regression.test.ts` 的「core-B47、core-B48 自定义方案由 App 计算，保留统一的选课和加权口径」。 |
| core-B48 | App 与 MCP 对无效成绩的加权分口径不同 | fixed | 同一 `packages/core/test/mcp/regression.test.ts` 用例核对两端结果和排除项。 |
| core-B49 | “不通过”的成绩在各入口口径不同 | fixed | `1f8a8c1`。`packages/core/test/grades/grades.test.ts` 的 core-B3/B47/B48/B49/B50 用例覆盖“不通过”及纯通过制排除。 |
| core-B50 | “非必修”被归为必修 | fixed | 同一 `packages/core/test/grades/grades.test.ts` 用例核对课程性质分类。 |
| core-B51 | CLI 无法按学院名称订阅，未知名落默认栏目 | fixed | `6de15b4`。`packages/core/test/cli/regression.test.ts` 的「core-B51 CLI 可按学院名称订阅，使用实际栏目 ID」。 |
| core-B52 | Python CLI 导出未显式关闭文件 | n/a | Atlas CLI 调用宿主 `writeFile` 完成导出，旧 Python `open(...).write(...)` 入口未移植。见 `packages/core/src/cli/index.ts`。 |
| core-B53 | 同版本号的正式和预发布版本比较相等 | fixed | `56cee1a`。`packages/core/test/update/update.test.ts` 的「core-B53：SemVer 预发布、构建元数据和任意长度数字」。 |
| core-B54 | 桌面冷启动竞争可能出现两个实例 | fixed | Windows 原生实例互斥与激活检查见 `dc05604`、`apps/windows/tests/release-smoke.py`。该用例顺序启动两次并核对主窗口。Linux 用 GtkApplication 管理实例，旧 `desktop.json` 判据已退出发行。 |
| core-B55 | 旧 UI 检查依赖 urllib 的隐式导入 | n/a | Atlas 用原生宿主启动和页面握手检查，旧 Python UI 检查只用于 v1。见 `apps/windows/tests/release-smoke.py`。 |
| core-B56 | MCP 空缓存时忽略 `refresh:false` 联网 | fixed | `b742694`。`packages/core/test/mcp/regression.test.ts` 的「core-B56 没有缓存时，MCP 读 OA 仍不刷新」。 |
| core-B57 | v1 测试复用系统钥匙串 | fixed | 同 X2，`8248ac8`、`ce5d3ad` 与 `tests/test_keyring_isolation.py`。 |
| core-B58 | 示例成绩 CSV 工具夹具闲置 | fixed | `packages/core/test/import/import.test.ts` 和 `packages/core/test/grades/grades.test.ts` 实际读取 `tests/fixtures/grades_demo.csv`，分别断言有结果和多种绩点规则的基准值。 |

## 界面

对应[界面盘点 §6](inventory/ui.md#6-可疑-bug-与性能瓶颈)。使用 `ui-S*` 和 `ui-P*` 区分后来审查轮次里的同名项。

| ID | 基线条目 | 状态 | 证据与现状 |
|---|---|---|---|
| ui-B1 | 双击或长按空课表格添加课程失效 | fixed | `1b23a2f`。`packages/ui/test/e2e/b1-add-course.test.mjs` 的 ui-B1 用例覆盖鼠标双击、触摸双击和长按，以及保存后显示并可撤销。 |
| ui-B2 | App 通知更新不匹配关键词订阅 | fixed | `packages/core/test/notices/notices.test.ts` 的「ui-B2：刷新匹配并持久化」和 `packages/ui/test/e2e/notices.test.mjs` 的「ui-B2（UI 侧）：添加关键词订阅后列表立刻标出命中并计入『订阅命中』」。 |
| ui-B3 | 教室收藏超过旧字符串长度后丢失 | fixed | `packages/ui/test/e2e/rooms.test.mjs` 的 ui-B3 / ui-B10 联合用例保存 80 个收藏并刷新重读，`packages/core/test/rooms/rooms.test.ts` 有超过 2048 字符的存取回归。 |
| ui-B4 | 本地 GET/DELETE 异常时直接断开连接 | n/a | 正式界面改用宿主桥和核心调用，旧 Python 本地 HTTP 路由未移植。见 `packages/ui/src/bridge/rpc.ts`。 |
| ui-B5 | 改开学日期时悄悄切走导入成绩 | fixed | `1d02457`。`packages/core/test/app/app.test.ts` 的 ui-B5 / ui-B7 / ui-B8 / ui-B20 联合用例验证设置后导入来源仍在。`packages/ui/test/e2e/pages-a.test.mjs` 有导入模式切换偏好的回归。 |
| ui-B6 | 管理学院时重置先前调整的频道顺序 | fixed | `packages/ui/test/e2e/notices.test.mjs` 的 ui-B6 用例核对新频道追加、移动保序以及刷新后仍在。 |
| ui-B7 | 恢复开学日期吞掉同批其它设置 | fixed | `packages/core/test/app/app.test.ts` 的「ui-B7：恢复学校开学日期时同时保存另一项偏好」。 |
| ui-B8 | 直接覆盖业务档案，写入中退出可能损坏数据 | fixed | `1d02457` 与 `91acd03`。`packages/core/test/app/transactions.test.ts` 的 ui-B8 联合回归覆盖写失败、重开、未落盘退出和交错保存。Windows 有 `apps/windows/tests/native.cpp` 的持久写入检查，微信有 R4 中断迁移测试。 |
| ui-B9 | 空课表反复翻周累积重复提示 | fixed | `7e25ea7`。`packages/ui/test/e2e/states.test.mjs` 的「ui-B9：没有课的周来回翻，空提示始终只有一段」。 |
| ui-B10 | 本地端口变化后忘记最近校区 | fixed | `4186f7e`。`packages/ui/test/e2e/rooms.test.mjs` 的 ui-B3 / ui-B10 联合用例确认刷新后保留校区与筛选条件。 |
| ui-B11 | 本地 API 的纯文本错误暴露为 JSON 解析错误 | n/a | 正式界面不经旧版 HTTP JSON 包装器，由 `packages/ui/src/bridge/rpc.ts` 解宿主结构化结果。 |
| ui-B12 | 点击验证教务后按钮改成另一句 | fixed | `packages/ui/test/e2e/more.test.mjs` 的「ui-B12：「验证教务会话」点击后文字不变，结果用提示告知」。 |
| ui-B13 | 考试刚开始就结束，倒计时也不刷新 | fixed | `1b43520`。`packages/ui/test/e2e/pages-a.test.mjs` 的 ui-B13 用例推进分钟时钟，确认显示进行中、剩余时间更新，到结束才归档。 |
| ui-B14 | POST 带查询串时旧路由失配 | n/a | 正式页面按具名桥接操作发消息，没有旧本地 POST URL。见 `packages/ui/src/bridge/PROTOCOL.md`。 |
| ui-B15 | 教室字典永不过期，损坏后不能恢复 | fixed | `ff44685`。`packages/core/test/rooms/rooms.test.ts` 两个 ui-B15 用例覆盖到期刷新与不完整缓存，`packages/ui/test/e2e/rooms.test.mjs` 覆盖字典失败后的页面重试入口。 |
| ui-B16 | 第 13、14 节查询与全天视图口径不同 | fixed | `4186f7e`。`packages/ui/test/e2e/rooms.test.mjs` 的 ui-B16 用例确认 13、14 节参与拆段查询，全天视图判定一致。 |
| ui-B17 | 学业重算不显示进度 | fixed | `80e5721`。`packages/ui/test/e2e/pages-a.test.mjs` 的学业重算用例覆盖二次确认、显示进度和完成后更新。 |
| ui-B18 | 发码期间点取消被请求卡住 | fixed | `packages/ui/test/e2e/login.test.mjs` 的 ui-B18 用例验证请求还在进行时点击取消或按 Esc 都可立即关闭。 |
| ui-B19 | 两个浏览器标签共享同一个进程登录步骤 | n/a | 正式窗口各自运行核心认证流，通过宿主同步提交后的档案。旧本地服务跨浏览器标签共享登录控制器的路径已退出发行。 |
| ui-B20 | 全量与单项同步交错覆盖成绩 CSV | fixed | `1d02457`。`packages/core/test/app/app.test.ts` 的 ui-B20 联合用例及 `packages/core/test/app/transactions.test.ts` 的 R2-9 用例覆盖并发同步合并。 |
| ui-S1 | 本地会话令牌 Cookie 作用域跨端口 | n/a | 正式应用用宿主资源与消息桥，旧本地 UI Cookie 已取消。Windows 无监听回归见 `apps/windows/tests/no_listener.ps1`。 |
| ui-S2 | 旧本地实例探测会外泄 URL 令牌 | n/a | 正式桌面应用的资源加载、单实例和深链由宿主处理，启动链路没有旧本地令牌 URL。见 `dc05604` 和 `apps/windows/tests/no_listener.ps1`。 |
| ui-S3 | 临时令牌文件在设权限前短时间可读 | n/a | Atlas 不创建旧 `ui_token` 文件，敏感档案经宿主加密。见 `packages/core/src/host.ts`。 |
| ui-S4 | 同名 Cookie 干扰本地 UI 认证 | n/a | 正式应用的界面认证无需旧本地 Cookie，Windows 无监听回归见 `apps/windows/tests/no_listener.ps1`。 |
| ui-S5 | 通知正文插入主页面，依赖单层清洗 | fixed | `8112c01`。`packages/ui/test/e2e/notices.test.mjs` 在 Chromium 和 WebKit 核对通知正文在无脚本沙箱内、无外连，并验证正常链接仍经宿主打开。 |
| ui-P1 | 小操作反复读取完整业务档案 | open | `packages/core/test/app/app.test.ts` 的 ui-P1 / ui-P5 用例验证读内存视图无落盘读取，原 Python CSV 重解析路径已取消。相同用例改主题时本次仍读 `core_state` 7 次并写一份完整档案。 |
| ui-P2 | 写操作全量重建已打开页面的 DOM | fixed | `packages/ui/test/e2e/shell.test.mjs` 验证切页保留 DOM。本次补做浏览器核对，从成绩页切到「更多」并设深色，原成绩页 DOM 节点仍是同一个。页面装配见 `packages/ui/src/app/tabs.tsx`。 |
| ui-P3 | 页面重画时重复推小组件、重排提醒 | fixed | `packages/core/test/app/app.test.ts` 的「ui-P3：重复请求相同课表只发布一次，25 门课快照留出整学期预算」同时断言快照发布和提醒登记各一次。宿主恢复和跨时间边界可单独刷新。 |
| ui-P4 | OA 图片无限制且多图开过多请求 | fixed | `f66019d`。`packages/core/test/notices/notices.test.ts` 的 ui-P4 用例验证 2,000,000 字节上限传到宿主且超限被拒。核心 `packages/core/src/notices/index.ts` 的图片读取同时最多运行三路。 |
| ui-P5 | 小操作也序列化整份业务数据 | open | 旧 HTTP 往返已取消，仍经存储桥传完整档案。`packages/core/test/app/app.test.ts` 的 ui-P1 / ui-P5 用例中，500 条成绩和 400 条方案课程的档案仅切主题就写了 254,142 B（独立复跑）。 |
| ui-P6 | 登录弹窗关闭时仍有秒级轮询 | fixed | `packages/ui/src/pages/login/index.tsx` 只在发码倒计时运行秒级定时。本次用浏览器时钟验证发码后回调运行，按 Esc 关闭后推进 10 秒，新增秒级回调为 0。 |
| ui-P7 | 「更多」回前台强制重拉校园服务和会话 | fixed | `packages/ui/src/pages/more/index.tsx` 直接读列表。显式的跳转和验证按钮才调用联网动作。本次在测试宿主的「更多」触发 focus、visibilitychange 和 resume，增加的宿主 HTTP 请求为 0。 |

## 平台

以下按[平台盘点 §7.2](inventory/platforms.md#72-文档与代码冲突表一律以代码为准)的 16 行及[§7.3](inventory/platforms.md#73-阅读代码时发现的平台层问题非文档所列供重写规避)的 8 条逐条计数。

| ID | 基线条目 | 状态 | 证据与现状 |
|---|---|---|---|
| plat-7.2.1 | 旧 Android 文档的钥匙串、端口与明文描述过时 | n/a | 旧 Chaquopy 入口退役。Atlas 走原生 WebView 资源与 AndroidKeyStore 包裹密钥，新说明见 `docs/rewrite/bridge-android.md`。 |
| plat-7.2.2 | 旧 Android 文档声称界面用随机端口 | n/a | `apps/android/app/src/main/java/io/github/sweetcornna/superjlu/WebAssets.java` 直接拦截虚拟来源加载界面，无旧本地 HTTP 界面端口。 |
| plat-7.2.3 | 旧 Android 默认版本与旧文档不一致 | n/a | Atlas 使用独立 Gradle 工程，`apps/android/app/build.gradle` 定义开发默认 `2.0.0` / `1`，旧工程文档的默认值不再约束 Atlas。 |
| plat-7.2.4 | 旧 Android 发布 versionCode 在运行号上加 10000 | n/a | Atlas 的 `scripts/release/android-version.gradle` 直接使用 `GITHUB_RUN_NUMBER`，`.github/workflows/release.yml` 在打包时加载该脚本。 |
| plat-7.2.5 | 旧 Android 文档的 SDK 安装步骤与工作流不同 | n/a | Atlas 的 `.github/workflows/release.yml` 与 `.github/workflows/ci.yml` 都在本项目工作流安装所需 Android SDK，旧发布脚本未沿用。 |
| plat-7.2.6 | 旧 Android 已下线“每次询问”的文档与选择器不同 | n/a | Atlas 的 `apps/android/app/src/main/java/io/github/sweetcornna/superjlu/SystemOperations.java` 将外链交给系统浏览器路径，旧 ask 设置未移植。 |
| plat-7.2.7 | 旧浏览器设置卡的开关与文档不一致 | n/a | Atlas 的共享「更多」页不含旧浏览器偏好卡及其功能标志，见 `packages/ui/src/pages/more/index.tsx`。 |
| plat-7.2.8 | README 小组件数量、今日组件字段与实现不符 | fixed | `64b6a0b`。根 `README.md` 按 `WidgetRenderer.java` 写三种 Android 小组件及其实际字段（课程名、「月/日 时:分 · 地点」、下一节倒计时），删去节次和剩余节数的承诺，并补充 iOS、macOS、Windows、Linux 的对应入口。 |
| plat-7.2.9 | 安装包缺可公开校验的哈希 | fixed | `scripts/release/release.test.mjs` 的「release assets have a checksum and a download row for each file」核对每包哈希，`.github/workflows/release.yml` 验证并发布汇总 `SHA256SUMS`。 |
| plat-7.2.10 | 文档把密钥存放位置写成业务档案位置 | fixed | `64b6a0b`。根 `README.md`「隐私与数据」按平台分列主密钥位置、加密档案位置和其他本机文件；`docs/privacy.md` 同步改正退出登录与卸载后的数据去向。 |
| plat-7.2.11 | Python 3.9 支持声明与项目要求冲突 | n/a | Atlas 发行版的 CLI 和图形入口均无需 Python，旧 CI 单列 Python 3.10 与 3.13。见 `.github/workflows/ci.yml`。 |
| plat-7.2.12 | 旧通知文档说未实现内置 WebVPN | n/a | Atlas 自带 WebVPN 登录和路由，旧 Python 隧道文档描述的是 v1。`packages/ui/test/e2e/login.test.mjs` 验证从直连切到 WebVPN，`docs/cli-atlas.md` 记录新 CLI 入口。 |
| plat-7.2.13 | 旧 CLI 文档说 OA 本地 HTTP API 尚未实现 | n/a | Atlas 通知由核心 `notices` 接口提供，旧 `/api/oa/*` 路由不属于 Atlas。见 `packages/core/src/api.ts`。 |
| plat-7.2.14 | 旧 Android README 声称无成绩，实际已有 | n/a | 旧 Chaquopy README 描述的客户端退役。共享成绩页及 Android 模拟器同步验收可见 `docs/rewrite/bridge-android.md`。 |
| plat-7.2.15 | 旧 Android Python 入口的随机端口注释过时 | n/a | Atlas 由虚拟资源入口加载正式页面，旧 `jlu_android.py` 未进入发布包。见 `apps/android/app/src/main/java/io/github/sweetcornna/superjlu/WebAssets.java`。 |
| plat-7.2.16 | Windows 启动冒烟只检查 exe 文件存在 | fixed | `dc05604`。`apps/windows/tests/release-smoke.py` 启动正式产物，检查 `ui.ready` 和单实例激活，由 `.github/workflows/ci-windows-shell.yml` 调用。 |
| plat-7.3.1 | Android 小组件刷新接收器对第三方导出 | fixed | `a15da0a`。`apps/android/tests/widget_manifest.py` 断言刷新接收器的 `android:exported` 为 `false`。 |
| plat-7.3.2 | Android 小组件没有校验快照版本 | fixed | `a15da0a`。`apps/android/app/src/test/java/io/github/sweetcornna/superjlu/WidgetSnapshotTest.java::rejectsUnknownVersionBeforeReplacingLastGoodData` 核对拒绝未知版本。`Widgets.java` 先解析再替换快照。 |
| plat-7.3.3 | 正式本地 UI 端口与长效令牌暴露给同机应用 | n/a | 正式应用由各原生宿主提供资源和桥接，界面不依赖回环 HTTP 或 URL 令牌。Windows 有 `apps/windows/tests/no_listener.ps1` 核对。 |
| plat-7.3.4 | Windows 旧 UI 令牌和明文文件依赖 chmod | n/a | 旧令牌文件未沿用，Windows 敏感档案经系统凭据保护与加密文件存储。见 `apps/windows/src/storage.cpp`。 |
| plat-7.3.5 | 同一标签重复编译 Windows 发布产物 | fixed | `ee9c032`。`.github/workflows/ci.yml` 的 `push` 只匹配分支（`branches: ['**']`），标签只触发 `release.yml`。 |
| plat-7.3.6 | `superjlu` 命令与图形入口行为不同 | wontfix | macOS 保留 App 和独立 CLI，Windows、Linux 的无参数入口进图形应用。三端的 CLI 路径是明确的产品入口，见 `docs/cli-atlas.md` 与 `apps/apple/project.yml`。 |
| plat-7.3.7 | 长期不开 App 时课表快照停止跟进教务 | open | `c5bd890` 和 `887f67f` 支持在后台按实际课次重绘已同步内容，已知覆盖期结束后会提示打开 App。Android `WidgetReceiver.java` 和 Apple `Widget.swift` 只读本地快照，无法靠小组件取得学校后来公布的调课或课表。 |
| plat-7.3.8 | 空白格双击失效，空课表提示重复 | fixed | ui-B1、ui-B9 的界面回归均通过。该行是平台盘点的交叉引用。 |
