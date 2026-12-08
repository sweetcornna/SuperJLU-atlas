# SuperJLU v1.3.4 核心清单（重写规格）

- 仓库：`<repo>`，分支 `main`，提交 `41bf926`（2026-11-09 00:31:47 +0800）。版本 `jlu_toolkit/__init__.py` `__version__ = "1.3.4"`。
- 范围：`jlu_toolkit/` 下除 `ui.py`、`ui_page.py` 外的 40 个模块（共 13 550 行）、`jlu_toolkit/data/`、`tests/`（73 个 pytest 文件、591 个测试函数、11 个 Node 测试）与 `tests/fixtures/`。`ui.py`/`ui_page.py` 只在核心数据模型（成绩方案、数据目录、令牌）落在其中时引用行号，不做完整梳理。
- 方法：**纯静态阅读**。未运行仓库任何代码或测试，未访问学校任何服务器或网络；机械清单（导入、URL/`.do` 字面量、写文件位置、测试与 fixture 结构）用 `python3 -I` + `ast` 只解析不导入（脚本在 scratchpad）。所有"服务器行为"均来自代码、注释与 fixture，未经实测（见 §99）。
- 引用格式：`文件:行` 均相对仓库根，`jlu_toolkit/` 前缀省略（如 `jwxt.py:1403`）；`tests/…` 写全。
- 记号：`CFG` = 配置根目录 `$XDG_CONFIG_HOME/jlu-toolkit`（缺省 `~/.config/jlu-toolkit`，所有 OS 同一规则，Android 由外壳把 XDG_CONFIG_HOME 设到私有目录，见 §4.0）；`DATA` = `CFG/data`。
- 个人数据：报告不复制 fixture 中任何学号、姓名或成绩值；只记录字段名、结构和数量。

## 目录

1. 模块职责与依赖图
2. 远端接口清单（CAS、教务 EMAP、WebVPN、其它校园站点、连通性、免登、元数据、空教室、培养方案、考试/调课/学业重算、OA、学院官网、正文清洗）
3. 完整登录流程（CAS、DES、验证码、微信/二次认证、会话保活与续期、WebVPN、网络重试、浏览器免登）
4. 本地存储（路径、格式、schema、钥匙串、加密、明文回退）
5. 数据模型
6. 绩点 / 加权规则与边界
7. iCal 导出规则
8. MCP 工具清单
9. CLI 命令
10. 版本检查与桌面外壳
11. TODO / 已知缺陷 / 可疑 bug
12. 测试与 fixtures（含可复用录制样本与已知答案向量）
99. 方法、取舍、改动清单、验证输出、存疑与遗留风险

## 重写必须逐字节保持的协议点（速查）

1. CAS 表单：`rsa = strEnc(username + password + lt, "1", "2", "3")`，`ul/pl/sl` 长度字段（缺 `sl` 返回 500），`lt/execution/_eventId` 从登录页取（§2.1、§3.2）。DES 按 **UTF-16 码元**分块（B11），已知答案向量 `tests/test_jwxt.py:11-28`。
2. WebVPN URL：`https://vpn.jlu.edu.cn/<scheme[-port]>/<hex(key)><hex(AES-128-CFB(host))><path>`，key = IV = `HqOq4/z3mX/~(W77`，只改写 iedu 与 oa 主机，每次重定向都要重新改写（§2.3、§3.7），向量 `tests/test_webvpn_route.py:15-21`。
3. 教务 EMAP：先进入应用 `*default/index.do` 取 `_WEU`，再 POST `modules/…/*.do`，带 `X-Requested-With`/`Referer`/`Origin`；返回 `datas.<key>.rows`（§2.2）。
4. OA 附件下载 URL 的三层 Base64 + `whir` + 76 列换行（§2.12，向量 `tests/test_notice_real_pages.py:28-35`）。
5. 加密存储格式 `JLUT1` + nonce12 + AES-256-GCM 密文，AAD `jlu-toolkit:<name>`；主密钥在系统钥匙串 `jlu-toolkit/storage-key` 或 Android Keystore 包装文件 `JLUK1`（§4.2）。
6. 唯一的学校侧写操作：学业重算 `bysc.do`（`academic.Recalculator`，需用户确认、绝不自动重放）（§2.11）。

## 1. 模块职责与依赖图

### 1.1 分层（按 import 关系归纳）

- **L0 纯逻辑（无网络、无文件状态或只读本地文件）**：`core`（CSV/GPA/iCal）、`des_tpass`（TPASS DES）、`endpoints`（已验证接口注册表 + `scrub`）、`exams`、`overlay`、`article`、`grade_calculator`、`captcha_solver`、`ui_prefs`。
- **L1 基础设施**：`secure_store`（加密存储）、`network`（HTTPS 恢复/原生传输）、`netstatus`（Android 网络类型）、`captcha_util` / `captcha`（验证码校验、保存、识别重试）、`update_check`。
- **L2 会话与客户端**（互相延迟导入，构成一个强连通分量）：`jwxt`（JwxtClient：CAS 登录、EMAP 请求、会话/凭据）↔ `sessions`（多站点会话）↔ `campus`（站点钩子、vpn_url）↔ `webvpn`（路由）↔ `web_login`（分步登录）；外加 `sso`、`connectivity`。
- **L3 业务**：`emap`、`meta`、`plan`、`rooms`、`adjust`、`academic`、`timetable`、`oa`、`college`、`oa_subscribe`、`explore`、`sync`。
- **L4 外壳**：`cli`、`mcp_tools`、`mcp_server`、`desktop`、`ui_check`，以及范围外的 `ui`（HTTP API）/`ui_page`（前端）。

**依赖环**（含函数内延迟导入；仅顶层导入时无环）：{web_login, campus, webvpn, sessions, jwxt}；{oa_subscribe, ui}。**反向依赖 ui**（业务/外壳模块调用 ui 的 `data_dir()`/`Store`/`*_api`）：cli, desktop, explore, mcp_server, mcp_tools, oa_subscribe, ui_check——重写时应把 `data_dir`、`Store`（数据目录读写）、`rooms_api/oa_notices_api` 等下沉到核心层。被依赖最多：jwxt（20 个模块）、core（9）、endpoints（8）、secure_store（8）、sessions（7）、ui（7）。

### 1.2 模块表（AST 自动提取：行数、导入、公开顶层定义；"延迟"= 函数内导入）

| 文件 | 行 | 职责 | 顶层内部依赖 | 延迟内部依赖 | 可选/第三方依赖 | 公开顶层定义 |
|---|---|---|---|---|---|---|
| `__init__.py` | 2 | 包标记，只有 `__version__ = "1.3.4"` | — | — | — | — |
| `academic.py` | 220 | Academic cache policy and explicit school-side recalculation.  | endpoints, jwxt, meta, plan, secure_store | — | — | now, summary, owner, state, write_state, Sync, Recalculator |
| `adjust.py` | 218 | 课表调停课（调课 / 停课 / 补课 / 换教室）合并。  | core | jwxt | — | Slot, Adjustment, parse_weeks_text, room_name, row_to_adjustment, apply_adjustments, merge, fetch_adjustments |
| `article.py` | 254 | 通知正文提取与清洗（OA 与学院官网共用）。  | — | — | — | clean_html, html_to_text, grab, by_class, by_id, attachments, extract |
| `campus.py` | 460 | 校园站点探测与会话存活钩子（只读 GET）。  | jwxt | sessions | cryptography(顶层) | vpn_url, vpn_url_decode, check_jwxt, check_pay, check_xsxk, check_ilearn, check_vpn, check_lib, probe_site, probe, probe_table |
| `captcha.py` | 47 | 可复用的图形验证码自动识别（CAS /tpass/code 四位数字，CLI 与 App 登录共用）。  | captcha_util | — | — | available, solve, solve_with_retry |
| `captcha_solver.py` | 193 | CAS /tpass/code 四位数字验证码求解器（纯 Python + Pillow）。  | — | — | PIL(延迟) | load_templates, ink_mask, extract_digit_features, solve_captcha |
| `captcha_util.py` | 306 | 图形验证码：校验、多路径保存、终端 ASCII 渲染、可选 OCR。  | — | captcha_solver | PIL(延迟), ddddocr(延迟) | CaptchaImageError, jpeg_dimensions, validate_captcha_bytes, has_pillow, has_ddddocr, render_ascii, scale_for_gallery, termux_storage_dirs, captcha_candidate_paths, write_captcha_files, media_scan, ocr_digits |
| `cli.py` | 1104 | argparse 命令行（§9）：fetch/sync/ics/gpa/rooms/plan/oa/college/sessions/route/ui 等 | core, exams, jwxt | __version__, adjust, campus, captcha_solver, captcha_util, endpoints, explore, mcp_tools, meta, oa, oa_subscribe, overlay, plan, rooms, secure_store, sessions, sync, timetable, ui, webvpn | — | main, sort_rooms, filter_plan |
| `college.py` | 665 | 学院新闻/通知（只读、免登录、只取列表第 1 页）。  | — | article, network | — | reload_sources, catalog, colleges_flat, college_by_id, channels, link_channels, all_source_channels, is_channel, is_link_channel, is_source_id, list_url, link_home, default_channels_for_college, safe_url, parse_list, get_bytes, fetch, load, save, fetch_detail, merge_detail, find, default_prefs, load_prefs, save_prefs, apply_home_college, channels_for_prefs |
| `connectivity.py` | 79 | Anonymous, fixed-destination HTTPS checks. Never loads or changes a session. | — | jwxt, netstatus | — | check_one, advice_from_services, check_all |
| `core.py` | 96 | 核心逻辑：读取课表/成绩 CSV，计算绩点，导出 iCal。全部在本地完成。 | — | — | — | Course, Grade, parse_weeks, load_courses, load_grades, score_to_point, gpa, courses_on, to_ics |
| `des_tpass.py` | 463 | Neusoft TPASS (cas.jlu.edu.cn) 使用的 3DES 字符串加密。  | — | — | — | strEnc, strDec, getKeyBytes, strToBt, bt4ToHex, hexToBt4, byteToString, bt64ToHex, hexToBt64, enc, dec, initPermute, expandPermute, xor_, sBoxPermute, pPermute, finallyPermute, getBoxBinary, generateKeys, des, des_encrypt, des_decrypt |
| `desktop.py` | 247 | SuperJLU 桌面启动器（Windows 单文件 exe 的入口，也可在其它系统运行）。  | jwxt | ui | PIL(延迟), pystray(延迟) | state_path, log_path, free_port, url_for, read_state, write_state, clear_state, is_running, existing_instance, start_server, resource_path, icon_path, make_icon, run_tray, main |
| `emap.py` | 333 | 通用 EMAP 应用发现（只读）：进入应用入口 → 扫描页面脚本/视图 → 拉取模块元数据。  | jwxt | endpoints | — | parse_meta, rows_any, post_json, TooLarge, fetch_paged, call_known, App, discover, parse_models, parse_captions, module_meta, explore_app |
| `endpoints.py` | 117 | 已在吉大教务（iedu.jlu.edu.cn，金智 EMAP）上验证可用的接口清单 —— 唯一事实来源。  | — | — | — | Endpoint, get, build_form, scrub |
| `exams.py` | 104 | 考试安排：解析金智 wdksap 行、CSV 读写、倒计时。纯标准库。 | — | — | — | Exam, parse_kssjms, row_to_exam, export_exams_csv, load_exams, countdown, format_countdown, upcoming |
| `explore.py` | 366 | `jlu-toolkit explore`：只读探测吉大金智 EMAP 各应用接口，输出**脱敏**报告。  | jwxt | rooms, ui | — | Probe, summarize_json, run_explore, extract_do_paths, discover_app, default_report_path, write_report |
| `grade_calculator.py` | 345 | Transcript import and selection rules adapted from Aohpup/JLU-score-calculator.  | — | — | openpyxl(延迟), xlrd(延迟) | Course, clean_text, number_or_zero, ImportedCourses, normalize_header, header_mapping, parse_score, resolve_columns, courses_from_rows, courses_from_raw, courses_from_bytes, load_courses, nature_category, builtin_selected, calculate_selection |
| `jwxt.py` | 1644 | 吉大本科教务（iedu.jlu.edu.cn 金智 jwapp）HTTP 客户端。  | captcha_util, core, des_tpass, endpoints, network, secure_store | exams, netstatus, sessions, webvpn | — | JwxtError, LoginError, NetworkError, SessionExpiredError, SecondFactorError, LoginStep, WechatCodeResult, PendingSecondFactor, config_dir, default_cred_path, default_session_path, captcha_save_path, save_credentials, load_credentials, account_password, list_accounts, delete_account, session_status_path, mark_session_expired, session_status, remember_me_fields, looks_like_login_redirect, parse_weeks_skzc, clean_teacher, extract_cas_error, friendly_cas_error, normalize_username, classify_login_html, jar_to_list, jar_from_list, JwxtClient, row_to_course, row_to_grade, export_courses_csv, export_grades_csv, probe_reachability |
| `mcp_server.py` | 154 | MCP 接口：让 Claude、Cursor 等 AI 助手直接查询你的课表、成绩、考试、学业进度和通知。  | core | cli, jwxt, mcp_tools, oa, oa_subscribe, secure_store, sessions, ui | mcp(延迟) | main |
| `mcp_tools.py` | 221 | MCP / 命令行共用的只读查询函数（不依赖 mcp 包，方便测试）。  | core, exams | college, grade_calculator, timetable, ui | — | courses_on_day, adjustments, compute_gpa, list_grades, gpa_schemes, compute_gpa_with_scheme, exams, academic_progress, college_notices |
| `meta.py` | 923 | 教务元数据：校历、节次时间、官方学分绩点、学业完成/培养方案。  | endpoints, jwxt | core, emap | — | Unavailable, norm_time, parse_calendar, parse_periods, parse_official_gpa, parse_completion, derive_group_earned, fetch_calendar, fetch_periods, gpa_from_jw_points, response_shape, is_summary_gpa_row, is_course_endpoint, extract_gpa_payload, probe_gpa, fetch_rxyl_captions, fetch_rxyl_official_gpa, fetch_official_gpa, fetch_plan_courses, fetch_completion |
| `netstatus.py` | 72 | Android 设备当前默认网络（只读），用于解释「校园网直连」失败的常见原因。  | — | — | java(延迟) | parse, status, direct_hint, current_direct_hint, with_direct_hint |
| `network.py` | 263 | HTTPS recovery shared by desktop and Android; never disables certificate checks.  | — | secure_store | ctypes(延迟), java(延迟) | cause, error_kind, safe_to_retry, error_message, annotate, native_available, native_open, SchoolHTTPSHandler |
| `oa.py` | 665 | 吉大 OA（oa.jlu.edu.cn，万户 ezOFFICE）校内通知 —— 只读。  | jwxt | article | — | get, needs_login, parse_list, parse_time, is_dated, normalize_cached, attach_url, page_attachments, parse_detail, list_url, search_request, search_variants, pick_search, discover_channels, reach, fetch_notices, resolve_category, sort_key, save, pins_verified, cached_items, channel_fetched_at, fetch_detail, merge_detail, probe |
| `oa_subscribe.py` | 261 | OA 通知增量同步 + 关键词订阅 + 桌面提醒（只读：只 GET 列表第 1 页）。  | jwxt, oa | college, ui | plyer(延迟) | list_rules, add_rule, remove_rule, match, sync, record_matches, recent_matches, notify, watch_once, api |
| `overlay.py` | 296 | 课表个人修改层（原型）：教务课表 + 调停课合并之后，再叠加同学自己的增 / 删 / 改。  | core | — | — | course_key, base_of, new_id, apply_overlay, to_courses, empty, normalize, validate_doc, term_ops, with_ops, merge_import, parse_target, make_op, remove, update, ack, detach |
| `plan.py` | 675 | 培养方案课程明细（xsfacx / xywccx 等）：EMAP 发现 → 元数据（含标题）→ 调用动作（先不带 XH）。  | emap, endpoints, jwxt | meta | — | explore, fetch_all, is_done, credit_of, normalize, merge, debug_known, fetch_known, fetch_plan, tree_nodes, build_tree, walk_courses, tree_summary, diagnose, attach_to_completion |
| `rooms.py` | 861 | 空教室查询（金智 EMAP「空闲教室查询」kxjscx 应用）。  | emap, jwxt | endpoints, meta | — | RoomQuery, Room, parse_periods_arg, study_time_for_periods, periods_for_study_time, expand_weeks, week_and_weekday, parse_search_fields, query_model_controls, fetch_meta, is_special_room, fetch_all_pages, post_filter, row_to_room, discover, query_rooms, week_dates, free_date_label, label_free_date, query_rooms_any, cached_meta, full_meta, fetch_code_list, campus_codes_from_jc, list_campuses, list_codes, list_room_types, extra_search_fields, list_buildings, campus_name, filter_buildings, probe |
| `secure_store.py` | 368 | 本地凭据 / 会话的加密存储。  | — | — | cryptography(延迟), java(延迟), keyring(延迟) | SecureStoreError, AndroidKeystore, backend_name, can_encrypt, SecretFile, json_exists, save_json, touch_cache_meta, load_json, cache_meta |
| `sessions.py` | 342 | 校园各站点的会话层（通用）。  | jwxt, secure_store | — | — | Site, SiteSessionExpired, site, save_cookies, load_cookies, client, clear, mark_expired, status, all_status, register_check, find_check, check, register_vpn_url, vpn_url, site_dict, save_cas_from_jar, migrate_cas_from_jwxt, refresh_via_cas, keepalive |
| `sso.py` | 150 | Browser handoff using fresh CAS tickets, never exported cookies.  | jwxt, sessions | campus | — | capable, with_flag, last_status, BrowserJumpError, issue_ticket, jump_url |
| `sync.py` | 170 | 一键同步：用已保存会话把课表/成绩/考试/校历/节次/官方绩点/学业完成/校内通知写入数据目录。  | exams, jwxt, meta | academic, adjust, endpoints, oa, secure_store | — | adjustments_enabled, sync_all |
| `timetable.py` | 131 | 课表的唯一读取入口：教务原课表 → 调停课（按设置）→ 个人修改。  | adjust, core, overlay | — | — | current_term, adjustments_enabled, jwxt_courses, load_adjustments, load_overlay, build, view, to_courses, courses, root_for_csv, courses_from_csv |
| `ui.py` | 1669 | `jlu-toolkit ui`：本地网页界面（标准库 http.server，仅监听 127.0.0.1）。 （范围外，仅列依赖） | core, exams, jwxt, ui_page, web_login | academic, adjust, article, campus, college, connectivity, grade_calculator, netstatus, oa, oa_subscribe, overlay, rooms, secure_store, sessions, sso, sync, timetable, ui_prefs, update_check, webvpn | — | — |
| `ui_check.py` | 124 | 无头 UI 自检：在本机随机端口启动网页服务，用真实本地数据请求 /、/api/data、/api/session， 再经 API 跑一次空教室查询。只打印计数（ASCII JSON），不打印任何数据值。 | — | ui | — | run, main |
| `ui_page.py` | 1250 | 单页应用（内联 CSS/JS，无外部依赖）。（范围外，仅列依赖） | — | — | — | — |
| `ui_prefs.py` | 69 | 界面偏好（主题等 jlu-* 键）落盘，避免端口变化导致 WebView localStorage 丢失。 | — | — | — | load, update, inline_script |
| `update_check.py` | 201 | Quiet "new version available" check against the public GitHub release.  | __version__ | network | — | current_version, parse_version, is_newer, summarize, CheckFailed, check, local |
| `web_login.py` | 175 | App / Web UI 内登录：把 CLI 的交互式登录拆成几个无状态的 HTTP 步骤。  | captcha, jwxt | — | — | LoginFlow |
| `webvpn.py` | 166 | Explicit direct/WebVPN routes for JWXT and school OA, with application-owned sessions.  | — | campus, jwxt, sessions, web_login | — | mode, set_mode, record_connection, canonical_url, request_url, RedirectHandler, connect, finish_connected, direct_login_flow, login_flow, state |

第三方依赖要点：`cryptography` 在 `campus.py` 为**顶层无保护导入**（B20），在 `secure_store` 为延迟导入；`keyring`、`PIL`、`openpyxl`、`xlrd`、`plyer`、`pystray`、`mcp` 均延迟导入（缺失时降级或报错提示）；`java` 为 Chaquopy 桥（Android）；`ctypes` 用于 Windows WinHTTP（network.py）；`ddddocr` 为可选 OCR（captcha_util）。

### 1.3 依赖图（实线 = 顶层导入，虚线 = 函数内导入）

```mermaid
graph LR
  academic --> endpoints
  academic --> jwxt
  academic --> meta
  academic --> plan
  academic --> secure_store
  adjust --> core
  adjust -.-> jwxt
  campus --> jwxt
  campus -.-> sessions
  captcha --> captcha_util
  captcha_util -.-> captcha_solver
  cli --> core
  cli --> exams
  cli --> jwxt
  cli -.-> adjust
  cli -.-> campus
  cli -.-> captcha_solver
  cli -.-> captcha_util
  cli -.-> endpoints
  cli -.-> explore
  cli -.-> mcp_tools
  cli -.-> meta
  cli -.-> oa
  cli -.-> oa_subscribe
  cli -.-> overlay
  cli -.-> plan
  cli -.-> rooms
  cli -.-> secure_store
  cli -.-> sessions
  cli -.-> sync
  cli -.-> timetable
  cli -.-> ui
  cli -.-> webvpn
  college -.-> article
  college -.-> network
  connectivity -.-> jwxt
  connectivity -.-> netstatus
  desktop --> jwxt
  desktop -.-> ui
  emap --> jwxt
  emap -.-> endpoints
  explore --> jwxt
  explore -.-> rooms
  explore -.-> ui
  jwxt --> captcha_util
  jwxt --> core
  jwxt --> des_tpass
  jwxt --> endpoints
  jwxt --> network
  jwxt --> secure_store
  jwxt -.-> exams
  jwxt -.-> netstatus
  jwxt -.-> sessions
  jwxt -.-> webvpn
  mcp_server --> core
  mcp_server -.-> cli
  mcp_server -.-> jwxt
  mcp_server -.-> mcp_tools
  mcp_server -.-> oa
  mcp_server -.-> oa_subscribe
  mcp_server -.-> secure_store
  mcp_server -.-> sessions
  mcp_server -.-> ui
  mcp_tools --> core
  mcp_tools --> exams
  mcp_tools -.-> college
  mcp_tools -.-> grade_calculator
  mcp_tools -.-> timetable
  mcp_tools -.-> ui
  meta --> endpoints
  meta --> jwxt
  meta -.-> core
  meta -.-> emap
  network -.-> secure_store
  oa --> jwxt
  oa -.-> article
  oa_subscribe --> jwxt
  oa_subscribe --> oa
  oa_subscribe -.-> college
  oa_subscribe -.-> ui
  overlay --> core
  plan --> emap
  plan --> endpoints
  plan --> jwxt
  plan -.-> meta
  rooms --> emap
  rooms --> jwxt
  rooms -.-> endpoints
  rooms -.-> meta
  sessions --> jwxt
  sessions --> secure_store
  sso --> jwxt
  sso --> sessions
  sso -.-> campus
  sync --> exams
  sync --> jwxt
  sync --> meta
  sync -.-> academic
  sync -.-> adjust
  sync -.-> endpoints
  sync -.-> oa
  sync -.-> secure_store
  timetable --> adjust
  timetable --> core
  timetable --> overlay
  ui --> core
  ui --> exams
  ui --> jwxt
  ui --> ui_page
  ui --> web_login
  ui -.-> academic
  ui -.-> adjust
  ui -.-> article
  ui -.-> campus
  ui -.-> college
  ui -.-> connectivity
  ui -.-> grade_calculator
  ui -.-> netstatus
  ui -.-> oa
  ui -.-> oa_subscribe
  ui -.-> overlay
  ui -.-> rooms
  ui -.-> secure_store
  ui -.-> sessions
  ui -.-> sso
  ui -.-> sync
  ui -.-> timetable
  ui -.-> ui_prefs
  ui -.-> update_check
  ui -.-> webvpn
  ui_check -.-> ui
  update_check -.-> network
  web_login --> captcha
  web_login --> jwxt
  webvpn -.-> campus
  webvpn -.-> jwxt
  webvpn -.-> sessions
  webvpn -.-> web_login
```

## 2. 远端接口清单

> 约定：除特别说明，HTTP 栈都是 `jwxt.JwxtClient._request`（jwxt.py:606-678，urllib + CookieJar + `network.SchoolHTTPSHandler` + `webvpn.RedirectHandler`）。默认请求头（jwxt.py:614-618）：`User-Agent` = `UA`（jwxt.py:66-69，Windows Chrome 124：`Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36`）、`Accept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8`、`Accept-Language: zh-CN,zh;q=0.9,en;q=0.8`。超时默认 25s（jwxt.py:523）。响应解码：`resp.headers.get_content_charset() or "utf-8"`，errors=replace；**HTTPError 分支一律按 utf-8 解码**（jwxt.py:664）。
> `_request` 返回 `(status, text, final_url, raw_bytes)`；4xx/5xx 不抛异常而是走 HTTPError 分支返回（allow_redirects=False 时 3xx 也在这里返回，final=urljoin(url, Location)）；URLError/OSError/HTTPException → `NetworkError(message, kind)`（kind 来自 `network.error_kind`）。**整个操作不重放**（jwxt.py:674-676 注释：避免重复提交密码/OTP POST），恢复只在单个 HTTPS 跳上做（见 network.py）。
> WebVPN 路由（route=="webvpn"）下：请求前 `_restore_vpn_cookies()`（jwxt.py:544-557），URL 经 `webvpn.request_url` 改写（仅 iedu.jlu.edu.cn 与 oa.jlu.edu.cn），若改写后主机为 vpn.jlu.edu.cn 则 `Referer` 也改写、`Origin` 强制为 `https://vpn.jlu.edu.cn`（jwxt.py:623-630）；响应 final URL 用 `webvpn.canonical_url` 还原；若逻辑主机是 iedu/oa 但最终落在 vpn.jlu.edu.cn 或 service 指向 vpn 的 CAS 页 → `NetworkError("应用内 WebVPN 会话不可用…", "webvpn")`（jwxt.py:649-658）。逻辑主机为 iedu 且 status<400 时 `webvpn.record_connection(route)`（jwxt.py:659-660，仅内存）。

### 2.1 统一身份认证 CAS（cas.jlu.edu.cn/tpass，Neusoft TPASS）

常量：`CAS_BASE="https://cas.jlu.edu.cn/tpass"`、`CAS_LOGIN=CAS_BASE+"/login"`、`CAS_CODE=CAS_BASE+"/code"`、`CAS_RECHECKCODE=CAS_BASE+"/recheckcode"`、默认 `CAS_SERVICE="https://iedu.jlu.edu.cn/"`（jwxt.py:43-49）。

| # | 方法 / URL | 代码位置 | 参数 / 请求头 | 响应与解析 | 错误判定 |
|---|---|---|---|---|---|
| C1 | GET `https://cas.jlu.edu.cn/tpass/login?service=<quote(service, safe='')>` | `JwxtClient.fetch_login_page` jwxt.py:749-777 | 额外头 `Accept`(html)、`Upgrade-Insecure-Requests: 1`；跟随重定向 | HTML。`lt`：`_LT_RE` `(?:id|name)="lt"[^>]*value="([^"]*)"`，回退 `_LT_RE2` `value="([^"]*)"[^>]*(?:id|name)="lt"`（jwxt.py:71-72,372-374）；`execution`：`_EXEC_RE` `name="execution"[^>]*value="([^"]*)"`，缺省 `"e1s1"`（jwxt.py:73,764-765）；提交地址：`_FORM_ACTION_RE` 取 `<form id="loginForm" action="…">` 并 urljoin 到 `https://cas.jlu.edu.cn`，缺失时回退 `CAS_LOGIN?service=…`（jwxt.py:84-87,423-428）；同页还会提取"记住我"字段 `remember_me_fields`（jwxt.py:328-340，正则 `<input\b[^>]*\bname=["']((?:remember|rememberMe|rememberme|warn)[\w-]*)["'][^>]*>`，跳过 `warn`，value 为空/false/0 时改为 `"true"`，最多 2 个） | status≠200 → `NetworkError("CAS 登录页 HTTP {code}")`；无 lt → `JwxtError("登录页未找到 lt，页面结构可能已变更")` |
| C2 | POST `<form action>`（通常 `/tpass/login?service=…`） | `login_password` jwxt.py:822-935 | **不跟随重定向**。表单（顺序固定，jwxt.py:841-851）：`rsa`=`strEnc(username+password+lt,"1","2","3")`、`ul`=len(username)、`pl`=len(password)、`sl`="0"（**缺 sl 会 HTTP 500**）、`lt`、`execution`、`_eventId`="submit"，再追加 remember 字段。请求头 `_browser_post_headers`（jwxt.py:783-796）：`Content-Type: application/x-www-form-urlencoded`、`Origin: https://cas.jlu.edu.cn`、`Referer: CAS_LOGIN?service=<quoted>`、`Accept`、`Accept-Language`、`Cache-Control: max-age=0`、`Upgrade-Insecure-Requests: 1`、`Sec-Fetch-Dest: document`、`Sec-Fetch-Mode: navigate`、`Sec-Fetch-Site: same-origin`、`Sec-Fetch-User: ?1`。username 先 `normalize_username`（trim，剥掉 `@mails.jlu.edu.cn`/`@jlu.edu.cn`/`@mail.jlu.edu.cn` 后缀，jwxt.py:89-93,413-420），password 仅 strip | 3xx → `_follow_redirects`（jwxt.py:798-820）手动跟随最多 8 跳（301/302/303/307/308），每跳 GET 带 `Referer: https://cas.jlu.edu.cn/`，记录脱敏链路（`_redact_url` 抹 ticket/jsessionid/tpasssessionid/*token*，jwxt.py:506-519）。最终 HTML 交 `classify_login_html`（jwxt.py:431-460，规则见 §3.3） | 见 §3.3 判定树；"ticket= 且在 iedu 但回跳失败" → `NetworkError("CAS 已放行（已签发 ticket），但无法完成到教务站点的回跳…")`（jwxt.py:919-923） |
| C3 | GET `https://cas.jlu.edu.cn/tpass/code?<毫秒时间戳>` | `download_captcha` jwxt.py:937-1016 | `Referer: CAS_LOGIN?service=<pending.service 或 CAS_SERVICE>`、`Accept: image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8`、`Accept-Language: zh-CN,zh;q=0.9`；需带当前会话 cookie | 原始字节（约 70×36、1.5–2KB JPEG）→ `captcha_util.validate_captcha_bytes(raw, content_type)` 校验魔数/尺寸 | status≠200 → `SecondFactorError("获取图形验证码失败 HTTP {code}")`；非图片 → `SecondFactorError("验证码不是有效图片：…；Content-Type=…；bytes=…；正文开头=…")` |
| C4 | GET `https://cas.jlu.edu.cn/tpass/recheckcode?code=<quote(captcha.strip())>&t=<毫秒>` | `request_wechat_code` jwxt.py:1018-1072 | 发送前往 jar 写入 cookie `recheck_djsendtime=<now_ms+120000>`（domain `cas.jlu.edu.cn`, path `/`, 会话 cookie，jwxt.py:1023-1044，模仿浏览器倒计时）；头 `X-Requested-With: XMLHttpRequest`、`Referer: CAS_LOGIN?service=…`、`Accept: */*` | **结果不在 body，而在响应 Set-Cookie `recheck_mobile_error_info`**：`success`→SUCCESS、`img_code_error`→CAPTCHA_ERROR、`get_times_more`→TOO_FREQUENT、`get_session_error`→SESSION_EXPIRED，其他/缺失→FAILED（jwxt.py:1061-1072；枚举 `WechatCodeResult` jwxt.py:131-136） | 空验证码 → `SecondFactorError("图形验证码不能为空")`；status≠200 → FAILED |
| C5 | POST `https://cas.jlu.edu.cn/tpass/login?service=<quote(pending.service)>` | `login_second_factor` jwxt.py:1074-1149 | **不跟随重定向**。表单：`rsa`=""、`ul`=""、`pl`=""、`sl`=""、`lt`=pending.lt、`execution`=pending.execution、`_eventId`=pending.event_id、`code`=图形码.strip()、`WxCode`=微信码.strip()、`not_exit_number`=""、`service_id`=""；头 `Content-Type`、`Referer`=post_url、`Origin: https://cas.jlu.edu.cn` | 3xx 时：若 route=direct、Location 主机为 iedu 且 query `ticket` 以 `ST-` 开头，先 `sessions.save_cas_from_jar`（保存 CAS cookie，作为"可经 WebVPN 继续"的依据，jwxt.py:1108-1113），再 `_follow_redirects` | 跟随失败 → `NetworkError("二次认证已返回跳转，但后续连接失败；尚未完成登录。…", kind, can_connect_vpn)`（direct 时附 `netstatus.with_direct_hint`）；HTML 含"验证码错误"→FAILED；仍是二次认证页 → 更新 pending.lt/execution 后 FAILED；落在 iedu → SUCCESS；含 ticket 未落地 → NetworkError；其他业务站 200/302 → SUCCESS |
| C6 | GET `https://cas.jlu.edu.cn/tpass/login?service=<quote(app_index)>` | `enter_emap_app` jwxt.py:1215-1239 | 用 jar 中 CAS cookie（CASTGC/TGC/tpasssessionid 等任一 cas.jlu.edu.cn cookie）静默换票，跟随重定向 | final 主机须为 iedu 且无 `id="loginForm"` | 否则 `mark_session_expired("emap_cas_exchange_failed")` + `SessionExpiredError` |

### 2.2 本科教务 iedu.jlu.edu.cn（金智 EMAP jwapp）

`endpoints.py` 是"已验证接口唯一事实来源"（endpoints.py:1-5）。`HOST="https://iedu.jlu.edu.cn"`（:11）。`Endpoint` dataclass（:18-37）：`app`、`path`、`datas_key`（取 `datas.<key>.rows`）、`fixed` 固定参数、`ctx` 需注入的上下文参数名、`query_setting`（以 querySetting JSON 传入的上下文参数名）、`paged`、`defaults`、`referer_hash`、`note`；`index` = `{HOST}/jwapp/sys/{app}/*default/index.do`，`referer` = `index + "?EMAP_LANG=zh"`（浏览器不发 #片段）。

`build_form(ep, ctx, page, page_size=200)`（endpoints.py:85-106）：从 `fixed` 起步；对 `ctx` 中每个名字取上下文值，缺失则用 `defaults`，若是 `XH`/`PYFADM`/`XNXQDM` 且无默认 → 返回 None（调用方回退）；`query_setting` 生成 `[{"name":k,"value":v,"linkOpt":"AND","builder":"equal"}]`，任一缺失返回 None；`paged` 且给了 page 时加 `pageSize`/`pageNumber`。`scrub(obj)`（:109-116）递归删除 `PRIVATE_KEYS={"XH","XM","WID","PYFADM","SFZJH","SJHM","DZYX"}` 及其 `*_DISPLAY`（落盘前调用）。`MAX_TOTAL=2000`（:15）：单接口 totalSize 超过即视为未过滤的全校数据，拒绝且不翻页。

**EMAP 通用 POST**（`JwxtClient._post_form` jwxt.py:1261-1305；只读变体 `post_raw` jwxt.py:1377-1394 不抛 HTTP 异常）：`POST https://iedu.jlu.edu.cn<path>`，body `application/x-www-form-urlencoded`，头：`Content-Type: application/x-www-form-urlencoded; charset=UTF-8`、`Accept: application/json, text/javascript, */*; q=0.01`、`X-Requested-With: XMLHttpRequest`、`Referer: <应用 index.do>`、`Origin: https://iedu.jlu.edu.cn`。错误判定顺序：403 → `JwxtError("{path} HTTP 403：通常是未先进入应用入口（缺少 _WEU 等）…")`；`looks_like_login_redirect(final, text)`（仅当 code≠200 或正文不以 `{` 开头时才看正文）→ `try_cas_refresh()` 成功则重试一次，否则（mark_expired=True 时）`mark_session_expired(path)` + `SessionExpiredError`；code≠200 → `JwxtError("{path} HTTP {code}")`；JSON 解析失败且正文含 `loginForm`/`/tpass/login`/`二次认证` → 同上过期处理，否则 `JwxtError("{path} 返回非 JSON")`。`post_raw` 只在登录重定向时 `mark_session_expired`，返回 `(status,text,final)`。

**进入应用**（`enter_emap_app(app_index)` jwxt.py:1173-1259）：GET `app_index`（头 `Referer: https://iedu.jlu.edu.cn/jwapp/sys/emaphome/portal/index.do`、`Accept`、`Upgrade-Insecure-Requests: 1`）激活 `_WEU` 等业务 Cookie；若落在 CAS / 出现 loginForm / 主机≠iedu 且 200/302 → 无 CAS cookie 时从 `sessions.load_cookies("cas")` 补齐，仍无则 `SessionExpiredError("教务登录已过期…")`；有则走 C6 换票并 `save_session()`；随后 403 → JwxtError，主机≠iedu → NetworkError；最后再 GET 门户 `IEDU_PORTAL`（`Referer: app_index`, `Accept: text/html,*/*`），失败忽略。

| 名称（endpoints.KNOWN） | 应用 / 路径 | datas key | 参数 | 调用方 / 解析 |
|---|---|---|---|---|
| current_term | wdkb · `/jwapp/sys/wdkb/modules/jshkcb/dqxnxq.do` (endpoints.py:46) | dqxnxq | 空表单 | `current_semester` jwxt.py:1307-1313：先 enter `REF_SCHEDULE`，取 `rows[0].DM`（如 `2025-2026-1`） |
| schedule | wdkb · `/jwapp/sys/wdkb/modules/xskcb/cxxszhxqkb.do` (:47) | cxxszhxqkb | `XNXQDM` | `fetch_schedule` jwxt.py:1315-1324 → `row_to_course`（jwxt.py:1463-1488，字段见 §5.1） |
| grades | cjcx · `/jwapp/sys/cjcx/modules/cjcx/xscjcx.do` (:48) | xscjcx | `querySetting`=JSON 两条件（`{"name":"SFYX","caption":"是否有效","linkOpt":"AND","builderList":"cbl_m_List","builder":"m_value_equal","value":"1","value_display":"是"}`、`{"name":"SHOWMAXCJ","caption":"显示最高成绩",…,"value":"0","value_display":"否"}`，ensure_ascii=False）、`*order`=`-XNXQDM,-KCH,-KXH`、`pageSize`=1000、`pageNumber`=1；**若 0 行则以 `querySetting="[]"` 重试一次** | `fetch_grades` jwxt.py:1326-1374 → `row_to_grade`（jwxt.py:1491-1516） |
| exams | studentWdksapApp · `/jwapp/sys/studentWdksapApp/WdksapController/cxxsksap.do` (:49) | cxxsksap | `requestParamStr`=JSON `{"XNXQDM":…,"*order":"-KSRQ,-KSSJMS"}` | `fetch_exams` 第 1 次尝试 jwxt.py:1403-1408（**注意：常量命名对调**，`EP_EXAMS`=exams_alt、`EP_EXAMS_ALT`=exams，jwxt.py:62-63，但配对正确） |
| exams_alt | studentWdksapApp · `/jwapp/sys/studentWdksapApp/modules/wdksap/wdksap.do` (:50) | wdksap | `XNXQDM`、`*order`=`-KSRQ,-KSSJMS` | `fetch_exams` 第 2 次尝试 jwxt.py:1409；两次都走 `post_raw`；全部失败 → `JwxtError("考试安排获取失败：{last_err}（可运行 jlu-toolkit explore 帮助定位）")`；行 → `exams.row_to_exam(r, _emap_str)` |
| calendar | wdkb · `/jwapp/sys/wdkb/modules/xskcb/cxxljc.do` (:52) | cxxljc | 见 meta.py | 校历 |
| periods | wdkb · `/jwapp/sys/wdkb/modules/jshkcb/jc.do` (:53) | jc | 见 meta.py | 节次时间 |
| official_gpa | cjcx · `/jwapp/sys/cjcx/modules*cjcx/rxylgpacx/rxylgpacxcx.do`（**字面量 `*`**）(:55-56) | rxylgpacxcx | fixed `pageSize=10,pageNumber=1` | 官方 GPA |
| official_gpa_enc | cjcx · `/jwapp/sys/cjcx/modules%2Acjcx/rxylgpacx/rxylgpacxcx.do` (:57-58) | rxylgpacxcx | 同上 | 字面量 `*` 失败时的回退 |
| rooms_query | kxjas · `/jwapp/sys/kxjas/modules/kxjscx/cxkxjs.do` (:60-61) | cxkxjs | paged；字段由元数据决定（见 rooms.py） | referer_hash `kxjscx` |
| rooms_meta | kxjas · `/jwapp/sys/kxjas/modules/kxjscx.do` (:62) | — | `GET ?*json=1` | 字段/检索字段/字典 URL |
| completion | xywccx · `/jwapp/sys/xywccx/modules/xywccx/cxxsscfa.do` (:64) | cxxsscfa | fixed `SCLBDM=04`、`*order=-CZSJ` | 学业完成 |
| completion_groups | xywccx · `…/xywccx/cxscfakz.do` (:65-66) | cxscfakz | ctx `XH,PYFADM,BYNJDM,SCLBDM`；defaults `BYNJDM="-"`、`SCLBDM="04"` | |
| student_info | xywccx · `…/xywccx/cxxsjbxx.do` (:67) | cxxsjbxx | fixed `pageSize=10,pageNumber=1` | |
| student_plan | xywccx · `…/xywccx/cxscfa.do` (:68) | cxscfa | fixed `pageSize=10,pageNumber=1` | |
| plan_courses | xywccx · `…/xywccx/cxscfakzkc.do` (:71-73) | cxscfakzkc | ctx `XH,PYFADM,BYNJDM,SCLBDM`、paged、defaults 同上（注释 :69-70：只带 XH+PYFADM 时服务端返回 0 行） | |
| plan_row | xsfacx · `/jwapp/sys/xsfacx/modules/pyfacxepg/grpyfacx.do` (:75) | grpyfacx | — | 个人培养方案 |
| plan_tree | xsfacx · `/jwapp/sys/xsfacx/modules/pyfacxepg/kzcx.do` (:76-77) | kzcx | querySetting(`PYFADM`)、paged；referer_hash `ckgrpyfa` | |

应用入口常量：`REF_SCHEDULE=https://iedu.jlu.edu.cn/jwapp/sys/wdkb/*default/index.do`、`REF_GRADES=…/cjcx/*default/index.do`、`REF_EXAMS=…/studentWdksapApp/*default/index.do`、门户 `IEDU_PORTAL=https://iedu.jlu.edu.cn/jwapp/sys/emaphome/portal/index.do`（jwxt.py:50,58-61）。

**会话探测** `session_alive`（jwxt.py:733-747）：GET `REF_SCHEDULE`；主机≠iedu、code∉{200,302} 或 `looks_like_login_redirect` → `try_cas_refresh()` 成功则递归再探，否则 `mark_session_expired("session_alive")` 返回 False；成功写 `session_status=ok`。NetworkError → False（不改状态）。

**可达性探针** `probe_reachability(timeout=12)`（jwxt.py:1585-1643）：依次 C1、C3（存到 `jlu_cas_captcha_probe.jpg`）、C4（code="0000"，无会话时预期 `get_session_error`）、GET `IEDU_PORTAL`，各自 try/except 汇总为 `{cas, captcha, recheckcode, iedu}`。

### 2.3 WebVPN（vpn.jlu.edu.cn）路由层（webvpn.py）

- `SERVICE="https://vpn.jlu.edu.cn/login?cas_login=true"`（webvpn.py:14）：WebVPN 作为 CAS service 的回调地址。`OA_HOST="oa.jlu.edu.cn"`（:15）。
- `request_url(url)`（:65-74）：**只**把主机为 `iedu.jlu.edu.cn` 或 `oa.jlu.edu.cn` 的 URL 用 `campus.vpn_url` 改写成 WebVPN 形式；CAS、学院站、VPN 登录本身不改写（CAS ticket 必须保持在原 service URL 上）。
- `canonical_url(url)`（:54-62）：主机为 vpn.jlu.edu.cn 且路径以 `/https/`、`/http/`、`/https-`、`/http-` 开头时 `campus.vpn_url_decode` 还原；解码失败原样返回。
- `RedirectHandler.redirect_request`（:77-86）：route=="webvpn" 时对**每一跳**重定向目标做 `request_url(canonical_url(newurl))`（包括 ST 回调），而非只改第一跳。
- `connect()`（:89-105）：新建 direct 客户端 → `sessions.migrate_cas_from_jwxt()` → 载入 `sessions.load_cookies("cas")`（无则 `LoginError("统一认证会话不可用…")`）与 `"vpn"` cookie → GET `CAS_LOGIN?service=quote(SERVICE)`；final 是登录页或主机≠vpn.jlu.edu.cn → `LoginError("未能建立应用内 WebVPN 会话…")`；code≥400 → `LoginError("学校 WebVPN 尚未确认登录…")`；→ `finish_connected`。
- `finish_connected(c)`（:108-126）：`campus.check_vpn(c)["logged_in"] is True` 否则 LoginError；`sessions.save_cookies("vpn", jar_to_list(c.jar))`（**整罐 cookie，含 CAS cookie**，注释称"供后续换票"）；`sessions.save_cas_from_jar`；`set_mode("webvpn")`；`c.route="webvpn"`；尝试 `enter_emap_app(REF_SCHEDULE)` + `save_session()`，失败只给 warning。返回 `{**state(), "jwxt_ready": bool, "warning": str}`。
- `direct_login_flow()`（:129-150）：`LoginFlow(client_factory=…route="direct" 且 _restore_saved_cas=False, on_success=finish)`；finish：`bootstrap_emap_apps()`（失败忽略）→ `save_session()` → `set_mode("direct")` → `{"mode":"direct","jwxt_ready":True}`。
- `login_flow()`（:153-157）：`LoginFlow(client_factory=route="direct", service=SERVICE, on_success=finish_connected)`——即用账号密码直接对 WebVPN service 走 CAS。
- `state()`（:160-165）：`{"ok":True,"mode":mode(),"vpn":sessions.status("vpn"),"last_connection":{route,checked_at},"note":"教务与学校 OA 在校园网内选择直连，校外选择应用内 WebVPN，不自动切换通道。学院官网通知仍独立直连。"}`。

### 2.4 其它校园站点（campus.py 会话存活钩子与匿名探测，只读 GET）

常量（campus.py:34-41，注释"2026-10-15 校园网实测"）：`PAY_HOME=https://ip.jlu.edu.cn/pay/?menu=home`、`PAY_LOGIN=https://ip.jlu.edu.cn/pay/`、`XSXK_NOW=https://icourses.jlu.edu.cn/xsxk/web/now`、`XSXK_INDEX=https://icourses.jlu.edu.cn/xsxk/profile/index.html`、`ILEARN_MAIN=https://ilearntec.jlu.edu.cn/coursecenter/main/index`、`VPN_PORTAL=https://vpn.jlu.edu.cn/`、`LIB_HOME=https://lib.jlu.edu.cn/`、`LIB_LOGIN=https://lib.jlu.edu.cn/login`。返回约定 `{"logged_in": True|False|None, "reason": str}`，判定过期时 `sessions.mark_expired` 并抛 `SiteSessionExpired`（`_expire` campus.py:60-64）。

| 钩子 | 请求 | 过期判定 | 其它 |
|---|---|---|---|
| `check_jwxt` campus.py:147-152 | GET `REF_SCHEDULE` | 主机≠iedu、code∉{200,302}、或登录页 | 否则 logged_in=True |
| `check_pay` :155-168 | GET `PAY_HOME` | 正文含"请先登录"/"页面超时"/`name="pwd"`/`img_safecode` | code∉{200,302} → None |
| `check_xsxk` :171-199 | GET `XSXK_NOW`，头 `Accept: application/json, text/plain, */*`、`X-Requested-With: XMLHttpRequest`、`Referer: XSXK_INDEX` | JSON 且 `code`∈{"401","402","403"}；非 JSON 且（final 含 profile/index.html、前 200 字含"错误"、含 loginForm）；其余非 JSON 200/302 也判过期 | JSON code=="200" 或含 `data` → True |
| `check_ilearn` :202-215 | GET `ILEARN_MAIN` | final 主机含 cas.jlu.edu.cn、路径含 `cas-server`、登录页；或路径含 login 且不含 coursecenter | 路径含 coursecenter 或主机为 ilearntec/ilearn → True |
| `check_vpn` :218-235 | GET `VPN_PORTAL`（NetworkError → None） | 落到 CAS/登录页；路径 `/login`；含"统一身份认证登录"；前 4000 字含"统一身份认证/师生普通登录/管理员登录"且含 password | 主机以 vpn.jlu.edu.cn/vpns.jlu.edu.cn 结尾 → True |
| `check_lib` :238-249 | GET `LIB_HOME` | 从不判过期 | 正则 `isLogin\s*=\s*(true|false)`：true → True，false/缺失 → None |

匿名探测 `probe(session)`（campus.py:415-443，CLI `campus --probe`）：对 `_SITES_PROBE`（pay→`/pay/`、xsxk→profile/index.html、ilearn→`https://ilearntec.jlu.edu.cn/`、vpn、lib）各 GET 一次，xsxk 额外 GET `https://icourses.jlu.edu.cn/xsxk/profile/js/index.min.js` 抽候选路径，ilearn 额外 GET `ILEARN_MAIN`，lib 额外 GET `LIB_LOGIN`；再 GET `https://iedu.jlu.edu.cn/`。报告字段：`id,name,url,reachable,status,final_host,final_path,redirects_to_cas,login_type(cas/own+captcha/own/none_or_unknown),cas_reusable(yes/maybe/no/unknown),candidate_readonly,vpn_url_sample,needs_login_to_confirm,title,notes,error`；顶层 `vpn_key`（明文输出当前 VPN_KEY）、`vpn_format`。`_api_candidates` 的预置候选路径（campus.py:289-318）：pay `/pay/?menu=home`、`/pay/img_safecode.php`、POST `menu=chklogin`（仅记录不调用）；xsxk `/xsxk/auth/captcha`、`/xsxk/web/now`、`/xsxk/web/studentInfo`、`/xsxk/elective/user`、`/xsxk/elective/batch/confirm`；ilearn `/user/webLoginV2`、`/user/checkSchoolEnable`、`/coursecenter/main/index`、`https://ilearn.jlu.edu.cn/cas-server/login`、`https://ilearn.jlu.edu.cn/coursecenter/`；lib `/login → cas…/sso/login/3rd/30569`、`/page/ck/library_first_banner`。**这些站点除存活检查外没有任何取数实现**。

### 2.5 匿名连通性检测（connectivity.py）

`TARGETS`（connectivity.py:11-16）：`cas` `https://cas.jlu.edu.cn/tpass/login`、`jwxt` `https://iedu.jlu.edu.cn/`、`oa` `https://oa.jlu.edu.cn/defaultroot/`、`vpn` `https://vpn.jlu.edu.cn/`。`check_one(target, timeout=6)`（:19-34）：全新 direct 客户端（不加载会话）GET，`reachable = 200<=code<400`，记录 `http_status, final_host, transport("system"|"python"), error_kind, error, milliseconds`。`check_all()`（:63-78）4 线程并发，返回 `{ok, checked_at, python, tls_library, services, note, hint?, pattern?("offcampus_direct_gap"), device_hint?}`；`advice_from_services`（:41-60）：CAS 与 VPN 门户可达但 jwxt 或 OA 直连不通 → 提示改用 WebVPN。

### 2.6 浏览器免登（sso.py）

见 §3.9：GET `https://cas.jlu.edu.cn/tpass/login?service=<目标 service>`（不跟随重定向），从 `Location` 取 `ticket=ST-…`。目标：教务门户、`https://jwcidentity.jlu.edu.cn/iplat-pass-jlu/thirdLogin/jlu/login`（学在吉大）、`https://vpn.jlu.edu.cn/login?cas_login=true`；缴费仅打开 `https://ip.jlu.edu.cn/pay/`。

### 2.7 EMAP 通用发现（emap.py，explore/回退用，只读）

- `rows_any(obj)`（emap.py:53-71）：兼容三种响应形态 → `(datas_key, rows, totalSize|None)`：`datas.<k>.rows`（totalSize 取 `totalSize` 或 `total`）、`datas.<k>` 为列表、`datas` 为列表。
- `post_json(client, path, form, referer)`（:74-83）：`post_raw`；NetworkError → (None,None)；非 JSON → (code,None)。
- `fetch_paged(client, path, form, referer, page_size=200, max_pages=30, max_total=None)`（:90-106）：逐页 `pageSize/pageNumber`；任何一页 totalSize > `MAX_TOTAL`(2000) → `TooLarge`（拒绝全校未过滤数据）；页不满或累计≥total 即停。
- `call_known(client, name, ctx, paged=True, trace=None)`（:109-149）：先 `enter_emap_app(ep.index)`（LoginError 上抛，其它 JwxtError → None）；`build_form` 返回 None → 记 `skipped="missing_ctx"` 返回 None；paged 走 `fetch_paged`；Referer 用 `ep.referer`（`…/*default/index.do?EMAP_LANG=zh`）；trace 只记 `name,path,param_names,status,code,rows_page1,total,rows`。
- `App(name, route)`（:152-182）：`root=/jwapp/sys/<name>/`，`index=<HOST><root>*default/index.do`，`abs()` 规整元数据相对 URL（`cjcx/x.do` → `/jwapp/sys/<app>/modules/cjcx/x.do`，`modules/…` → `<root>modules/…`，`jwapp/…` → `/jwapp/…`）；`view_files()` 列出待扫描的 13 个视图/脚本相对路径。
- `discover(client, app, max_files=30)`（:185-223）：GET `index?EMAP_LANG=zh`（Referer 门户）→ 正则 `_SRC_RE` `(?:src|href)\s*=\s*["']([^"'#?]+\.(?:js|json|html))` 取脚本、`_DO_RE` `["'(]([\w./*-]*?\.do)\b` 取 .do 路径、`_JS_REF` 递归引用；输出 `do_paths`、`modules_seen`（`modules/(\w+)\.do$` 或 `modules/(\w+)/\w+\.do$`）。
- `module_meta(client, app, modules)`（:285-320）：对每个模块依次尝试 `GET <base><m>.do?*json=1`、`POST <path>`、`POST *json=1`、`GET <path>`（再换 `<base><route>/<m>.do`）；用 `parse_models`（:241-273：含 `url` 以 .do 结尾且不含 code 的节点 → `{name,url,fields,captions}`，caption 取 `caption/title/label/JSONParam`，排除含 6 位以上数字的标题）与 `parse_meta`（:24-49：字段名正则 `^[A-Z][A-Z0-9_]{1,30}$`，字典 URL = 含 .do 且含 code 的 url/dict/dictUrl）解析。
- 元数据接口约定（EMAP 通用）：`GET /jwapp/sys/<app>/modules/<module>.do?*json=1` 返回模块模型 JSON（控件 name/caption/字典 URL），`.../code/<uuid>.do` 类为字典接口。

### 2.8 教务元数据（meta.py）

应用入口：`APP_WDKB=REF_SCHEDULE`、`APP_CJCX=REF_GRADES`、`APP_XSFACX=https://iedu.jlu.edu.cn/jwapp/sys/xsfacx/*default/index.do`、`APP_XYWCCX=https://iedu.jlu.edu.cn/jwapp/sys/xywccx/*default/index.do`（meta.py:26-29）。网络辅助 `_post`（meta.py:336-348）：`post_raw`，code≠200 → `JwxtError("{path} HTTP {code}")`；非 JSON 且含 loginForm → `LoginError("会话已失效，请重新登录")`（**不触发 try_cas_refresh**，但 post_raw 已 mark_session_expired）；非 dict → JwxtError。

| 功能 | 请求 | 参数 | 解析 |
|---|---|---|---|
| 校历 `fetch_calendar(client, term=None)` meta.py:351-361 | 先 `current_semester()`（未给 term 时）、enter wdkb；POST `/jwapp/sys/wdkb/modules/xskcb/cxxljc.do` | `XN`=term 去掉最后 `-x` 的部分（如 `2025-2026`），`XQ`=最后一段（如 `1`），即 `term.rpartition("-")` | `datas.cxxljc.rows[0]` → `parse_calendar`（:157-170）：`XQKSRQ`→start_date（`_date` 兼容 `YYYY-MM-DD`/`YYYY/M/D`/`YYYYMMDD` 前缀），first_monday = start_date 所在周的周一，`ZZC`→total_weeks，`ZJXZC`→teaching_weeks，term 缺省 `XN-XQ`。空 → `JwxtError("校历为空")`；无开始日 → `JwxtError("校历缺少学期开始日期 XQKSRQ")` |
| 节次 `fetch_periods(client)` :364-369 | enter wdkb；POST `/jwapp/sys/wdkb/modules/jshkcb/jc.do`（空表单） | — | `datas.jc.rows` → `parse_periods`（:173-185）：丢弃 `SFSY`∈{"0","否","false"}；多校区时只取出现最多的 `XXXQ`；节次号 = `DM` → `PX` → `MC` 去非数字；时间 `KSSJ`/`JSSJ` 经 `norm_time`（:132-143：`HH:MM[:SS]` 或 3-4 位数字 `800`/`0800`，h≤23、m≤59）；同节次先到先得；按节次数字排序 → `{"1":["08:00","08:45"],…}`。空 → `JwxtError("节次时间为空或格式无法识别")` |
| 个人培养方案行 `_plan_row` :372-375 | enter xsfacx；POST `/jwapp/sys/xsfacx/modules/pyfacxepg/grpyfacx.do`（空表单） | — | `datas.grpyfacx.rows[0]`（含 `XH`、`PYFADM`、`PYFAMC`、`ZSYQXF`、`YWCXF`） |
| 官方 GPA 主路径 `fetch_rxyl_official_gpa` :749-799 | POST（`post_raw`，Referer `CJCX_REFERER=REF_GRADES+"?EMAP_LANG=zh"`）候选顺序：`/jwapp/sys/cjcx/modules%2Acjcx/rxylgpacx/rxylgpacxcx.do` → `…/modules*cjcx/rxylgpacx/rxylgpacxcx.do` → `…/modules/cjcx/rxylgpacx/rxylgpacxcx.do` → `…/modules/rxylgpacx/rxylgpacxcx.do`；上次成功的路径缓存在 `CFG/data/gpa_endpoint.txt` 并优先 | `pageSize=10`、`pageNumber=1`（无学号） | datas 中第一个非空 rows；优先含汇总键的行（`SUMMARY_GPA_KEYS` :59-64：GPA, PJJD, JQPJF, PJF, XQPJF, SSPJF, SYBXKGPA, SYBXXXKGPA, XQBXKGPA, XQBXXXKGPA, PPJDCX, PPJDZG, BXKPPJD, XWKPJJDCX, XWKPJJDZG, XWKJQPJF, ZGCJGPA）；非 star 路径必须含汇总键；`parse_official_gpa` 后至少一项命中汇总键或 `GPA_FIELDS`；字段 caption 来自 `fetch_rxyl_captions`（:707-725，元数据 `…/modules*cjcx/rxylgpacx.do`、`%2A` 版、`/modules/cjcx/rxylgpacx.do`、`/modules/rxylgpacx.do`，各试 GET `?*json=1`/POST/POST `*json=1`） |
| 官方 GPA 回退 `fetch_official_gpa(client, xh=None, grades=None)` :802-865 | 先 `_plan_row` 取 XH、`current_semester`、enter cjcx；主路径失败 → `emap.discover` + `module_meta`（含 `rxylgpacx`）→ 候选（`_gpaish`：名称/URL/字段匹配 `GPA_ACTION_HINT` :397 且不在 `COURSE_GPA_BLOCK=("cxxscj","xscjcx","/xscj/","cxxszhxqkb")`）+ `GPA_CANDIDATES`（:46-56：rxyl 四种路径、`/jwapp/sys/cjcx/modules/cjcx/cxxspjjdxx.do`(XH)、`…/cxsfwfcsj.do`(XH)、`…/cxcjcxsfkf.do`(XH)、`…/cxzxfaxfjd.do`(XH1..6 / XH)），按 rxyl<cxxspjjdxx<学期统计<其它 排序 | `_param_variants`（:515-555）逐一尝试：`XH`；`XH1..XH6`；`XH`+`*order=-XNXQDM`；`querySetting=[{"name":"XH","value":xh,"linkOpt":"AND","builder":"equal"}]`；`requestParamStr={"XH":xh}`；有学期时 `XH+XNXQDM` 与对应 querySetting；字段含 `TJLX` 时 `TJLX`∈{1,2,0,all}；GET `?XH=`（+XNXQDM）；元数据字段（`_xh_fields`）；最后空 POST | `extract_gpa_payload`（:469-512）只接受含汇总键的行/块（datas.*.rows、datas.* dict/list、datas 列表、顶层、`data/result/rows`）。全部失败 → `gpa_from_jw_points(grades)`（:378-394，教务单科绩点学分加权）→ 仍无 → `Unavailable("未找到可用的官方绩点接口（已尝试：…）")` |
| 学业完成 `fetch_completion(client, grades=None)` :881-922 | 先 `_plan_row`（失败非致命）；enter xywccx；POST `/jwapp/sys/xywccx/modules/xywccx/cxxsscfa.do` | `SCLBDM=04`、`*order=-CZSJ` | `datas.cxxsscfa.rows[0]` 为 summary；再 POST `…/xywccx/cxscfakz.do`（`XH`、`PYFADM`（summary 或 plan）、`BYNJDM`（缺省 "-"）、`SCLBDM`（缺省 "04"）），`datas.cxscfakz.rows` 为课组（失败→空）。summary 与 plan 都空 → JwxtError。`parse_completion`（§5）。若给了 grades 且有课组 earned 为 None/0 → enter xsfacx，`fetch_plan_courses(PYFADM)` + `derive_group_earned` |
| 方案课程（推算用）`fetch_plan_courses(client, pyfadm, page_size=500)` :868-878 | POST `/jwapp/sys/jwpubapp/modules/pyfa/kzkccx.do`（Referer=APP_XSFACX） | `PYFADM`、`pageSize=500`、`pageNumber`=1..5 | `datas.kzkccx.rows`；`totalSize` 控制翻页 |
| 探测 `probe_gpa(client, log)` :579-671 | explore 用：扫描 cjcx 全部动作并按变体试调用 | 同上 | 报告只含形状/字段名/命中标签（`response_shape` :425-451），去掉请求体 |

### 2.9 空教室（rooms.py，应用 kxjas，前端路由 #/kxjscx）

- 应用：`APP_NAME="kxjas"`、`ROUTE="kxjscx"`、`APP=https://iedu.jlu.edu.cn/jwapp/sys/kxjas/*default/index.do`（rooms.py:25-30；注释 :23-24：把 kxjscx 当应用名会返回 `#E2140 Not found app`）。所有 POST 都用 `client.post_raw(ep, form, APP)`（Referer = APP，**不带** `?EMAP_LANG=zh`）。
- **候选查询端点**（按顺序去重，`_attempts` rooms.py:533-548）：`KNOWN["rooms_query"]=/jwapp/sys/kxjas/modules/kxjscx/cxkxjs.do`（已验证）→ 元数据动作中匹配 `(kx|cx|jscx)` 的 → 页面发现的 .do（匹配 `(kx|cx)`、非模块元数据、非 code）→ 内置 `ENDPOINTS`（rooms.py:32-40：`kxjscx/cxkxjs.do`、`kxjscx/kxjscx.do`、`kxjscx/cxkxjas.do`、`kxjscx/cxkxjscx.do`、`kxjscx/jscx.do`、`kxjas/cxkxjas.do`、`kxjas/kxjas.do`，均在 `/jwapp/sys/kxjas/modules/` 下）。
- **参数方案**（每个端点 × 每个方案，最多 `max_tries=40` 次，上次命中的 `profile` 优先）：
  - `meta`（`_meta_scheme` :279-307，仅当元数据字段同时含校区字段 `XXXQDM/XQDM/XXXQ/SZXQ` 与日期字段 `KXRQ/RQ/CXRQ/KXSJ`）：起止节 `KSJC/QSJC`+`JSJC/ZZJC`、节次列表 `JC/KXJC/JCS`（`"3,4"`）、周次 `ZC/SKZC`、星期 `XQJ/SKXQ/XQ`、楼 `JXLDM/JZWDM/LH`、`XNXQDM`。
  - `form_kxrq_ksjc`：`XXXQDM,KXRQ,KSJC,JSJC,XNXQDM,ZC,XQ,JXLDM,pageSize=500,pageNumber=1`（空值省略）。
  - `form_rq_jc`：`XXXQDM,RQ,JC,XNXQDM,ZC,XQJ,JXLDM,pageSize=500,pageNumber=1`。
  - `form_zc_xq`：`XXXQDM,XNXQDM,ZC,XQ,KSJC,JSJC,JXLDM,pageSize,pageNumber`。
  - `querySetting`：`querySetting=[{XXXQDM},{KXRQ},{KSJC},{JSJC},{JXLDM}]`(builder equal) + `XNXQDM` + 分页。
  - `requestParamStr`：JSON `{XXXQDM,KXRQ,KSJC,JSJC,XNXQDM,ZC,XQ,JXLDM}`（不分页）。
  - 所有方案再经 `_with_filters`（:357-390）：**按周次模式**（mode=week）去掉日期键，`ZC/SKZC/KXZC` 写周次列表（`expand_weeks` 展开 "6-8,10"→"6,7,8,10"），querySetting 中追加 `{"name":"ZC","value":周列表,"builder":"m_value_equal"}` 与 `{"name":"XQ","value":星期,"builder":"equal"}`；**按日期模式**删除全部周次/星期键（`ZC,SKZC,KXZC,XQ,XQJ,SKXQ`，避免校历首周一不准时冲突）；附加筛选（`_filters` :326-341）：教室类型 `JASLXDM/JSLXDM/JASLX`（equal）、上课座位 `SKZWS/ZWS/RNRS` 与考试座位 `KSZWS/KSRS` 的范围（表单 `<键>_MIN/_MAX` + querySetting `moreEqual/lessEqual`）、其它元数据检索字段（equal）。
  - `_paged`（:478-482）：非 requestParamStr 方案统一改为 `pageSize=200,pageNumber=1`（**覆盖**方案里的 500）。
- **成功判定**：HTTP 200 + JSON + `emap.rows_any` 有结果（空 rows 也算命中）→ 保存 profile `{"endpoint","scheme","datas_key"}` 到 `profile_path`（CLI/UI 传入，通常 `CFG/data/rooms_profile.json`），再 `fetch_all_pages`（:439-475：按 `totalSize/total/totalCount` 翻页，最多 `MAX_PAGES=60` 页；`require_complete=True` 时任何缺页/非 JSON/不足 total 都抛 `JwxtError("空闲记录未获取完整，请重试")`）；`require_complete` 下登录页 → `SessionExpiredError`，有无法识别的行 → JwxtError。全部失败 → `JwxtError("空教室查询未成功；尝试：<端点/方案:HTTPxxx|非JSON|code=… msg>…")`（最多列 12 条）。
- **行解析** `row_to_room`（:505-520）：name=`JASMC`|`JSMC`|`MC`|`JASDM`（必需）；building=`JXLDM_DISPLAY`|`JXLMC`|`JZWMC`|`JXLDM`；campus=`XXXQDM_DISPLAY`|`XXXQMC`|`XQMC`；seats=`SKZWS`|`ZWS`|`RNRS`；kind=`JASLXDM_DISPLAY`|`JSLXDM_DISPLAY`|`JASLXMC`|`JSLXMC`|`JASLXDM`；exam_seats=`KSZWS`|`KSRS`；free_date=`KXRQ`|`RQ`|`CXRQ`；free_periods=`KXJC_DISPLAY`|`KXJC`|`JC`|`JCS`；free_time=`KXSJ`|`SJ`|`KXSJD`。之后 `post_filter`（:492-502）本地再按座位范围过滤。
- **按周次** `query_rooms_any`（:626-650）：先试服务端周次参数，有结果即返回（`week_via="server"`）；失败或 0 间 → 用校历 `first_monday` 把每个周次换算成日期（`week_dates` :599-602）逐日查询，按 `(building,name)` 取**交集**（`week_via="per-date"`）；无 first_monday → `JwxtError("按周次查询需要校历首周一（先运行 jlu-toolkit sync）")`。`label_free_date`（:608-623）把"空闲日期"列统一改写为 `YYYY-MM-DD 周X（第N周）` 或 `第N周 周X`。
- **元数据**：`fetch_meta`（:241-274）对 `META_MODULES=("kxjscx","kxjas","kxjs","jscx")` + 发现的模块依次 POST `<BASE><m>.do`、GET `?*json=1`、POST `*json=1`、GET；合并 `actions/fields/dicts/search`（`parse_search_fields` :172-198 取 `search=true`/`search.*` 键/`searchable` 且未 omitted/hidden 的控件 `{name,caption,xtype,dict,builder}`；兜底 `query_model_controls` :201-224 取 url 含 `cxkxjs` 的模型控件）。`full_meta`（:677-689）再把页面中含 code/dic 的 .do 按名称归入 `XXXQDM`（xq/campus/xiaoqu）或 `JXLDM`（jxl/jzw/lou/building）字典。缓存 `CFG/data/rooms_meta.json`（有 fields 才写，`cached_meta` :657-674）。
- **代码表** `fetch_code_list(client, url, parent)`（:692-711）：POST 字典 URL（`_abs` 规整），行取 `id|DM|code` → code、`name|MC|text` → name。校区 `list_campuses`（:722-730）：字典 `XXXQDM/XQDM/XXXQ`，兜底 `campus_codes_from_jc`（:714-719，节次表 jc.do 的 `XXXQ` 去重）。教学楼 `list_buildings(campus)`（:755-768）：字典 `JXLDM/JZWDM`；有校区时依次带 `XXXQDM/XQDM/pId/XXXQ` 父参数，结果更少才采用，否则按校区名前缀本地过滤（`filter_buildings` :781-787：去掉"校区/校园"后缀，名称以其开头或以前两字+"-"开头）。教室类型 `list_room_types` = 字典 `JASLXDM/JSLXDM/JASLX`。`extra_search_fields`（:748-752）返回未内置支持的检索字段。
- 其它纯函数：`parse_periods_arg("3-4")`（1≤a≤b≤14）、`study_time_for_periods`、`periods_for_study_time`（时间区间 [start,end) 与节次重叠）、`expand_weeks`（1-30）、`week_and_weekday(date, first_monday)`（周次 = 天数差//7+1；无首周一时周次 0）、`is_special_room`（`SPECIAL_ROOM_WORDS` :347-348：实验/机房/计算机/语音/画室/琴房/舞蹈/研讨/录播/报告厅/会议/工作室/制图/体育/专用）。
- 探测 `probe(...)`（:792-860）：最多 3 个校区 × 全部尝试，只记参数名/状态/字段名。

### 2.10 培养方案课程明细（plan.py）

- **已知接口优先** `fetch_known(client, grades, courses_now)`（plan.py:364-385）：`_context`（:80-108，内存中收集 `XH/PYFADM/BYNJDM/SCLBDM`：`meta._plan_row` → `call_known("student_info")`(`/jwapp/sys/xywccx/modules/xywccx/cxxsjbxx.do`, datas.cxxsjbxx) 与 `call_known("student_plan")`(`…/cxscfa.do`, datas.cxscfa) → 学业完成 `cxxsscfa.do`）→ `call_known("plan_courses", ctx)`：POST `/jwapp/sys/xywccx/modules/xywccx/cxscfakzkc.do`，参数 `XH, PYFADM, BYNJDM(缺省 "-"), SCLBDM(缺省 "04"), pageSize=200, pageNumber=n`，取 `datas.cxscfakzkc.rows`（totalSize>2000 → TooLarge → 视为无）；再 `call_known("plan_tree", ctx)`：POST `/jwapp/sys/xsfacx/modules/pyfacxepg/kzcx.do`，`querySetting=[{"name":"PYFADM","value":…,"linkOpt":"AND","builder":"equal"}]` + 分页，Referer `…/xsfacx/*default/index.do?EMAP_LANG=zh`，取 `datas.kzcx.rows` 为课组树。有课组树即返回。
- **发现回退** `fetch_plan(client, grades, courses_now, use_cache=True, use_known=True)`（:388-457）：读 `CFG/data/plan_profile2.json` 缓存的最佳动作；缓存缺 plan/trees 或命中的是**无过滤**的 `kzkccx` 时重新 `explore`：遍历 `APPS`（:14-15：`xsfacx/ckgrpyfa`、`xsfacx/xsfacx`、`xywccx/xywccx`、`pyfacx/pyfacx`、`facx/facx`、`kcxx/kcxx`、`jwpubapp/pyfa`）→ 每个应用 `emap.discover` + `module_meta` + `KNOWN` 兜底动作（:17-24：`xsfacx` 下 `modules/ckgrpyfa/{cxkzxx,cxpyfakz,kzkccx}.do`、`modules/pyfacxepg/{cxpyfakz,kzkccx,cxfakc,grpyfakccx,pyfakccx}.do`；`xywccx` 下 `modules/xywccx/{cxscfakzkc,cxxsscfakc,cxkzkc}.do`；`jwpubapp` 下 `modules/pyfa/kzkccx.do`），动作名须匹配 `_HINT=(kc|kz|fa|wc|xx|cx)` 且不匹配写操作 `_SKIP=(save|add|del|update|xg|bc|sc[a-z]*sq|tj[a-z]*sq|submit|export|dc)`；每个动作最多试前 40 个、参数变体 `_variants`（:64-77）：`page+qsPYFADM`（querySetting PYFADM）、`page`（**含 kzkccx 的全校表跳过此无过滤变体**）、`page+PYFADM`、`page+XH`、`page+XH+PYFADM`(+BYNJDM/SCLBDM)，均 `pageSize=10,pageNumber=1`，Referer `<app>/*default/index.do?EMAP_LANG=zh`。total>2000 的结果拒绝。字段含 `KZH` 且含 `KZM/KZMC` 且不含课程号 → 课组树候选；含课程号+课程名 → 课程表候选，评分 `(app==xywccx, 带 XH/PYFADM/querySetting, total, 字段数)` 取最大。缓存时把 `XH/PYFADM/BYNJDM/SCLBDM/querySetting` 的值清空，只留参数名，调用前用 `_context` 回填。全量拉取 `fetch_all`（:207-210）= `emap.fetch_paged`(page_size 200, max 30 页)。多个树候选取覆盖课程 KZH 最多者。找不到 → `JwxtError("未找到培养方案课程接口（运行 jlu-toolkit plan --probe 查看）")`。
- **列映射** `COLS`（:32-49）：每列先按候选键（优先 `<键>_DISPLAY`），再按元数据 caption 关键词匹配：code `KCH,KCDM`/课程号/课程代码；name `KCM,KCMC`/课程名；credit `XF,KCXF`/学分；hours `XS,ZXS,KCZXS`/学时；nature `KCXZDM,KCXZ`/课程性质；category `KCLBDM,KCLB`/课程类别；term `XNXQDM,XNXQ,JYXDXQ,XDXQ,JYXDXNXQ,KKXQ`/学年学期/建议修读/修读学期/开课学期；exam_type `KSLXDM,KSLX`/考试类型；dept `KKDWDM,KKYXDM,KKDW`/开课单位/开课院系/开课学院；group `KZM,KZMC`/课组/所属课组；group_code `KZH,KZDM`；score `ZCJ,CJ,XSZCJMC,ZZCJ,ZSCJ`/成绩；selected `SFXK`/是否选课；sub_rd `RDKCH`；sub_td `TDKCH`；status_raw `XDZTDM,XDZT,WCZT,TGZT,SFTG,SFWC,SFXD`/修读状态/完成/是否通过/是否已修。
- 课组树行 `tree_nodes`（:467-479）：code=`KZH`，name=`KZM`|`KZMC`，parent=`FKZH`|`SJKZH`|`FKZDM`，required=`YQXF`→`ZSYQXF`→`XF`，earned=`WCXF`→`YHXF`，nature=`KCXZDM_DISPLAY`|`KCXZDM`。

### 2.11 考试、调停课、学业重算（写操作！）、探测

- **考试**：见 §2.2（`fetch_exams`）。行解析 `exams.row_to_exam(row, to_str)`（exams.py:42-59）：name=`KCM`（必需）；时间从 `KSSJMS` 用正则 `_KSSJ`（exams.py:27-29：`(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?\s*(\d{1,2}):(\d{2})\s*[-~至到]\s*(\d{1,2}):(\d{2})`，如 `2023-04-27 10:10-12:10(星期四)`）解析为 `YYYY-MM-DDTHH:MM`；失败时用 `KSRQ` 前 10 位 + `T00:00`（end 为空）；location=`JASMC`（空→"待定"）；seat=`ZWH`；kind=`KSMC`；term=`XNXQDM`。
- **个人调停课** `adjust.fetch_adjustments(client, xnxqdm)`（adjust.py:210-217）：enter wdkb；`_post_form`（**mark_expired=False**：跳登录只抛异常不把会话记过期）POST `/jwapp/sys/wdkb/modules/xskcb/xsdkkc.do`，参数 `XNXQDM`、`*order=-SQSJ`；`datas.xsdkkc.rows`。字段（adjust.py:3-11，2026-10-19 真实账号验证）：`KCM`、`JXBID`、`KCH`、调整前 `SKXQ/KSJC/JSJC/ZCMC`（周次文本）+ `SKZC`（位图）、调整后 `XSKXQ/XKSJC/XJSJC/XZCMC` + `XSKZC`（位图，常 19 位）、`XJASDM`/`XJASDM_DISPLAY`/`XJASMC`（新教室，带校区前缀）、`SQSJ` 申请时间、`XSKJS` 新教师"姓名/工号"、`TKLXDM`/`TKLXDM_DISPLAY` 调课类型、`SFECTK`。
- 全校整体调课 `EP_OVERALL=/jwapp/sys/wdkb/modules/jshkcb/cxztdkjl.do`（adjust.py:30）：**未被调用**（注释：explore 实测 0 行、字段未知）。
- **学业完成重新计算（会改变学校端状态的写操作）** `academic.Recalculator`（academic.py:137-219）：仅在 UI 用户确认（`start(confirmed=True)`）后在后台线程运行，单实例（状态 submitting/running/syncing 时不重复提交）：
  1. `summary()`：enter xywccx，POST `cxxsscfa.do`（`SCLBDM=04,*order=-CZSJ`）取 `XH/PYFADM/CZSJ`；缺 XH/PYFADM 时 POST `/jwapp/sys/xywccx/modules/xywccx/grpyfacx.do`（`datas.grpyfacx.rows`），优先 `XDLXDM=="01"`（主修）的唯一方案，否则 `JwxtError("无法唯一确定培养方案…")`。
  2. POST `/jwapp/sys/xywccx/modules/xywccx/bysc.do`，参数 `XH, PYFADM, BYNJDM="-", SCLBDM="04"`（注释：对应学校 `xywccx.js actionCount`、`xywccxBS.js queryZxjd`）；响应 `code` 必须为 `"0"`，否则"教务未确认接受重新计算请求"。
  3. 每 2 s 轮询 POST `/jwapp/sys/xywccx/modules/xywccx/byscjd.do`，参数 `ZXJDKEY="BYSC_"+XH`，`datas.byscjd.rows[0]` 的 `ZS`（总数）/`YWCS`（已完成数）→ 进度百分比；完成后要求新的 `CZSJ` 与提交前不同且 PYFADM 一致（防把上次的 100% 当本次结果）；再校验当前登录账号的 `owner`（sha256(json([XH,PYFADM]))）未变；然后 `Sync(force=True)` 重新拉学业完成 + 培养方案。超时 120 s → state `unconfirmed`。异常：已提交 → unconfirmed，未提交 → failed（不暴露原始响应/学号）。
  - `explore.FORBIDDEN`（explore.py:28-31）把 `bysc.do` 列为禁止探测的写接口。
- **只读探测** `explore.run_explore`（explore.py:179-259，CLI `explore`）：`PROBES` 表（explore.py:51-124）共 38 项，除上文已列接口外还包括（全部 POST，Referer=应用入口）：`/jwapp/sys/studentWdksapApp/modules/wdksap/dqxnxq.do`、`/jwapp/sys/wdkb/modules/jshkcb/dqzc.do`（XN,XQ,RQ=今天）、`jc.do`（XNXQDM）、`/jwapp/sys/jwpubapp/modules/bb/cxjwggbbdqxnxq.do`、`/jwapp/sys/cjcx/modules/cjcx/cxzxfaxfjd.do`（无参 / XH1..6 / XH）、`/jwapp/sys/kcbcx/modules/jskcb/jscx.do`、`/jwapp/sys/kcbcxby/modules/jskcb/jscx.do`、`/jwapp/sys/xyyj/modules/xsxyyjjg/cxxsyjpcjg.do`（学业预警）、`/jwapp/sys/jwpubapp/modules/pyfa/kzkccx.do`（PYFADM）、多个空教室候选（`/jwapp/sys/kxjscx/modules/kxjscx/{cxkxjs,kxjscx,jscx}.do`、`/jwapp/sys/kxjas/modules/kxjas/{kxjascx,cxkxjas}.do`）、代码表 `/jwapp/code/83a986fc-e677-400e-99a4-c7bb39c2ca35.do`（校区）与 `/jwapp/code/82101c45-a7d3-414d-988b-24744db9f5ea.do`（教学楼）、`xscjcx.do`（pageSize=1）、`/jwapp/sys/cjcx/modules/cjcx/{cxxsjdtj,cxpjxfjd,xspjxfjd}.do`（XH）、`/jwapp/sys/xsjbxxgl/modules/xsjbxx/cxxsjbxxlb.do`、`xsdkkc.do`、`cxztdkjl.do`、`/jwapp/sys/wdkb/modules/xskcb/xswpkc.do`（未排课程）；只 GET 入口的应用 `kxjas`、`kxjscx`、`xsxkapp`、`xkjgcx`。每个探测路径先过 `_assert_read_only`（FORBIDDEN：`xk/`、`xsxkapp/sys/xsxkapp/elective`、`tk.do`、`bysc.do`、`xgksrwxs`、`commit`、`calculate`、`save`、`delete`、`submit`、`add`、`update`）。上下文 `XH/PYFADM/BYNJDM/SCLBDM` 从响应首行捕获，只在内存。另 `discover_app`（:286-352）对 `DISCOVER_APPS=("kxjscx","kxjas","cjcx","wdkb")` 抓页面、`/jwapp/sys/emappagelog/config/<app>.do`、`/jwapp/sys/<app>/config/app.json`、`config.json/public/js/routes.js/routes.js/index.js/pages/index.js` 提取 .do。报告 `summarize_json`（:134-171）只含键名/行数/字段名，写到 `~/storage/downloads/jlu_explore_report.json`（Termux）或 `./jlu_explore_report.json`。

### 2.12 学校 OA 通知（oa.py，oa.jlu.edu.cn 万户 ezOFFICE，只 GET）

- 常量（oa.py:27-36）：`HOST=https://oa.jlu.edu.cn`、`BASE=HOST+"/defaultroot"`、`LOGIN=BASE+"/login.jsp?access=oa"`、`LIST=BASE+"/PortalInformation!jldxList.action"`、`DETAIL=BASE+"/PortalInformation!getInformation.action"`、`DEFAULT_CHANNEL="179577"`（校内通知）、`REFRESH_LIMIT=100`、`REFRESH_MAX_PAGES=5`。
- 传输：使用传入的 `JwxtClient`（因此 WebVPN 路由下 OA 也经 VPN 改写，jwxt.py:623-625/webvpn.py:72）。`oa.get(client, url)`（oa.py:57-61）：先 `_assert_read_only`（路径末段匹配 `(save|submit|update|delete|del|approve|audit|deal|send|add|modify)` 且非 getInformation/List → ValueError）；`client._request(url, headers={"Referer": BASE+"/"})`；`_decode`（:46-54）从原始字节前 2048 字节找 `charset=`，gbk/gb2312/gb18030 → 用 gb18030 解码，否则用 urllib 已解码文本。
- **需要登录判定** `needs_login(final, html)`（:64-71）：`looks_like_login_redirect`；final 路径含 `login.jsp` 或主机/路径含 `authserver`；或前 20000 字含 `type="password"` 且不含 `font14`。
- **列表**：GET `LIST?channelId=<ch>&startPage=<n>`（`list_url` :280-285，urlencode）。解析 `_ListParser`（:76-124，标准库 HTMLParser）：每个 `<a class="font14" href="…getInformation…">` 为一条（id 取 `[?&]id=(\d+)`，channel 取 href 中的 `channelId=(\d+)`），其后第一个 `<a>` 文本为发布单位 dept、第一个 `<span>` 为时间；链接中含 `jldxList` 且有 channelId 的 `<a>` 文本（去空白、≤20 字）记为栏目名；`startPage=(\d+)` 收集页码。`parse_list(html, now)`（:127-145）：标题去空白，**置顶只认标题开头的 `[置顶]`/`置顶`**（OA 用 `<font>` 标红"新"，不能当置顶）并从标题去掉；时间 `parse_time`；url = urljoin(BASE+"/", href)；总页数 = 正文 `共\s*(\d+)\s*页` 或最大页码。
- **时间规整** `parse_time(s, now)`（:159-185，北京时间 UTC+8）：含 4 位年 → `YYYY-MM-DD[ HH:MM]`；`今天/昨天/前天 [HH:MM]` → 按 now 换算；`MM-DD`/`MM/DD`/`M月D日 [HH:MM]` → 补 now 的年份，若晚于今天则取上一年；否则原样（`is_dated` 为 False，排序靠后）。旧缓存修正 `normalize_cached(items, fetched_at)`（:199-218）：相对时间一律清空；无年份的按 fetched_at 补年；无参照则清空。
- **抓取** `fetch_notices(client, channel, keyword="", limit=30, max_pages=5, channel_filter=False)`（:425-454）：逐页 GET（有关键词时走服务端搜索），第 1 页 code≠200 或需要登录 → `LoginError("OA 需要登录（会话无法复用）；运行 jlu-toolkit oa --probe 查看")`，后续页失败则停止；按 id 去重，无新条目即停；凑够 limit 即停。返回 `{search: "server"|"local"|"none", page1: 无关键词且有条目, pages_scanned, channel_filtered, channel, channel_name, fetched_at(本地 ISO 秒), count, items[:limit], channels}`。
- **搜索**：`DEFAULT_SEARCH=("get_searchId_utf8","GET","searchId","utf-8",False)`（:354，注释 2026-10 PC 实测：GET/POST `searchId` UTF-8 且**不带** channelId 时服务端按关键字跨全部栏目检索；带 channelId 时忽略关键字；GBK 中文返回 0）。即 GET `LIST?searchId=<kw>[&startPage=n]`。POST 变体：body urlencode、头 `Referer: LOGIN`、`Content-Type: application/x-www-form-urlencoded`（`search_request` :302-315）。另有 8 种变体 `SEARCH_VARIANTS`（:289-298，含 `searchnr`）供 `--probe` 用 `search_variants`（:321-349，以罕见词 `zzqx9` 应返回 0 行判断是否真过滤）。`_search_pref=()` 可强制本地过滤（`_select` :417-422：标题或单位包含关键词）。
- **详情**：GET `item.url` 或 `DETAIL?id=<id>&channelId=<ch>`（`fetch_detail` :540-554）；失败或需登录 → `LoginError("OA 需要登录后才能查看通知正文")`。`parse_detail`（:255-275）：标题 = `.content_t` 文本，时间单位 = `.content_time` 文本（正则 `class="[^"]*\b{name}\b[^"]*"[^>]*>(.*?)</(?:div|h\d|p|span)>`），正文 = `article.extract(html, BASE+"/", [by_class("content_font")])`；失败则宽松截取 `content_font` 到 `<div class="…fujian|attach|bottom"`/`<a …attachdownload`/`</body>`；仍失败用通用 `BODY_MATCHERS`；附件 = 正文附件 + 全页 `article.attachments` + `page_attachments`（去重）。
- **附件下载 URL 生成** `attach_url(save_name, title, info_id)`（:228-233）：页面附件是 `<span id="<saveName>" title="<文件名>" onclick="downloadthis(this)">`（`_ATT_SPAN` :236），`informationId` 取自 `var informationId = '<数字>'`；`res = "<saveName>@<title>@<infoId>"`(UTF-8) → `enc = B64(B64(B64(res) + "whir"))`，其中 `B64` = `_whir_b64`（标准 Base64 后每 76 字符插入 `\n`，模仿 Java BASE64Encoder，:221-225；内层两次的换行**保留参与下一轮编码**），最终去掉换行 → `BASE + "/rd/download/attachdownload.jsp?res=" + quote(enc, safe="")`。注释称已与服务端 `BASEEncoderAjax.jsp` 输出核对。
- **栏目发现** `discover_channels`（:368-396）：GET `LOGIN`，再取其中 `jldx_left.js`/`main.js`/含 jldx 的脚本，用 `_CH_LINK`/`_CH_JS`（:364-365）抽 `channelId→中文名`。`reach(client)`（:399-414）：列表需登录时 GET `CAS_LOGIN?service=quote(LIST+"?channelId=179577")` 尝试 CAS 换票后重试。`probe`（:619-664）只输出计数。
- `resolve_category(cat, known)`（:457-465）：空→默认栏目；纯数字原样；否则按名称包含匹配，失败 ValueError。

### 2.13 学院官网通知（college.py，直连、免登录、只取列表第 1 页）

- 不使用 JwxtClient；自建 opener：`urllib.request.build_opener(network.SchoolHTTPSHandler(ssl.create_default_context(), _NATIVE_HOSTS, None, hosts))`（college.py:387-393），请求头 `User-Agent: "Mozilla/5.0 (SuperJLU read-only)"`、`Accept: text/html,image/*,*/*`、`Accept-Language: zh-CN,zh;q=0.9`；列表超时 `TIMEOUT=10`s、正文 `DETAIL_TIMEOUT=15`s，最多读 2 000 000 字节（`get_bytes` :396-418）。**Android 上** Python HTTPS 失败则改走系统 HTTPS 再试一次并记住该主机；桌面失败直接抛。解码依次 utf-8、gb18030、utf-8 replace（`_get` :421-428）。**WebVPN 路由不影响学院站**。
- 目录 `jlu_toolkit/data/college_catalog.json`（version 1，45 所学院、123 个栏目，分 7 类：cs 计算机/软件/信息、science 理学与生命、eng 机械/汽车/工程、humanities 人文社科艺术、lawbiz 经济法律管理、med 医学与健康、agri 农学与食品）：学院字段 `id,name,host,home,scrape,cols{栏目id:[名称, 相对路径]},parser?,external?`；顶层 `oa_defaults=[{"id":"179577","name":"校内通知","kind":"oa"}]`。所有学院 `scrape=true`；3 所附属医院 `external=true` 且非 jlu.edu.cn 主机：`jdyy` 白求恩第一临床医学院 `www.jdyy.cn`（parser `eyou`，栏目 `kx` 医院快讯 `index.php?m=home&c=Lists&a=index&tid=2828`、`zb` 招标公告 `…tid=2832`）、`jdey` 白求恩第二临床医学院 `www.jdey.com.cn`（parser `content`，`xwdt` `xwzx3/xwdt2/`、`gsgg` `tzgg23/tzgg4/`）、`zrlyyy` 白求恩第三临床医学院 `www.zrlyyy.com`（parser `divli`，`tzgg` `wujiaquery_g7yU_62.html`、`xxgg` `wujiaquery_g7yU_59.html`）。其余 42 所为博达站群 `<id>.jlu.edu.cn`（完整栏目表见该 JSON；内置兜底 `_FALLBACK_SOURCES` 只含 csw、ccst，college.py:33-46）。
- 频道 id：可抓取栏目 `<学院id>-<栏目id>`（如 `csw-xytz`）；仅链接入口 `<学院id>-site`（当前目录中无此类学院，但逻辑保留）；OA 栏目为纯数字。列表 URL = `https://<host>/<path>`（`list_url` :173-175）。
- **列表解析**（`parse_list(html, ch)` :370-381，按 parser）：
  - `boda`（默认，:298-316）：每个 `<li>…</li>`（`_LI`）中找 `<a … href="…info/<栏目>/<id>.htm" …>`（`_A` :221）；URL 经 `safe_url`（只保留同主机 http(s)、无 userinfo）；标题优先 `<a title="">`，否则 `_inner_title`（`.tit/.title` 节点 → `<h3>` → 去掉行首 `<strong>序号</strong>`）；跳过"查看详情/更多/查看更多/more"等（`_SKIP_TITLE`）；日期优先 `<a>` 外的 `YYYY-MM-DD`/`YYYY年M月D日`，其次卡片拆分日期（`_WIDGET_STRONG/_B/_P`：`<strong>日</strong>年-月` 等，年 1990-2100），再全文；id = `<ch>:<栏目>-<id>`。
  - `divli`（:319-330）：`<div class="li"><a href><div class="p">标题</div><div class="y">日期</div>`。
  - `content`（:333-350）：`<a href="…content_<id>.html">` 且路径以栏目路径开头，标题≥4 字。
  - `eyou`（:353-367）：`<a href="…c=View…aid=<id>…">标题</a><span>日期</span>`，最多 30 条。
  - 条目 `{"id": "<ch>:<nid>", "title", "time": "YYYY-MM-DD"|"" , "dept": "学院名·栏目名", "top": false, "url", "channel": ch}`。
- `fetch(ch, getter=None)`（:431-448）：仅链接频道 → `{ok:true,status:"link_only",items:[],hint,source_url}`；网络异常 → `{ok:false,status:"network_error",hint:"暂时无法连接 <host>…（<异常类名>）"}`（不清空缓存）；解析为空 → `status:"empty"`，hint "页面结构可能变了，没解析到条目"。
- **正文** `fetch_detail(item, getter)`（:491-514）：只允许同主机 URL；容器匹配器 = 站点专属（`www.jdyy.cn`: `#articlecontent`；`www.jdey.com.cn`: `.contxt`；`www.zrlyyy.com`: class 恰为 `text` 的 div，且先从 `article_details1` 处截断页面）+ 通用 `article.BODY_MATCHERS`；非超时异常重试一次。

### 2.14 正文清洗（article.py，OA 与学院共用，纯本地）

- 容器抓取 `grab(html, match)`（article.py:150-200）：标准库 HTMLParser，取第一个匹配元素的内部 HTML（按同名标签深度配对，保留实体）。通用匹配器 `BODY_MATCHERS`（:212-216，按顺序）：`.v_news_content`、`#vsb_content`、`.content_font`、`.wp_articlecontent`、`.TRS_Editor`、`.article-content`、`.article_content`、`.news_content`、`.newscontent`、`.art-body`、`.content-con`、`.detail-content`、`.contentText`、`.con`、`.article`；片段须有文字或含 `<img`。
- 清洗 `clean_html(fragment, base)`（:119-139）：保留标签 `_KEEP`（p, br, strong, b→strong, em, i→em, u, ul, ol, li, table, thead, tbody, tr, td, th, a, img, h1/h2→h3, h3→h4, h4-h6→h4, blockquote, sub, sup）；整段丢弃 `_DROP`（script, style, noscript, iframe, object, embed, form, input, button, select, textarea, svg, video, audio, head, title, meta, link）；块级 `div, section, article, center, dl, dt, dd, hr` 变 `<br>`；所有属性丢弃，仅保留：`<a href>`（绝对化，仅 http(s)、无 userinfo，加 `target="_blank" rel="noopener noreferrer"`）、`<img src alt loading="lazy">`（仅吉大域名或与原文同站，`_trusted` :32-36）、`td/th` 的 `colspan/rowspan`（2..50）；文本 HTML 转义；之后压缩空白、删除空元素（3 轮）、合并 3 个以上连续 `<br>`、去段首段尾 `<br>`。
- `html_to_text`（:142-147）：`<br>/</p>/</li>/</tr>/</hN>` → 换行，`</td>/</th>` → 空格，去标签、反转义、压缩空行。
- 附件 `attachments(html, base)`（:222-235）：`<a href>` 中 href 含 `download|attach|DownloadAttachUrl` 或扩展名 `pdf|docx?|xlsx?|pptx?|zip|rar|7z|txt|wps|et|jpg|png`，绝对化且可信，名称去掉"附件【…】"包裹；`extract`（:238-253）另在 `div_vote_id` 之后 20000 字符内补找博达附件。返回 `{"html","text","attachments":[{"name","url"}]}`。

## 3. 完整登录流程

### 3.1 总览（状态机）

```
              ┌──────────── web_login.LoginFlow（App/Web UI，无状态 HTTP 步骤）/ cli.py（交互式）
              │
 start(u,p,remember) ──► JwxtClient.login_password(u,p,service)
     │     C1 GET /tpass/login?service=… → lt/execution/form action
     │     C2 POST rsa=strEnc(u+p+lt,"1","2","3"),ul,pl,sl=0,lt,execution,_eventId=submit (+remember)
     │     手动跟随 ≤8 跳 → classify_login_html
     ├─ SUCCESS ─────────────────────────────► _finish(): on_success(c) 或 bootstrap_emap_apps()+save_session()
     │                                           remember → save_credentials(u,p)；返回 {"step":"success",…}
     ├─ NEED_SECOND_FACTOR → pending{lt,execution,event_id,service} → {"step":"need_second_factor"}
     │      send_code(): solve_with_retry(取图 C3 → captcha_solver → C4 recheckcode), ≤6 次, ≤30s
     │           success → 记住识别出的图形码 → {"step":"code_sent"}
     │           img_code_error → 换图重试；全部失败 → {"step":"need_second_factor","retry":true,"error":…}
     │           get_times_more → ValueError("发送太频繁，请稍后再试")（流程保留）
     │           get_session_error → reset + ValueError("二次认证会话已失效，请重新输入账号密码")
     │           其他 → reset + ValueError("发送微信验证码失败（failed）")
     │      verify(wechat_code): C5 POST code=图形码, WxCode=微信码 → SUCCESS → _finish()
     │                                          否则 {"step":"code_sent","error":"微信验证码不正确或已过期"}
     ├─ WRONG_PASSWORD → reset + ValueError(friendly_cas_error(错误文案) 或 "用户名或密码错误（账号用邮箱前缀，不是学号）")
     └─ FAILED → reset + ValueError(… 或 "登录未完成（failed）")
```

`LoginFlow`（web_login.py:30-174）细节：
- 构造参数 `client_factory`（默认 `jwxt.JwxtClient`）、`service`（默认 `jwxt.CAS_SERVICE`）、`on_success`；内部用 `threading.Lock` 串行化；状态 `_client/_cred/_remember/_captcha`。常量 `AUTO_TRIES=6`、`SEND_BUDGET=30.0` 秒（web_login.py:22-23）。
- `start`（:93-122）：username strip；**密码为空时**取已保存凭据（用户名为空或等于最近账号 → 用最近账号的密码；否则 `account_password(username)`）；都缺 → `ValueError("请填写统一身份认证账号（邮箱前缀）和密码")`。service==CAS_SERVICE 时调用不带 service 参数（兼容测试替身）。
- `_fetch_captcha`（:43-47）：`download_captcha(save=False)` 后取走 `last_captcha_bytes` 并清空（内存不留图）。
- `send_code(_ignored="")`（:124-159）：旧前端传的图形码参数被忽略；`skip=(jwxt.JwxtError,)`——取图/识别中的 JwxtError 视为本轮失败继续；日志 logger `superjlu.desktop` 只记开始/结束与用时。
- `verify(_ignored="", wechat_code="")`（:161-169）：空码 → `ValueError("请输入微信验证码")`；无流程 → `ValueError("登录流程已失效，请重新输入账号密码")`（`_need` :71-74）。
- `cancel()` → `{"step":"idle"}`；`saved_username()`、`accounts()`、`delete_account(username)` 透传 jwxt 凭据 API（:77-91）。
- `_finish`（:49-63）：有 `on_success` 时调用它（WebVPN/直连两种 flow 不同，见 §3.7），否则 `bootstrap_emap_apps()`（预进入 wdkb 与 cjcx 应用，失败不致命，jwxt.py:1151-1157）+ `save_session()`；勾选记住我时 `save_credentials`（只在可加密时生效）。

旧接口 `JwxtClient.login(u,p,service)`（jwxt.py:1159-1171）：仅无二次认证时可用；需 2FA → `LoginError("需要二次认证（图形验证码 + 微信验证码）。请使用 CLI 交互流程。")`。

### 3.2 `rsa` 字段加密：des_tpass.strEnc（des_tpass.py）

来源：登录页 `/tpass/comm/js/des.js`（Guapo DES 2006）+ `login10.js` 调用 `strEnc(username + password + lt, "1", "2", "3")`（des_tpass.py:1-8；jwxt.py:779-781 `encrypt_password_bundle`）。纯 Python 移植，算法要点（重写必须逐位一致）：

1. **分块**：明文按 **4 个字符**一组（des_tpass.py:54-109）；每字符取 Unicode 码点的**低 16 位**，大端（MSB 在前）展开成 16 bit，4 字符 = 64 bit 一个块；不足 4 字符的尾块右侧补 0 码元（`strToBt` :172-198）。长度<4 的整串同样补 0（:27-52）。
2. **密钥**：每个 key 字符串同样按 4 字符切块 → 64 bit 密钥块（`getKeyBytes` :160-169）。`"1"`、`"2"`、`"3"` 各只有 1 个密钥块（0x0031000000000000 等），DES 只用每字节高 7 位（标准 PC-1 丢弃奇偶位）。
3. **加密**：对每个明文块依次用 key1 的所有密钥块、key2 的所有密钥块、key3 的所有密钥块做**单 DES 加密**（E-E-E，不是 3DES 的 EDE），ECB、无 IV、无填充方案（des_tpass.py:59-67）。`enc`（:251-268）是标准 16 轮 Feistel：IP（`initPermute` :291-301 的等价写法）、E 扩展（:304-319）、8 个标准 S 盒（:326-390）、P 置换（:393-398）、FP（:401-410）、子密钥 PC-1/循环左移表 `[1,1,2,2,2,2,2,2,1,2,2,2,2,2,2,1]`/PC-2（`generateKeys` :422-450）。
4. **输出**：每块 64 bit → 16 个**大写**十六进制字符，直接拼接（`bt64ToHex` :236-241）。长度 = ceil(len/4)×16。
5. `strDec`（:113-157）为逆运算（按 16 hex 切块、密钥倒序 dec），`byteToString`（:222-233）**丢弃值为 0 的码元**（即去掉补位）。
6. 已知答案向量（tests/test_jwxt.py:11-23，可直接作为重写的 KAT）：`strEnc("a","1","2","3")=="A62B4F77D5F8C6C7"`；`strEnc("abcd","1","2","3")=="A9CF2704230383D1"`；`strEnc("abcde","1","2","3")=="A9CF2704230383D100DE5835FF643FD8"`；`strEnc("2021001234WrongPass!LT-TEST-abc","1","2","3")=="B6FC8B80C5445D4B3F18F3B7CC8F793AADF1687CA51FC40AEE4D770A7CD23E1F06A44DF02FBE364323F565D94D86535E620B0E1BD16331DC39644174795FB4D0"`；`strDec(strEnc("secret","neusoft","cas","pd"),"neusoft","cas","pd")=="secret"`；`encrypt_password_bundle("u","p","LT-1")==strEnc("upLT-1","1","2","3")`（:26-28）。
7. 同文件另有 `des(username,password,random)`、`des_encrypt`/`des_decrypt`（固定 key `"OqxQ1Iea4njSROH/N06Tuw=="`，单 key，des_tpass.py:452-463）——**jlu_toolkit 内无任何调用**（仅 wechat/ 下的 vendored 副本存在同名函数），属遗留代码，重写可不实现。
8. 表单另带 `ul`=len(username)、`pl`=len(password)（Python 码点数；JS 是 UTF-16 码元数，非 BMP 字符时两者不同，见 §11）。

### 3.3 密码提交后的判定

`classify_login_html(html)`（jwxt.py:431-460），按顺序：
1. HTML 含任一错密文案 `用户名密码错误`、`用户名或密码错误`、`账号或密码错误`、`用户名或密码有误`、`账号或密码有误`、`密码错误`、`密码有误` → WRONG_PASSWORD。
2. `extract_cas_error(html)`（jwxt.py:381-394：先 `#errormsghide.script_red` 的 span 文本，再任意 `#errormsghide` span，再 `#errormsg` 文本；忽略默认文案"请输入正确信息"；去标签、`&nbsp;`）含"错误/有误/失败"且页面**不是**二次认证页（无"二次认证"、无 `name="WxCode"`）→ WRONG_PASSWORD。
3. 含 `name="WxCode"`（正则 `name=["']WxCode["']`）、`recheckcode`（不区分大小写）、"二次认证"、"获取微信验证码" → NEED_SECOND_FACTOR。
4. 仍含 `id="loginForm"`/`id='loginForm'` → WRONG_PASSWORD。
5. 否则 SUCCESS。

`login_password` 的结果树（jwxt.py:874-935）：NEED_SECOND_FACTOR → 从二次认证页取新的 `lt`（缺省沿用旧 lt）、`execution`（缺省 `"e1s2"`）、`_eventId`（`_EVENT_RE` `name="_eventId"[^>]*value="([^"]*)"`，缺省 `"submit"`）保存为 `PendingSecondFactor`（jwxt.py:139-144）；WRONG_PASSWORD 原样返回；final 主机为 iedu 且 code∈{200,302} → SUCCESS（再 GET 一次门户）；final 含 `ticket=` 且含 iedu → NetworkError（回跳失败）；主机为 iedu → SUCCESS；主机为 cas → WRONG_PASSWORD；其它业务站 200/302 → SUCCESS；否则 FAILED。`last_error_text` 记录 `extract_cas_error` 结果供 UI 展示。

`friendly_cas_error(msg, webvpn)`（jwxt.py:397-410）：消息含 `认证中心异常/系统繁忙/系统异常/服务异常/稍后再试/稍后重试` 之一时追加说明"这是学校统一身份认证系统暂时出了问题，不是账号或密码错误。请过几分钟再试"，直连时再加"；如果一直这样，也可以在登录框换成「校外 WebVPN」方式试试。"。

### 3.4 图形验证码（CAS `/tpass/code`，4 位数字）

- **下载**：C3（§2.1）。`download_captcha(path=None, save=True)`（jwxt.py:937-1016）：save=False 只留内存；指定 path 时写原图并写 `<stem>_large.jpg` 放大副本（<50 字节报错）；未指定时 `captcha_util.write_captcha_files` 多路径写入；之后 `media_scan`（有 `termux-media-scan` 时调用，captcha_util.py:251-264）。
- **校验** `validate_captcha_bytes(data, content_type)`（captcha_util.py:72-94）：空 → "验证码响应为空"；<200 字节 → "验证码过小"；JPEG（`FF D8`）→ `jpeg_dimensions` 扫描 SOF0-3/5-7/9-11/13-15 段取宽高，宽或高 <10 或 >2000 报错（:21-69）；PNG 魔数 → 读 IHDR 宽高（:82-87）；content-type 含 html 或首字符 `<`/`{` → "服务器返回的不是图片"；其它 → "无法识别的验证码格式"。
- **识别入口**：`captcha.solve(bytes)`（captcha.py:22-28）→ `captcha_util.ocr_digits`（captcha_util.py:270-297）：先内置 `captcha_solver.solve_captcha`；失败再尝试可选依赖 `ddddocr.DdddOcr(show_ad=False).classification`，去掉非数字后恰好 4 位才采用；全部失败返回 None → solve 返回 ""。`captcha.available()` = 有 Pillow 或 ddddocr。
- **内置求解器算法**（captcha_solver.py，需 Pillow）：
  1. `ink_mask(img, thr=50)`（:55-68）：转 RGB，R<50 且 G<50 且 B<50 的像素为墨迹(0)，其余 255（滤掉彩色噪线）。
  2. `_components(mask, min_n=12)`（:71-106）：4-邻域 BFS 连通域（遍历顺序 x 外层、y 内层）；像素数<12 丢弃；包围盒宽>20 或高<8 或高>28 丢弃；按 x0 排序。
  3. 若连通域数≠4 → `_split_fixed4`（:140-157）：取全部墨迹的水平范围 [x0,x1]，均分 4 列（`a=x0+span*i//4`，`b=x0+span*(i+1)//4-1`），每列取墨迹纵向范围；任一列无墨迹 → 失败。
  4. `_crop_norm`（:109-123）：包围盒四周外扩 1 像素（夹到图像边界），`resize((12,16), NEAREST)`，行优先输出 192 个 0/1（墨迹=1）。
  5. `_predict_digit(feat, templates, k=5)`（:130-137）：与全部模板算 Hamming 距离，按 (距离, 数字字符) 升序取前 5，多数票；若最高票唯一则取之，否则平票时取距离最近者（`top[0]`）。
  6. 结果须为 4 位数字（:178-192），否则 None。
- **模板库** `jlu_toolkit/data/digit_templates.json`（单行 JSON，27159 字节）：`{"tw":12,"th":16,"items":[[digit_char, hex], …]}`，共 **476** 个模板（0:44、1:51、2:51、3:40、4:51、5:40、6:44、7:49、8:49、9:57）；每个 hex 48 字符 = 24 字节 = 192 bit，**LSB-first 位序**：第 i 个像素 = `packed[i//8] >> (i%8) & 1`（`_unpack_bits` captcha_solver.py:22-27），像素按行优先（y*12+x）。注释称模板在 build 时由真实样本 + ddddocr 标注生成（captcha_solver.py:8）。懒加载并缓存于 `_TEMPLATES`。
- **自动重试** `captcha.solve_with_retry(fetch, submit, tries=6, skip=(), budget=None)`（captcha.py:31-46）：最多 `max(1,tries)` 轮；第 2 轮起若已超 `budget` 秒则停止；`fetch()`→`solve`→非空且 `submit(code)` 为 True 即返回该码；`skip` 中的异常算本轮失败；submit 抛出的其它异常原样上抛。
- CLI 人工模式辅助：`render_ascii`（captcha_util.py:120-155，6× 放大、阈值 140 二值化、自动反相、按终端宽度缩放成 `#` 块图）、`scale_for_gallery`（:158-175，8× NEAREST，存 JPEG q=95）、候选保存目录 `captcha_candidate_paths`（:206-220：Termux `~/storage/{downloads,shared/Download,shared/Pictures,pictures,dcim,shared/DCIM}` 中存在者 → cwd → 系统临时目录，去重保序）。`_ocr_digits_pillow_simple`（:300-305）是空的保留扩展点。

### 3.5 微信验证码 / 二次认证

1. 先完成图形码识别并调用 C4 `/tpass/recheckcode?code=&t=`；结果读 cookie `recheck_mobile_error_info`（success/img_code_error/get_times_more/get_session_error）。发送前客户端自己写 cookie `recheck_djsendtime=now+120000`（120 s 倒计时，模仿浏览器）。
2. C5 提交 `code`（**同一张图形码**，web_login 把识别成功的那张保存在 `_captcha`）+ `WxCode`。失败（"验证码错误"或仍为二次认证页）返回 FAILED 并刷新 pending 的 lt/execution，用户可再输一次微信码（不需重发）。
3. 回跳失败的特殊处理（jwxt.py:1105-1122）：OTP 已被 CAS 接受（3xx 带 `ticket=ST-…` 到 iedu）但后续连接失败 → 直连路由下先把 CAS cookie 存入站点 `cas`，抛 `NetworkError(can_connect_vpn=True)`，提示"可通过应用内 WebVPN 继续，无需重发验证码。"（UI 据此提供"经 WebVPN 继续"，即 `webvpn.connect()` 用已保存的 CAS cookie 对 WebVPN service 换票）。
4. `network.safe_to_retry` 保证 `recheckcode` 请求永不被底层重试（避免重复发短信）。

### 3.6 会话保存、保活、过期判定、静默续期

- **保存**：`save_session()`（jwxt.py:680-697）写加密 `session`、`session_status=ok`、CAS cookie → 站点 `cas`、webvpn 路由下 vpn cookie → 站点 `vpn`。
- **过期判定** `looks_like_login_redirect(final_url, text)`（jwxt.py:343-350）：final 主机以 `cas.` 开头且路径含 `/tpass/login`；或正文前 8192 字符含 `id="loginform"`（小写比较）、"二次认证"、或同时含 `/tpass/login` 与 `password`。EMAP 接口：403 视为"未进入应用"（不是过期）；登录页/非 JSON 含登录标记视为过期（§2.2）。
- **静默续期**（无密码、无验证码）：
  - `JwxtClient.try_cas_refresh()`（jwxt.py:699-710）：每个客户端实例只试一次（`_cas_tried`），防重入（`_cas_refreshing`）→ `sessions.refresh_via_cas("jwxt", self)`。
  - `sessions.refresh_via_cas(site_id, c)`（sessions.py:287-326）：仅 `auth=="cas"` 且有 `service` 的站点（当前只有 jwxt，service=`https://iedu.jlu.edu.cn/`）；先 `migrate_cas_from_jwxt`；把站点 `cas` 的 cookie 注入 jar；GET `CAS_LOGIN?service=<quoted>`（`Accept: text/html,*/*`，跟随重定向）；落在登录页或 CAS 主机 → `mark_expired("cas","统一认证登录已失效")` 返回 False；主机≠站点 host 或 code≥400 → False；成功 → jwxt 用 `save_session()`（同时更新 cas），其它站点 `save_cookies` + `save_cas_from_jar`。
  - `enter_emap_app` 落到 CAS 时也会补齐 CAS cookie 后显式换票（C6）。
- **保活** `sessions.keepalive()`（sessions.py:329-341）：供 App 前台**约 15 分钟一次**调用（本模块不做后台循环）：load_session → `session_alive()` → 活着则 `save_session()`；返回 `{ok, alive, refreshed_via_cas, session: jwxt.session_status()}`。
- **状态文件**：教务 `session_status.json`；其它站点 `sessions_status.json`（§4）。
- **迁移**：`sessions.migrate_cas_from_jwxt(jar=None)`（sessions.py:266-284）：站点 `cas` 为空时从 jar 或已保存的教务 session 中按 domain==`cas.jlu.edu.cn` 抽出 cookie 保存（幂等，不覆盖）。用于 #20 之前的旧会话。

### 3.7 WebVPN 路由

- **模式**：`network-route.json` 中 `mode` ∈ {direct, webvpn}，**不自动切换**（`auto` 已退役，读到时按是否有 vpn 会话折算，webvpn.py:27-31）。`JwxtClient(route=None)` 默认取 `webvpn.mode()`（jwxt.py:527）。
- **URL 改写算法**（campus.py:82-142）：
  - 格式：`https://vpn.jlu.edu.cn/{scheme}/{hex(IV) + hex(AES-128-CFB(hostname))}{path}?{query}#{fragment}`；非默认端口时 scheme 段写成 `{scheme}-{port}`（如 `https-8443`）；path 为空补 `/`。
  - 加密（`_encrypt_host` :82-86）：key = `VPN_KEY[:16]` = `b"HqOq4/z3mX/~(W77"`（campus.py:48，注释 :47 "2026-10-18 公共 /login?cas_login=true 跳转；用已知 cas 主机校验"），**IV = key**，模式 cryptography `CFB`（全块 128 位反馈 CFB，无填充，密文长度 = 主机名 UTF-8 字节数）；主机名先小写。token = hex(key16)（32 字符）+ hex(ct)。
  - 历史密钥（只用于解码）`VPN_KEY_LEGACY = (b"Didida1127Didida", b"jluvpnisthegood!", b"wrdvpnisthebest!")`（campus.py:49；注释 :43-45 称 Didida1127Didida 已用公开 OA 链接校验）。
  - 已是 `vpn.jlu.edu.cn`/`vpns.jlu.edu.cn`/`webvpn.jlu.edu.cn` 的 URL 原样返回；相对 URL → `ValueError`。
  - 解码 `vpn_url_decode`（:112-142）：path 拆为 `['', scheme段, token, …]`；token 前 16 字节为 IV、其余为密文；依次用当前与历史 key 解密，结果 UTF-8 可解且含 `.` 不含空格即采纳；否则 ValueError。
- **哪些主机走 VPN**：仅 iedu.jlu.edu.cn 与 oa.jlu.edu.cn（webvpn.py:65-74）；CAS、学院站、更新检查等一律直连。重定向每一跳都重新改写（webvpn.py:77-86）。
- **建立 WebVPN 会话**的两条路：
  1. `webvpn.login_flow()`：账号密码 + 二次认证直接以 `service=https://vpn.jlu.edu.cn/login?cas_login=true` 登录 CAS（client route=direct），成功后 `finish_connected`。
  2. `webvpn.connect()`：已有 CAS cookie 时无需密码，对 WebVPN service 换票（典型场景：直连二次认证后回跳失败，§3.5-3）。
  - `finish_connected`：`campus.check_vpn` 必须 logged_in=True → 保存 `vpn`（整罐）与 `cas` cookie → mode=webvpn → 尝试进入教务课表应用并保存教务会话。
- **VPN 失效判定**：webvpn 路由下逻辑请求 iedu/oa 却落到 vpn 登录页或 service=vpn 的 CAS 页 → `NetworkError(kind="webvpn")`，提示"应用内 WebVPN 会话不可用…教务登录和本地数据已保留"（jwxt.py:649-657）；`campus.check_vpn`（campus.py:218-235）：落到 CAS 或登录页（路径 `/login`、"统一身份认证登录"、或前 4000 字含"统一身份认证/师生普通登录/管理员登录"且含 password）→ 标记 vpn 过期。
- **直连登录** `direct_login_flow()`：client 设 `_restore_saved_cas=False`，避免显式密码登录被旧 CAS cookie 静默认证成别的账号；成功后 mode=direct。

### 3.8 网络传输与重试（network.py）

- `SchoolHTTPSHandler(context, native_hosts, report, preferred_hosts)`（network.py:213-262），jwxt 客户端以 `preferred_hosts=("cas.jlu.edu.cn","iedu.jlu.edu.cn","vpn.jlu.edu.cn")` 构造（jwxt.py:572-573）：
  - 学校主机（`jlu.edu.cn` 或 `*.jlu.edu.cn`）若已在 `native_hosts`，或属于 preferred 且 `native_available()`（Windows 或 Android，network.py:89-90）→ **直接用系统原生 HTTPS**（Android：Java `cn.superjlu.app.SchoolHttp.request(url, method, headersJson, body, timeoutMs)`，network.py:102-116；Windows：WinHTTP/Schannel ctypes，禁用自动 cookie/重定向/认证、跟随 urllib 的 https 代理设置、不用 WPAD，响应上限 `MAX_RESPONSE=24MiB`，network.py:122-210）。原生传输只做单跳，cookie 与重定向仍由 urllib 处理（`_response` 保留重复的 Set-Cookie 头，network.py:93-99）。
  - 否则先用 Python ssl；失败且满足：学校主机、`safe_to_retry(req)`（GET/HEAD，路径不含 `recheckcode/logout/logoff/sendcode`，query 无 `ticket`，network.py:46-52）、瞬时错误（SSLError/ConnectionError/TimeoutError/HTTPException，非证书校验错误）、剩余超时 ≥1 s → 休眠 `min(0.15, remaining/10)` 秒后**最多重试一次**：可用原生传输则改用原生（成功后该主机记入 `native_hosts`，后续 POST 也走原生），否则再试一次 Python ssl。
  - 永不关闭证书校验。
- 错误分类 `error_kind`（network.py:31-43）：`certificate`（SSLCertVerificationError）、`tls`（SSLError 或 WinHTTP 12175）、`dns`（gaierror）、`timeout`（TimeoutError/socket.timeout/WinHTTP 12002）、`connection`。
- 错误文案 `error_message`（:55-69）：`{阶段}时，{分类文案}：{host}:{port}。已保留本地数据。`；阶段由 `annotate`（:72-86）推断：POST `/tpass/login` 且表单含 WxCode → "提交二次认证验证码"，否则"提交账号认证"；GET `/tpass/login` → "获取统一认证页面"；iedu → "访问教务或完成认证回跳"；其它 "连接学校服务"。不含 ticket/账号/cookie。
- 直连失败时附加 Android 设备网络提示 `netstatus.with_direct_hint`（netstatus.py:65-71）：Java `cn.superjlu.app.NetworkStatus.current()` 返回 `"transport|validated|captive"`（transport∈wifi/cellular/ethernet/vpn/other/none/unknown），cellular → `CELLULAR_HINT`；wifi 且 captive 或未 validated → `WIFI_UNVALIDATED_HINT`（文案 netstatus.py:10-15）；桌面恒为空。

### 3.9 浏览器免登跳转（sso.py）

- 目标表 `SSO_TARGETS`（sso.py:15-20）：`jwxt`: service=落地=`https://iedu.jlu.edu.cn/jwapp/sys/emaphome/portal/index.do`；`ilearn`: service `https://jwcidentity.jlu.edu.cn/iplat-pass-jlu/thirdLogin/jlu/login`，落地 `https://ilearntec.jlu.edu.cn/coursecenter/main/index`；`vpn`: service `https://vpn.jlu.edu.cn/login?cas_login=true`，落地 `https://vpn.jlu.edu.cn/`。`BROWSER_TARGETS` 另含 `pay`: `https://ip.jlu.edu.cn/pay/`（sso.py:21）。
- `issue_ticket(site_id, route="direct", c=None)`（sso.py:89-141）：只用站点 `cas` 的 cookie（**不用** VPN cookie），新建 `JwxtClient(timeout=12, route="direct")`，GET `CAS_LOGIN?service=<quoted>`（`Accept: text/html,*/*`，**不跟随重定向**，以免消费 ticket）。成功条件：3xx；Location 为 https、无 userinfo、端口 443/默认、无 fragment、主机为 jlu.edu.cn 或其子域（`_jlu_https` :32-39）；scheme/netloc/path 与 service 完全一致；恰好一个 `ticket` 且以 `ST-` 开头；service 原有 query 参数全部保留。成功 → 保存 CAS cookie、webvpn 路由且非 vpn 站点时把 URL 经 `vpn_url` 改写、记录 `issued`、返回带 ticket 的 URL 交给外部浏览器。登录页 → `sessions.mark_expired("cas")` + `BrowserJumpError("expired")`；无 cas cookie → `missing`；网络错 → `network`；其它 → `unconfirmed`。文案表 `MESSAGES` sso.py:22-28。
- `jump_url(site_id)`（:144-149）旧接口：失败时返回落地 URL + `?sso=failed`/`&sso=failed`（`with_flag`）。
- 状态文件 `browser-handoff.json`（§4）。

## 4. 本地存储

### 4.0 配置根目录（所有 OS 同一规则）

`jwxt.config_dir()`（jwxt.py:147-150）：`$XDG_CONFIG_HOME/jlu-toolkit`，未设置时 `~/.config/jlu-toolkit`（`Path.home()`）。**核心代码中没有任何按 OS 分支**（Windows 也是 `%USERPROFILE%\.config\jlu-toolkit`，macOS 也是 `~/.config/jlu-toolkit`）；Android 等平台通过设置 `XDG_CONFIG_HOME`/`HOME` 环境变量改变位置（见 §4.9 的仓库外证据）。下文"CFG"即此目录。

### 4.1 jwxt.py 直接管理的文件

| 文件 | 写入/读取位置 | 格式与 schema | 保护 |
|---|---|---|---|
| `CFG/credentials.*`（逻辑名 `credentials`） | `default_cred_path()` jwxt.py:153-154；`_secret(path)=SecretFile(path.parent, path.stem)` jwxt.py:185-186 | JSON：`{"username": 最近账号, "password": 其密码, "accounts": [{"username","password"}, …]}`，accounts 按最近使用排序、按 username 去重（`_cred_accounts` jwxt.py:189-204 兼容旧单账号格式 `{"username","password"}`；`_save_accounts` jwxt.py:207-209） | **只在 `secure_store.can_encrypt()` 时保存**（jwxt.py:212-225）；不能加密时不保存密码、并删除旧明文文件、返回 None。API：`save_credentials`、`load_credentials`（返回最近账号）、`account_password(username)`、`list_accounts()`、`delete_account(username)`（jwxt.py:212-257） |
| `CFG/session.*`（逻辑名 `session`） | `default_session_path()` jwxt.py:157-158；`save_session` jwxt.py:680-697、`load_session` jwxt.py:712-727、`clear_session_file` jwxt.py:729-731 | JSON：`{"cookies": [{"name","value","domain","path"(默认"/"),"secure":bool,"expires":int|null,"rest":{…}}]}`（`jar_to_list`/`jar_from_list` jwxt.py:463-503；还原时 `domain_specified=bool(domain)`、`domain_initial_dot=domain.startswith(".")`、`discard = expires is None`） | SecretFile（加密或 0600 明文回退，见 §4.3）。保存到默认路径时副作用：写 session_status=ok；`sessions.save_cas_from_jar(jar)`（CAS cookie 另存到站点 `cas`）；route=webvpn 时把 domain=vpn.jlu.edu.cn 的 cookie 存到站点 `vpn`。load 时 `sessions.migrate_cas_from_jwxt(jar)` |
| `CFG/session_status.json` | `session_status_path()` jwxt.py:267-268；`_write_session_status` jwxt.py:271-286 | **明文** JSON：`{"state":"ok"|"expired"|"missing"|"unknown","checked_at":unix秒,"reason":str,"saved_at":unix秒|null}`（saved_at 仅在 state=ok 时更新为 now，否则沿用上次） | 无秘密。`session_status()`（jwxt.py:293-325）只读本地：session 文件不存在 → missing；否则取 state（缺省 unknown）；返回 `{state, logged_in, needs_login, session_expired, message, checked_at, saved_at, storage: secure_store.backend_name()}`，文案表见 jwxt.py:310-315 |
| `CFG/network-route.json` | `webvpn.mode()` webvpn.py:20-34、`set_mode` webvpn.py:37-45 | 明文 JSON `{"version":2,"mode":"direct"|"webvpn"}`，先写 `.tmp` 再 `replace` 原子替换。读取：`direct`/`webvpn` 原样；旧值 `auto` → 有已保存的 vpn 会话则 webvpn 否则 direct；其它/读失败 → direct | 无秘密 |
| 验证码图片 `jlu_cas_captcha.jpg`、`*_large.jpg`、探针 `jlu_cas_captcha_probe.jpg` | `captcha_save_path` jwxt.py:161-175 → `captcha_util.captcha_candidate_paths`；找不到可写目录时 `tempfile.mkdtemp(prefix="superjlu-")` | JPEG 原图 + 放大副本 | CLI 人工输入模式才落盘；应用内识别 `download_captcha(save=False)` 不写文件（jwxt.py:979-982） |

### 4.2 加密存储 secure_store.SecretFile（所有"秘密"文件共用）

- **文件命名**：`SecretFile(directory, name)` → 加密 `<dir>/<name>.enc`，明文回退 `<dir>/<name>.json`（secure_store.py:237-253）。`exists()` = 任一存在。
- **主密钥**：随机 32 字节（`secrets.token_bytes(32)`）。
  - 桌面（Windows 凭据管理器 / macOS 钥匙串 / Linux Secret Service，经 Python `keyring`）：`keyring.set_password(SERVICE, KEY_ENTRY, base64(key))`，**service = `"jlu-toolkit"`，username = `"storage-key"`**（secure_store.py:22-23,194-217）；写入后回读校验，回读为 None 视为失败。`keyring.backends.fail.Keyring` 或 `priority<=0` 的后端视为不可用（:46-65）。
  - Android（Chaquopy；判定 `ANDROID_ROOT`/`ANDROID_DATA` 环境变量或已加载 `chaquopy` 模块，:141-150）：AndroidKeyStore 中别名 **`jlu-toolkit-storage`** 的 AES-256 密钥（`KeyGenParameterSpec` PURPOSE_ENCRYPT|DECRYPT、BLOCK_MODE_GCM、ENCRYPTION_PADDING_NONE、keySize 256，:102-117）包裹主密钥，写到 `CFG/storage-key.wrapped`：格式 `b"JLUK1" + len(iv)(1 字节) + iv + AES/GCM/NoPadding(key)(含 16 字节 tag)`（:119-124），先写 `.tmp` 再 `os.replace`，chmod 600；创建后立即 unwrap 回读校验（:153-178）。解包时 GCMParameterSpec(128, iv)。
  - 环境变量 `JLU_TOOLKIT_NO_KEYRING=1` 强制不用钥匙串/Keystore（:47,142）；`JLU_TOOLKIT_QUIET_STORE` 关闭 stderr 警告（:30,227）。
- **数据加密**：AES-256-GCM（`cryptography` 的 `AESGCM`），nonce 12 字节随机，**AAD = `"jlu-toolkit:" + name`**（UTF-8，如 `jlu-toolkit:session`、`jlu-toolkit:credentials`、`jlu-toolkit:session-cas`、`jlu-toolkit:official_gpa`）。文件格式：`b"JLUT1"`(5 字节魔数) + nonce(12) + ciphertext‖tag(16)（secure_store.py:255-270,281-295）。明文 = `json.dumps(obj, ensure_ascii=False)` 的 UTF-8。写入：`.enc.tmp` → chmod 600 → `os.replace` → 删除旧明文 `.json`。
- **明文回退**（:271-279）：无 cryptography 或取不到密钥时写 `<name>.json`（`indent=2`、ensure_ascii=False），chmod 600，删除 `.enc`；stderr 警告一次（"系统钥匙串不可用，凭据/会话以明文保存在 …（权限 600）"）；若后端存在却取不到密钥，警告内容带 `last_error`。**例外：凭据（密码）在不能加密时根本不保存**（jwxt.save_credentials，§4.1）。
- **读取**（:281-309）：有 `.enc` → 必须能取到已存在的密钥（`create=False`）且魔数匹配，否则 `SecureStoreError("无法解密 …：系统钥匙串中的密钥不可用。请删除该文件后重新登录。")`；GCM 校验失败 → `SecureStoreError("… 解密失败，请删除该文件后重新登录")`。只有 `.json` → 读明文；若 `backend_name()!="file"` 则**透明迁移**为加密（save 会删明文）。
- `backend_name()`（:185-191）：`"android-keystore"` / `"keyring:<后端类名>"` / `"file"`；`can_encrypt()`（:220-222）= 有 AESGCM 且能取得/创建密钥。
- **数据缓存加密**（:317-367）：`PERSONAL_CACHES = {"official_gpa.json","completion.json","plan_courses.json"}`（仅这三个缓存需加密；"其余（设置、OA 通知等）保持明文 JSON"）。`save_json(path,obj)` 以 `SecretFile(path.parent, path.stem)` 保存并 `touch_cache_meta`；`load_json(path, default)` 解密/解析失败返回 default；`json_exists(path)` 判断 .enc/.json；同目录 `cache_meta.json`（明文）：`{ "<文件名>": {"updated_at": "YYYY-MM-DDTHH:MM:SS"(本地时间)} }`。

### 4.3 多站点会话 sessions.py

| 文件 | 说明 |
|---|---|
| `CFG/session-<site>.enc`（或 .json） | `SecretFile(config_dir(), f"session-{site_id}")`（sessions.py:77-81），内容 `{"cookies":[cookie dict…]}`（同 §4.1 格式）。site ∈ `pay, xsxk, ilearn, vpn, lib, cas`；**jwxt 例外**：复用 `CFG/session.*`。`save_cookies("jwxt",…)` 直接 ValueError（:86-90）。实际写入的只有 `session-cas`（CAS 主机全部 cookie）与 `session-vpn`（WebVPN 整罐 cookie） |
| `CFG/sessions_status.json` | 明文 `{site_id: {"state": ok|expired|missing|unknown, "checked_at": unix秒, "reason": str(≤200 字)}}`（sessions.py:125-148）。jwxt 的状态写到 `session_status.json`（:137-143） |

站点注册表 `SITES`（sessions.py:42-54，`Site` 字段：id,name,host,auth(cas/own/none),vpn,captcha,readonly,optional_login,service,follows）：
`jwxt` 教务系统 iedu.jlu.edu.cn cas service=`https://iedu.jlu.edu.cn/`；`pay` 校园缴费 ip.jlu.edu.cn own captcha；`xsxk` 选课系统 icourses.jlu.edu.cn own captcha（注释：AES 加密密码+验证码，token 头鉴权）；`ilearn` 学在吉大 ilearntec.jlu.edu.cn own captcha；`vpn` WebVPN vpn.jlu.edu.cn cas vpn=False；`lib` 图书馆 lib.jlu.edu.cn cas optional_login；`cas` 统一认证 cas.jlu.edu.cn cas。
`status(site_id)`（:156-182）输出 `{id,name,host,auth,vpn,captcha,state,checked_at,needs_login,optional_login,message,has_check,external_browser}`；`follows` 机制存在但当前无站点使用。`check(site_id)`（:210-228）调用 `campus.check_<id>(client)` 钩子：True→ok、False→expired、None/异常→unknown（无会话文件且非 True 时不写状态）。`clear(site_id)`（:112-120）删除文件并写 missing（jwxt 删除 session_status.json）。

### 4.4 其它明文状态文件（核心模块）

| 文件 | 写入者 | schema |
|---|---|---|
| `CFG/browser-handoff.json` | sso.`_record`（sso.py:68-80，原子 .tmp→replace） | `{site_id∈{jwxt,ilearn,vpn}: {"state": issued|missing|expired|network|unconfirmed, "route": direct|webvpn, "checked_at": unix秒}}`；**明确不存 URL/ticket/cookie/异常文本** |

### 4.5 数据目录 `DATA = CFG/data`（`ui.data_dir()` ui.py:54-57，自动创建；CLI/MCP/sync 也用它）

| 文件 | 写入者 | 格式 / schema | 加密 |
|---|---|---|---|
| `schedule.csv` | sync.`_courses` → `jwxt.export_courses_csv`（sync.py:101-108） | §5.1 CSV（utf-8-sig）；**只含教务原课表**（不含调课） | 明文 |
| `schedule_meta.json` | sync（sync.py:107） | `{"term": "2025-2026-1"}` | 明文 |
| `schedule_adjustments.json` | `sync._sync_adjustments`（sync.py:33-46） | `{"term", "fetched_at"(本地 ISO 秒), "items": [Adjustment.to_dict()], "changes": [merge notes]}` | 明文 |
| `schedule_overlay.json` | UI（overlay 原语，见 §5.11） | v2 `{"version":2,"terms":{"<学期>":[op…]}}`；兼容 v1 `{"version":1,"ops":[…]}` | 明文 |
| `settings.json` | UI（`Store.save_settings`） | 已知键：`apply_adjustments: bool`（缺省 true，timetable.py:37-40 / sync.py:24-30）、`first_monday: "YYYY-MM-DD"`（手动开学日期，优先于校历，ui.py:5、ui.py:333-335） | 明文 |
| `grades.csv` | sync（`export_grades_csv`） | §5.2 CSV | **明文**（注意：成绩明文落盘） |
| `exams.csv` | sync（`exams.export_exams_csv`） | 列 `课程,开始,结束,地点,座位号,考试名称,学期`（exams.py:10） | 明文 |
| `calendar.json` | sync `_cal` | `{"term","start_date","first_monday","total_weeks","teaching_weeks"}` | 明文 |
| `periods.json` | sync `_periods` | `{"1":["08:00","08:45"],…}` | 明文 |
| `official_gpa.(enc|json)` | sync `_gpa`（`_wjson` → PERSONAL_CACHES） | `{"plan", "items":[{"key","label","value"}], "source":"official"|"grades_jw_point", "endpoint", "variant", "rows"}`；不可用时 `{"available":false,"note","items":[]}` | **AES-GCM**（AAD `jlu-toolkit:official_gpa`） |
| `completion.(enc|json)` | academic.Sync.completion / curriculum | §5.6 学业完成（scrub 后） | **AES-GCM** |
| `plan_courses.(enc|json)` | academic.Sync.curriculum | §5.7 培养方案（scrub 后） | **AES-GCM** |
| `academic_meta.json` | academic.write_state（academic.py:43-47，唯一临时名 + replace） | `{"owner": sha256(json([XH,PYFADM]))|null, "checked_at", "local_synced_at", "school_calculated_at"(CZSJ), "cached_calculated_at", "overview_calculated_at", "curriculum_ready": bool}` | 明文（owner 是哈希） |
| `cache_meta.json` | secure_store.touch_cache_meta | `{"<文件名>": {"updated_at": ISO}}` | 明文 |
| `gpa_endpoint.txt` | meta.`_save_rxyl_path`（meta.py:731-746） | 上次成功的官方 GPA 路径（纯文本） | 明文 |
| `rooms_meta.json` | rooms.cached_meta（rooms.py:653-674） | `{"modules_ok","actions","fields","dicts":{字段:字典URL},"search":[{name,caption,xtype,dict,builder}],"discovered_do"}` | 明文 |
| `rooms_profile.json`（调用方传入路径） | rooms.query_rooms（rooms.py:587-589） | `{"endpoint","scheme","datas_key"}` | 明文 |
| `plan_profile2.json` | plan.fetch_plan（plan.py:343-344,414-419） | `{"plan":{app,route,path,form(个人值清空),captions},"trees":{path:{…,"variant"}}}` | 明文 |
| `oa_notices.json` 等 | oa.save（见 §4.6） | | 明文 |

`sync._wjson`（sync.py:14-21）：先 `endpoints.scrub`；文件名在 `PERSONAL_CACHES` → 加密保存；否则 `json.dumps(indent=1, ensure_ascii=False)` 明文 + `touch_cache_meta`。`timetable.py` 模块注释（:5-10）列出课表相关明文文件。

### 4.6 通知 / 订阅相关（DATA 目录，全部明文 JSON）

| 文件 | 写入者 | schema |
|---|---|---|
| `oa_notices.json` | `oa.save`（oa.py:476-509，直接 write_text，indent=1）；`oa.merge_detail`（:561-595） | `{"updated": fetched_at, "channels_updated": {ch: fetched_at}, "pins_verified": {ch: true}, "channels": {cid: 名称}, "channels_items": {ch: [notice…]}}`；每栏目按 `sort_key`（有日期优先 → 日期 → 数字 id）倒序保留 **500** 条；本次第 1 页未出现的旧置顶改为 `top:false`；notice 额外可含 `text`、`html`、`dv`(=`DETAIL_VERSION`=2)、`attachments` |
| `oa_seen.json` | `oa_subscribe.sync`（原子 .tmp→os.replace） | `{"seeded": bool, "updated": ISO, "seen": {channel: [id…]（最新在前，≤2000）}}` |
| `oa_subscriptions.json` | `add_rule`/`remove_rule` | `{"rules": [{"id": uuid4().hex[:8], "keywords": [≤20 个，每个≤40 字], "depts": […], "channel": "179577"|"<学院>-<栏目>", "created": ISO}]}`，最多 100 条 |
| `oa_matches.json` | `record_matches` | `{"matches": [{"rule_id", "keywords_hit": [...], "notice": {...}, "matched_at": ISO}]}`（最新在前，≤300） |
| `college_news.json` | `college.save`/`merge_detail`（原子替换） | `{"status": {ch: {"status": ok|empty|network_error|link_only, "hint", "at", "source_url"?}}, "channels_items": {ch: [item…]（按 (time,id) 倒序 ≤300）}, "updated"}`；item 详情字段 `html,text,attachments,dv`(=2) |
| `oa_source_prefs.json` | `college.save_prefs`（原子替换） | `{"onboarded": bool, "home_college": 学院id|"", "enabled": [频道id…], "order": [频道id…]}`（`load_prefs` 过滤未知频道；enabled 为空回退 `["179577"]`；order 与 enabled 同步） |

### 4.7 其余文件（补遗）

| 位置 | 写入者 | 内容 | 加密 |
|---|---|---|---|
| `CFG/desktop.json` | desktop.write_state（desktop.py:72-75，非原子） | `{"port": int, "pid": int}` | 明文 |
| `CFG/desktop.log` | desktop `_setup_logging`（:36-51） | 启动/退出/异常日志，不含令牌 | 明文 |
| `DATA/ui_prefs.json` | ui_prefs.update（原子 .tmp→os.replace） | `{"jlu-xxx": "值"}`（§5.16） | 明文 |
| `DATA/schemes.json` | ui.Store.save_scheme（ui.py:337-364，`_write_json` 非原子） | `{"方案名": [key…]}`（§6.4） | 明文 |
| `DATA/scheme_rules.json` | 同上 | `{"方案名": {"base","overrides"}}` | 明文 |
| `DATA/imported_grades.json` | ui.Store.import_grades（ui.py:307-322） | `{"filename","grades":[Grade.__dict__],"notes":[…]}` | **明文**（含成绩） |
| `DATA/oa_channels.json` | cli `oa --probe`（cli.py:1009-1012） | `{channelId: 名称}` | 明文 |
| `<系统临时目录>/jlu_gpa_probe.json`、`jlu_rooms_probe.json`、`jlu_plan_probe.json` | CLI 各 `--probe`（cli.py:716,859,792） | 只含结构/计数（设计上无个人数值） | 明文 |
| `jlu_explore_report.json` | cli explore（默认 Termux 下载目录或当前目录） | 脱敏探测报告 | 明文 |

`ui.Store._json/_write_json`（ui.py:136-150）：文件名属于 `secure_store.PERSONAL_CACHES` 时走加密存储，否则明文 `indent=1`。

### 4.8 包内只读数据文件（`jlu_toolkit/data/`）

| 文件 | 内容 | 使用者 |
|---|---|---|
| `campus_links.json`（version 1） | 校园服务入口 `links[]`，字段 `id,name,icon,url,purpose,login,campus_only`；6 条：`jwxt` 教务系统 `https://iedu.jlu.edu.cn/jwapp/sys/emaphome/portal/index.do`（campus_only）、`pay` 校园网缴费 `https://ip.jlu.edu.cn/pay/`（campus_only）、`xsxk` 选课 `https://icourses.jlu.edu.cn/xsxk/profile/index.html`、`ilearn` 学在吉大 `https://ilearntec.jlu.edu.cn/`、`vpn` 校园 VPN `https://vpn.jlu.edu.cn/`、`lib` 图书馆 `https://lib.jlu.edu.cn/` | `ui.campus_links_api`（ui.py:1122-1175，`GET /api/links` ui.py:1421-1426，另给 sso 能力站点加 `sso_url=/api/sso/jump?id=…&n=<nonce>`）。**用户覆盖文件 `CFG/campus_links.json`**（`{"links":[…]}` 或直接数组）：同 id 合并字段、`"hidden": true` 隐藏、新 id 追加；输出字段白名单 `LINK_FIELDS=(id,name,icon,url,purpose,login,campus_only,vpn_url)`（ui.py:1100）；`url`/`vpn_url` 必须是 `https://` 且主机为 `jlu.edu.cn` 或 `*.jlu.edu.cn`、无 userinfo（`_link_ok` ui.py:1103-1110，不合格计入 `dropped`）；`jwxt` 强制 campus_only=true，`xsxk`/`ilearn` 强制 false 并去掉 vpn_url；campus_only 且无 vpn_url 时用 `campus.vpn_url` 生成。返回 `{ok, links, source: builtin|override, dropped, warning?}` |
| `grade_colleges.json` | `links[]` `{name,url}` 4 条：软件学院 `https://csw.jlu.edu.cn/index.htm`、计算机科学与技术学院 `https://ccst.jlu.edu.cn/index.htm`、人工智能学院 `https://sai.jlu.edu.cn/`、商学与管理学院 `https://sg.jlu.edu.cn/` | `GET /api/grades/colleges`（ui.py:1453-1455，经 `_link_ok` 过滤）；成绩页的学院官网入口 |
| `college_catalog.json` | 学院目录（§2.13） | college.py |
| `digit_templates.json` | 验证码模板 `{"tw":12,"th":16,"items":[[digit,hex48]…]}` 476 条（§3.4） | captcha_solver.py |
| `README.md` | 一行："Templates from 119 images, 476 crops, 12x16." | 说明模板来源 |
| `favicon.svg`、`favicon.ico` | 官方标志 | 公开路径（免令牌）`_PUBLIC_PATHS` ui.py:72；`importlib.resources` 读取并返回（ui.py:1360-1362） |
| `demo/` | `calendar.json`、`completion.json`、`exams.csv`、`grades.csv`、`official_gpa.json`、`periods.json`、`schedule.csv`（全部虚构示例） | `ui.seed_demo`（ui.py:1635-1648）：复制 3 个 CSV 与 5 个 JSON（`plan_courses.json` 在 demo 中不存在，跳过）到临时目录，并以旧格式 key `"<学期>|<课程>"`（排除名称以 体育/军事/创新 开头的课）保存方案"保研" |
| `__init__.py` | 空文件 | 使 `data` 成为包，便于 `importlib.resources` |

### 4.9 仓库外证据：Android 外壳如何改变存储位置

`android/app/src/main/python/jlu_android.py`（不在本清单范围，仅为说明 §4.0）：`os.environ["XDG_CONFIG_HOME"] = <files_dir>/config`（:32）、`os.environ.setdefault("HOME", files_dir)`（:33）、注入 `SUPERJLU_APP_VERSION`（:29）、本机 UI 端口 `PREFERRED_PORT = 18765`（:17、:40）；注释（:3-5）说明不再设置 `JLU_TOOLKIT_NO_KEYRING`，改用 Android Keystore 别名 `jlu-toolkit-storage`。因此 Android 上 `CFG = <应用私有 files>/config/jlu-toolkit`。

## 5. 数据模型

### 5.1 课程 `core.Course`（core.py:9-15）

| 字段 | 类型 | 说明 / 来源 |
|---|---|---|
| name | str | EMAP `KCM`（为空则丢弃该行） |
| teacher | str | EMAP `SKJS` 经 `clean_teacher`（jwxt.py:357-365：按 `,` 拆分，每段取 `/` 前部分并 strip，再用 `,` 连接） |
| location | str | EMAP `JASMC`，空 → `"待定"` |
| weekday | int | EMAP `SKXQ`（1=周一…7=周日；<1 丢弃） |
| start / end | int | EMAP `KSJC` / `JSJC`（起止节次，1 基） |
| weeks | list[int] | EMAP `SKZC`：0/1 位串，第 i 位（0 基）为 '1' ⇒ 第 i+1 周（`parse_weeks_skzc` jwxt.py:353-354）；为空丢弃该行 |
| jxbid | str | EMAP `JXBID` 教学班 ID（旧 7 列 CSV 为空） |
| kch | str | EMAP `KCH` 课程号 |
| adj | str | 由教务调课在读取时合并产生的说明，不写入 CSV（core.py:14） |
| istk | bool | EMAP `ISTK` ∈ {"1","是"} 或 `ISTK_DISPLAY`=="是"（jwxt.py:1487） |

CSV（`export_courses_csv` jwxt.py:1534-1554；`core.load_courses` core.py:35-41，utf-8-sig）列：`课程,教师,地点,星期,开始节,结束节,周次,教学班,课程号,教务调课标记`；`周次` 由 `_weeks_to_csv`（jwxt.py:1569-1582）压缩为 `1-8,10,12-16` 形式；`教务调课标记` 为"是"或空。读回时 `周次` 经 `core.parse_weeks`（core.py:23-33）：全角逗号转半角；每段若以"单"/"双"结尾则只取奇/偶周，再 `rstrip("单双周")`；`a-b` 区间或单个数字。

### 5.2 成绩 `core.Grade`（core.py:17-21）

| 字段 | 类型 | 说明 / 来源 |
|---|---|---|
| name | str | `KCM` |
| credit | float | `XF`（非数字或 ≤0 丢弃该行，jwxt.py:1495-1500） |
| score | str | `ZCJ` → 回退 `XSZCJMC` → `DJCJMC`（都空则丢弃）；可为百分制数字或等级文字 |
| term | str | `XNXQDM`（如 `2024-2025-1`） |
| jw_point | float|None | 教务单科绩点：依次尝试 `GRADE_POINT_FIELDS=("XFJD","JD","CJJD","KCJD")`（jwxt.py:1520，注释"吉大待 explore 确认"），第一个能转 float 的值 |
| nature | str | 课程性质：依次 `KCXZDM_DISPLAY`、`KCXZMC`、`KCXZ_DISPLAY`、`KCXZ` 第一个非空 |

EMAP 值规整 `_emap_str`（jwxt.py:1436-1460）：None→""；bool→str；int→str；float NaN→""、整数值→无小数（92.0→"92"）、否则 `f"{v:.10g}"`；字符串 strip，且 `"92.0"` 形式去掉 `.0`。
CSV（`export_grades_csv` jwxt.py:1557-1566；`core.load_grades` core.py:43-50）列：`课程,学分,成绩,学期,教务绩点,课程性质`。

### 5.3 课表节次时间（内置默认）

`core.PERIODS`（core.py:5-7），11 节：1 08:00-08:45、2 08:55-09:40、3 10:00-10:45、4 10:55-11:40、5 13:30-14:15、6 14:25-15:10、7 15:30-16:15、8 16:25-17:10、9 18:30-19:15、10 19:25-20:10、11 20:20-21:05。教务 `jc.do` 取到的节次可覆盖（见 meta.py）。

### 5.4 校历 / 节次

- 校历 `meta.parse_calendar`（meta.py:157-170）：`{"term": str, "start_date": "YYYY-MM-DD"(XQKSRQ), "first_monday": "YYYY-MM-DD"(开学日所在周周一), "total_weeks": int(ZZC), "teaching_weeks": int(ZJXZC)}`。周次计算统一为 `(date - first_monday).days // 7 + 1`（rooms.week_and_weekday rooms.py:160-164）。
- 节次 `{"<节次>": ["HH:MM","HH:MM"]}`，源字段 `DM/PX/MC`、`KSSJ`、`JSSJ`、`SFSY`（是否使用）、`XXXQ`（校区）。

### 5.5 官方绩点 `parse_official_gpa(row, captions)`（meta.py:195-234）

输出 `{"plan": PYFAMC, "items": [{"key","label","value"}]}`：先按 `GPA_FIELDS` 顺序（meta.py:76-110，键→中文标签：ZGCJGPA 官方GPA（最高成绩）、CJDPM 成绩排名、XZNJ 年级、YXDM 学院、ZYDM 专业、BJDM 班级、PJJD 平均绩点、JQPJF 加权平均分、PJF 平均分、SYBXKGPA 全部必修课绩点、SYBXXXKGPA 全部必修+选修绩点、XQBXKGPA 本学期必修课绩点、XQBXXXKGPA 本学期必修+选修绩点、XQPJF 本学期平均分、GPA 绩点（学期统计）、JDF 绩点分、HDXF 获得学分、XKXF 选课学分、PPJDCX 平均学分绩点（初修）、PPJDZG 平均学分绩点（最高）、BXKPPJD 必修课平均学分绩点、XWKPJJDCX 学位课绩点（初修）、XWKPJJDZG 学位课绩点（最高）、SSPJF 算术平均分、XWKJQPJF 学位课加权平均分、BXKHDXF 必修课已获学分、XXKHDXF 选修课已获学分、XWKHDXF 学位课已获学分、BXKBJGXF 必修课不及格学分），再追加其它全大写字段（跳过 `*_DISPLAY` 键本身与 `_SKIP_GPA_KEYS`：XH, XM, WID, SFFB, XNXQDM, XNXQ, XN, XQ, PYFADM, PYFAMC, TJLX, pageSize, pageNumber, totalSize, extParams）；值优先取 `<键>_DISPLAY`；标签优先级：元数据 caption > 内置表 > 字段名。附加 `source`（official / grades_jw_point）、`endpoint`、`variant`、`rows`。`gpa_from_jw_points` 的回退项 key 为 `JW_WEIGHTED`（"教务单科绩点学分加权（全部课程）"，3 位小数）与 `JW_COUNT`。

### 5.6 学业完成 `parse_completion(summary, plan, groups)`（meta.py:238-271）

`{"plan": PYFAMC, "required": YQXF→plan.ZSYQXF, "earned": WCXF→plan.YWCXF, "selected": XKXF, "missing": max(0, required-(earned or 0)) 两位小数, "passed": (JSSFTG 或 ZSSFTG)∈{"1","是","true","通过"}, "calculated_at": CZSJ, "groups": [...]}`；课组（源 cxscfakz）：`{"name": KZM→KCXZDM_DISPLAY→"未命名课组", "code": KZH, "parent": FKZH, "nature": KCXZDM_DISPLAY, "required": YQXF, "earned": WCXF, "courses_done": int(WCMS), "earned_source": "jw"|null, "passed": SFTG∈{1,是,true,通过}, "missing"}`，排序键 `(passed, -missing)`（未通过且缺得多的在前）。
推算（`derive_group_earned` meta.py:283-331）：仅当课组 earned 为 None/0：已通过成绩（`_passed`：score∈{通过,合格} 或 score_to_point>0）按**课程名**取每门最高学分 → 方案课程（kzkccx：KZH,KCM）按课组累加 → 父课组（FKZH）递归汇总子课组（深度<10）→ 写入 earned、`earned_source="derived"`、重算 missing/passed，记 `groups_derived`。
挂载课程（`plan.attach_to_completion` plan.py:627-674）：有课组树则 `build_tree` 后写 `comp["tree"]`（根节点列表）、`unmatched`、`tree_stats`、`tree_source`；扁平课组 earned 同步为 max(服务器>0 值, 树汇总)；课程按 `group_code`→`group` 名挂到 `groups[i].courses`；`from_courses` = 已修课程学分和；服务器 WCXF≤0 视为占位，不当真。

### 5.7 培养方案课程（plan.py）

课程 dict（`normalize` plan.py:254-269 + `merge` :272-303）：`{code, name, credit(float|None), hours, nature, category, term, exam_type, dept, group, group_code, score, sub_rd, sub_td, status, status_code, extra?, unmatched_reason?}`（`selected`、`status_raw` 在合并后删除）；按 `(code或name, group_code)` 去重。状态 `STATUS_CODE={"已修":"done","在修":"inprog","未修":"todo","未通过":"failed"}`（:228）。`_status(raw, score)`（:242-251）：raw 含"在修"/修读中/正在修读 → 在修；raw∈{1,是,已修,通过,已通过,已完成,完成} 或含"已修"或（含"通过"且不含"未"）→ 已修；否则有成绩 → `_passed` ? 已修 : 未通过；否则 raw 非空 → 未修。合并规则：缺的 score/status_raw/group/group_code 从"修读记录"按 code→name 补；仍无成绩则按课程名从本地成绩补 score 与 term；`SFXK`∈{1,是,true} 且未修无成绩 → 在修；状态为空或"未修"但在本学期课表中 → 在修。`_extras`（:306-340）：方案外但出现在修读记录（extra="record"，无成绩则在修）或本学期课表（extra="schedule"，在修）的课追加进来。
结果 `{"source": {"plan":{app,action,via}, "tree":{action,via}}, "count", "courses", "tree_nodes"?, "tree_stats"?, "tree_summary"?, "known_fallback"?}`。
课组树 `build_tree(nodes, courses, comp_groups)`（:482-559）：节点 `{code,name,parent,required,earned,nature,children,courses,earned_tree,earned_source,earned_courses,earned_server,missing}`；树行自带 earned>0 才当服务器值（`jw_tree`）；学业完成课组 earned>0 且来源 jw 时覆盖；父子环（A→B→A）中不可达节点提升为根（`promoted_cycle_nodes`）；课程按 group_code 挂载，挂不上的 `unmatched_reason` ∈ `substitute`（有 RDKCH/TDKCH 替代课）/`selected_now`/`no_kzh`/`kzh_not_in_tree`；`roll` 递归汇总已修学分（深度<12），earned 取 max(服务器>0, 课程汇总)；stats `{groups, roots, courses, matched, unmatched, unmatched_kzh, reasons, placed_in_tree, promoted_cycle_nodes}`。`tree_summary` 扁平化每组 `{code, depth, direct_courses, children, total_courses, earned, required, earned_courses, earned_source, course_codes}`。
`academic._refresh_selection`（academic.py:117-134）：缓存命中时离线把本学期课表并入（未修→在修，追加 extras）。

### 5.8 考试 `exams.Exam`（exams.py:13-24）

`name, start("YYYY-MM-DDTHH:MM"|""), end, location, seat="", kind="", term=""`。`countdown`/`format_countdown`（exams.py:79-96）："时间待定"/"已结束"/"还有 D 天 H 小时"/"还有 H 小时 M 分"；`upcoming`（:99-103）：end（无则 start）≥ now 的按 start 排序，未定时间的排最后。

### 5.9 空教室

查询 `rooms.RoomQuery`（rooms.py:50-75）：`campus, date(YYYY-MM-DD), start, end, building="", term="", week=0, weekday=0, kind="", seat_min/seat_max/exam_min/exam_max=0, mode="date"|"week", weeks=""("6"/"6-8"/"6,8"), extra={}`；派生 `week_list`、`jc_list`（"3,4"）。结果 `rooms.Room`（:78-91）：`name, building, campus, seats, kind, exam_seats, free_date, free_periods, free_time`（全为字符串）。

### 5.10 调停课 `adjust.Adjustment` / `Slot`（adjust.py:33-66）

`Slot{weekday, start, end, weeks: tuple}`；`Adjustment{name, old: Slot|None, new: Slot|None, new_location, kind(调课/停课/补课/换教室 或 TKLXDM_DISPLAY), applied_at(SQSJ), raw_keys, jxbid, new_teacher}`；JSON（`to_dict`/`from_dict`）：`{"name","jxbid","kind","old":{weekday,start,end,weeks}|null,"new":…,"new_location","new_teacher","applied_at"}`。
解析（`row_to_adjustment` :119-135）：周次优先位图（`SKZC`/`XSKZC`，`[01]{4,}`，长度不限），否则文本（`parse_weeks_text` :84-100：去"第"、全角括号/逗号/顿号规整、`(单周)`→"单"、去"周"，再 `core.parse_weeks`）；星期 1-7、start≥1、end≥start 且有周次才成立；只有新教室（`XJASMC` 或 `XJASDM_DISPLAY`，经 `room_name` 去掉首段校区并拼接：`前卫-第三教学楼-第七阶梯`→`第三教学楼第七阶梯`）没有新时间 → new=old（换教室）；kind 推断：无 new→停课，无 old→补课，old==new→换教室，否则调课；新教师 `XSKJS` 每段取"/"前。
合并（`merge` :169-207，纯函数可重复执行）：同一课程判定 `_same`：双方都有 jxbid 时比 jxbid，否则比课程名；old：找同课、同星期、节次重叠、周次有交集的课，去掉这些周（停课时另存一份 `cancelled` 行，weeks=被停的周，adj=说明）；new：模板 = 第一个被移除的课或第一个同名课，location = 新教室→模板教室→"待定"，若课表中已存在完全相同（同课、星期、起止节、教室、含该周）的课则不重复添加；追加课 `adj` = `_note`："调课：原 周X 第a-b节 第…周 · 原教室（YYYY-MM-DD 申请）"。返回 (课表, notes[{course,kind,removed_weeks,added_weeks,skipped,applied_at}], cancelled)；周次被删空的课丢弃。

### 5.11 自定义课程 / 个人课表修改 overlay（overlay.py）

- 稳定键 `course_key` = `"课程名|星期|起-止"`（overlay.py:35-37）；`base_of(c)` = `{"weeks": 排序后周次, "location", "teacher"}`；op id = `secrets.token_hex(4)`（8 位十六进制）。
- 文档 v2：`{"version":2,"terms":{"<学期代码>":[op,…]}}`；v1 `{"ops":[…]}` 或学期未知（键 ""）的 op 在 `normalize(raw, term)` 时归入当前学期；非法结构 → `ValueError("这不是 SuperJLU 课表修改备份文件")`；空学期列表删除。`merge_import`：备份中的学期整体替换、其余保留。
- op 三种：`{"id","op":"add","course":{name,teacher,location,weekday,start,end,weeks,(jxbid,kch,adj,istk)}}`（自定义课）；`{"id","op":"hide","target","weeks":[…]|null,"base":{…},"jxbid"?,"quiet"?}`；`{"id","op":"edit","target","weeks"|null,"set":{name|teacher|location|weekday|start|end},"base","jxbid"?,"quiet"?}`。
- 课程校验 `_course`（:48-63）：name 非空截 60；teacher 截 40；location 截 60（空→"待定"）；1≤weekday≤7；1≤start≤end≤**20**；weeks 去重排序且 1≤w≤30 且非空；中文错误信息。
- 应用 `apply_overlay(courses, ops)`（:70-114）：行 `{…Course 字段, weeks, key, src: official|edited|custom, oid, from?}`；hide/edit 命中：有 jxbid 时按"教学班+星期+节次"（`_match` :142-149），否则按 key；`weeks` 限定范围；无命中 → issue `missing`（除非 `quiet`）；base 与当前教务不一致 → issue `changed`（`_same_base` :124-130：比较教室、教师；整门修改再比周次；按周修改只要求那几周仍在或原本不在 saved 周内）；edit 把命中周拆成新行 `src="edited"`；异常 → issue `invalid`；周次为空的行删除。issue 字段 `{oid, kind, target, op, name, weekday, start, end, message}`。
- 维护原语：`make_op`（:219-234，目标必须在当前教务课表中，否则 ValueError；edit 的 `set` 只保留变化的可编辑字段，`_patch` 无变化 → "没有要修改的内容"）、`remove`、`update`（add 换内容 / edit 换改法，hide 不可改）、`ack`/`rebase`（"我知道了"：找得到则 base 更新为当前教务、去掉 quiet；找不到则 quiet=True）、`detach`（未生效的 edit 用 base+set 还原为自定义 add；hide 直接删除）。

- 补充（overlay.py 其余公开函数）：`new_id()`（:44，= `secrets.token_hex(4)`）；`to_courses(rows)`（:156，视图行 → Course）；`validate_doc(doc, term)`（:189-190，即 `normalize`，用于导入备份）；`term_ops(doc, term)`（:193）/ `with_ops(doc, term, ops)`（:197）按学期读写 op 列表；`parse_target(target)`（:213-216）把 `"名称|星期|起-止"` 拆为 `{name, weekday, start, end}`（按最后两个 `|` 切分，课程名可含 `|`）。备份导出 `GET /api/schedule/overlay`（ui.py:1448-1451，文件名 `superjlu-schedule-edits.json`）。

### 5.12 统一课表视图（timetable.py）

`timetable.build(official, adjs, ops, enabled)`（timetable.py:84-98）：教务课表 →（enabled 时）调停课 merge → overlay → `_hint_rows`（:73-81：`istk` 且官方行无 adj 时提示："已关闭「自动应用调课/停课」…" 或 "教务标记这门课有调课或停课，但没读到具体安排…"）→ 追加 `src="cancelled"` 灰显行；返回 `{rows, issues, notes, applied, adjustments}`；`view(root)` 再加 `term, enabled`。`courses(root)` = 去掉 cancelled 的行转 Course，**是 App、iCal、CLI、MCP 共用的唯一课表读取入口**。学期 `current_term` = `schedule_meta.json.term` → `calendar.json.term`；调课文件学期不符时忽略。`courses_from_csv(path)`：文件名不是 `schedule.csv` 时按原样读 CSV，否则用其所在目录作数据目录走完整合并。

### 5.13 OA / 学院通知

- OA 条目（`oa.parse_list` oa.py:136-138）：`{"id": 数字字符串, "title", "dept", "time": "YYYY-MM-DD[ HH:MM]"|原文|"" , "top": bool, "channel": 链接中的 channelId, "url": 绝对 URL}`；订阅同步时追加 `link_channel`（原链接栏目）并把 `channel` 改为请求栏目（oa_subscribe.py:133-136）。详情 `{"title","time_dept","text","html","attachments":[{"name","url"}]}`。读取给 UI/MCP 用 `oa.cached_items(data, channel)`（oa.py:518-525）：时间修正、`pins_verified` 为假时全部 top=false、按 (top, sort_key) 倒序。
- 学院条目：`{"id": "<ch>:<nid>", "title", "time": "YYYY-MM-DD"|"", "dept": "学院·栏目", "top": false, "url", "channel"}`。
- 频道列表（`college.channels_for_prefs` college.py:638-664）：`[{"id","name","kind": "oa"|"college"|"link","scrape"?,"home"?}]`；`default_channels_for_college`（:195-206）按优先栏目 `xytz,tzgg,tztg,xxgg,xwgg,xyxw,jxtz,xwzx,kx` 取前 2 个。

### 5.14 订阅（oa_subscribe.py）

- 规则 `{"id","keywords","depts","channel","created"}`；`_split`（oa_subscribe.py:56-72）接受字符串（中文/英文逗号分隔）或字符串数组，去空去重，≤20 项，单项≤40 字。
- 匹配 `match(notice, rule)`（:106-113）：规则与通知都有 channel 且不同 → 不命中；有 depts 时通知 dept 须包含其一；返回**标题或单位**包含的关键词列表（不看正文）。
- 增量 `sync(client, channel, root)`（:118-149）：学院频道走 `college.fetch`+`save`（失败抛 LoginError(hint)）；OA 频道只 GET 第 1 页（需登录 → `LoginError("OA 列表不可访问（需校园网/VPN 或登录）")`），并把结果以 page1=True 写入 `oa_notices.json`。**首次运行某频道只记录已见 id，不返回新条目**（`first_run`、`seeded`）。
- `watch_once`（:210-234）：对规则涉及的所有频道（无规则时默认 179577）依次同步，频道之间 `sleep(2)`；命中后打印并调用 `notify`。常量 `MIN_INTERVAL=10` 分钟（供 CLI 轮询下限）。
- 桌面提醒 `notify(title≤60, msg≤200)`（:180-207）：依次尝试 `plyer.notification.notify(app_name="SuperJLU", timeout=10)` → `termux-notification --title --content` → Windows PowerShell Toast（`ToastNotificationManager.CreateToastNotifier('SuperJLU')`，单引号转义）→ `notify-send -a SuperJLU` → 返回 "print"；绝不抛异常。
- Web API `api(method, path, query, body, root)`（:239-260，挂在 ui.py）：`GET /api/oa/subscriptions?limit=20` → `{ok, rules, matches}`；`POST /api/oa/subscriptions` body `{keywords, depts?, channel?}` → 201 `{ok, rule}`；`DELETE /api/oa/subscriptions/<id>`（或 `?id=`）→ 200/404；ValueError → 400；其它 405。

### 5.15 成绩模板 / 绩点方案 / 导入成绩

- 见 §6.2-§6.4：内置模板 `postgraduate/scholarship/comprehensive`；自定义方案 `schemes.json` + `scheme_rules.json`；导入成绩 `imported_grades.json`；成绩记录（前端用）字段：`name, credit, score, term, jw_point, nature, key, legacy_key, numeric_score, score_valid, ungraded, point, point_source, required, builtin{…}`（ui.py:298-304）。

### 5.16 界面偏好 / 桌面实例

- `ui_prefs.json`（ui_prefs.py）：只接受键前缀 `jlu-`、键 ≤64 字符且仅字母数字和 `-_.`、值为字符串 ≤2048、最多 32 键、序列化总长 ≤16 KiB（超出按插入顺序丢最早的键）。已知键：`jlu-theme`（ui.py:1219，缺省 "system"）。首帧注入 `<script>window.__PREFS=…;</script>`（转义 `< > &` 为 \u003c 等，ui_prefs.py:64-68）。API：`GET` 返回 `{ok, prefs}`（ui.py:1366-1367），`POST` body `{set:{k:v|null}, remove:[k]}`（ui.py:1474-1475）。
- `desktop.json`（CFG 根目录，desktop.py:28-29,72-75）：`{"port": int, "pid": int}`；`desktop.log`（CFG 根目录）：桌面启动器日志。

## 6. 绩点 / 加权算法

### 6.1 `core.score_to_point` / `core.gpa`（最简实现，core.py:52-68）

- 等级映射 `LEVEL`（core.py:52）：优秀→95、良好→85、中等→75、及格→65、不及格→55、通过→None（不计入）、不通过→0。
- 判定数字：`score.replace(".","",1).isdigit()`（**负数、带空格、"95分"均判为非数字**，再去查 LEVEL，查不到 → None 不计入）。
- 规则：v<60 → 0.0；否则 `min(4.0, round(1.0 + (v-60)*0.1, 2))`（60→1.0，每分 +0.1，≥90→4.0）。
- `gpa(grades, term=None)`：可按 term 精确过滤；跳过 point=None；`{"gpa": round(Σ(p·credit)/Σcredit, 3) 或 0.0, "credits": Σcredit}`（Σcredit 只含计入的课程）。
- 不使用 `jw_point`；不区分课程性质；不处理重修/补考去重。

### 6.2 成绩单导入与内置模板（grade_calculator.py，改编自 Aohpup/JLU-score-calculator，MIT，文件头 :1-24 保留许可证）

- **等级→分数** `GRADE_VALUES`（grade_calculator.py:38）：优秀 95、良好 85、中等 75、及格 65、不及格 55；**"通过/不通过"不在表内 → 分数无效**（与 core.LEVEL 不同：core 把"不通过"映射为 0）。
- `parse_score(value)`（:132-140）：NFKC 规范化（全角数字可用）→ 等级表 → 正则 `[+-]?(\d+(\.\d*)?|\.\d+)\s*分?` 且 0≤v≤100 → float；否则 None。
- **导入**（`courses_from_bytes(filename, data)` :229-293）：上限 `MAX_UPLOAD_BYTES=5 MiB`；`.xlsx` 用 openpyxl（read_only、data_only，先对每个 sheet `reset_dimensions()`——注释：教务导出的 Excel dimension 被错标为 A1）；`.xls` 用 xlrd；逐 sheet 尝试，第一个成功的返回（多 sheet 时在 notes 前插"已读取工作表…"）；`.csv` 依次 utf-8-sig、gb18030 解码，分隔符依次 `,` `;` `\t`；其它扩展名 ValueError。
- **表头定位** `courses_from_raw`（:219-226）：前 30 行中第一行同时识别出"课程名"与"学分"即表头（空表头补 `未命名列N`）。
- **列名别名** `COLUMN_ALIASES`（:46-54，规范化 `normalize_header` :110-113：NFKC、小写、去括号内容、去空白/_-:：/）：课程名、总成绩、课程性质、学分、绩点、学年学期、学年 七个规范字段各自的中英文别名；同一规范字段匹配到多列 → ValueError；必需列 `REQUIRED_COLUMNS=("课程名","总成绩","学分")`（:45）。
- **成绩列推断**（`resolve_columns` :143-176）：无"总成绩"列时，排除已映射列与名称含 学号/编号/代码/序号/排名/学时/课时/电话/id/rank/hour/code/number/平时/期中/期末/考试/补考/重修 的列，候选条件：≥3 个非空值、可解析比例 ≥0.8、中位数 ≥50；恰好 1 个候选则采用并加提示，多个 → ValueError。附加提示：未提供课程性质 → 显示"未标注"；未提供绩点 → 显示"—"且**不自动套用吉大换算**。
- **行 → Course**（`courses_from_rows` :179-216）：跳过空名与 合计/总计/汇总/平均/平均成绩；`学年` 不在学期串中时拼成 `"<学年> / <学期>"`；nature 缺省"未标注"；绩点列非数或 <0 → `gpa_valid=False`、gpa=0；学分非数 → 0；**key = `json.dumps([term, name, nature, ordinal], ensure_ascii=False, separators=(",",":"))`**，ordinal 为同 (term,name,nature) 的出现序号（重修/重复行区分）。`Course` 字段（:58-69）：key, term, name, nature, grade(原文), score(无效时 0.0), credit, gpa, score_valid, gpa_valid；`as_dict` 另给 `required`、`builtin{模板id: bool}`。
- **课程性质归类** `nature_category`（:303-311，去空白小写）：含"必修"或 required/compulsory/mandatory → 必修；含"限选/限定选修/限定性选修"或 restricted/restrictedelective → 限选；含"选修/任选"或 elective/optional → 选修；否则原样（"未标注"、"通识"等）。注意先判必修：如"非必修"会被归为必修。
- **内置模板** `BUILTINS`（:39-43）与 `builtin_selected(template_id, course)`（:314-327），学分 ≤0 一律不选：
  - `postgraduate` 保研加权（不含限选课程）：归类不是 选修/限选（**"未标注"会被计入**），且课程名不含 `通用学术英语`、`体育`、`军事理论`、`军事训练`；
  - `scholarship` 奖学金加权：归类 == 必修，且课程名不含 `英语`、`体育`、`军事训练`；
  - `comprehensive` 所有课程：全部选中。
- `calculate_selection(courses, selected)`（:330-344）：选中且学分>0 的课程，`weighted_score = Σscore·credit/Σcredit`（**无效成绩按 0 计入**，另报 `invalid_scores`），`weighted_gpa` 任一课 gpa 无效即 None。**仓库内无调用方**（仅测试），App 实际计算在前端（§6.3）。`load_courses(path)`（:296-300）同样仅测试使用。

### 6.3 App 成绩页（数据：ui.py `Store.grade_records`；计算：ui_page.py 前端 JS）

- `Store.grade_records(source)`（ui.py:267-305）：`source="import"` 时读 `imported_grades.json`（损坏回退教务成绩）；否则读 `grades.csv`。逐条：nature 为空且非导入时，从 `plan_courses.json` 中同名（且学期相同或无学期）课程取唯一的 nature/category；仍空 → "未标注"；key 同 §6.2（`[term,name,nature,ordinal]`）；`legacy_key = "<term>|<name>"`（旧方案兼容）；`numeric_score = calc.parse_score(score)`；`ungraded = 非导入 且 score == "通过"`；**`point = jw_point（教务单科绩点）优先；否则导入来源为 None，教务来源用 core.score_to_point(score) 估算`**；`point_source ∈ {reported, missing, estimated}`；`required`、`builtin{三模板}`。
- 前端 `gradeTotals(grades, selected)`（ui_page.py:558）：计入行 = 选中 且 credit>0 且 非 ungraded；`score = Σ(numeric_score ?? 0)·credit / Σcredit`（**无效成绩按 0 计入**，界面提示"N 门成绩无法换算，已按 0 分计入"，ui_page.py:627）；`point` 仅当所有计入行 point 非空时 = Σpoint·credit/Σcredit，否则 null；另统计 invalid、estimated 数。
- 方案选中 `gradeSchemeSelection(grades, builtin, rule, keys)`（ui_page.py:563）：内置模板 → `g.builtin[base]`；自定义方案有 rule → `overrides[g.key]`（若存在）否则 `g.builtin[rule.base]`；否则 `keys` 含 key 或 legacy_key。
- ui.py:442 `/api/data` 另返回 `gpa_all = core.gpa(gs)`（§6.1 口径）。

### 6.4 自定义绩点方案（"成绩模板"）存储 —— ui.py `Store.save_scheme`（ui.py:337-364）/ `delete_scheme`（:366-373）

- `schemes.json`：`{"方案名": [选中课程 key（排序去重）…]}`；方案名 strip 后截 40 字，不能为空，保留名 `__postgraduate__/__scholarship__/__all__` 禁用。
- `scheme_rules.json`：`{"方案名": {"base": "postgraduate"|"scholarship"|"comprehensive", "overrides": {key: bool}}}`——只记录与基础模板**不同**的课程（base 改变时清空旧 overrides）；无 base 时删除该方案的规则。效果：之后新增的成绩按基础模板自动归类，用户手动改过的课保持。
- API：`POST /api/schemes` body `{name, include:[keys], base?, source?}`，`POST /api/schemes/delete` body `{name}`（ui.py:1482-1495）。成绩单导入：`Store.import_grades(filename, base64)`（ui.py:307-322）→ `imported_grades.json` `{"filename", "grades": [core.Grade.__dict__], "notes": [...]}`。

### 6.5 MCP / CLI 的绩点

- MCP `compute_gpa(term)` 与 CLI `fetch` 结束时打印、CLI `gpa <csv>`：均为 `core.gpa`（§6.1，忽略教务单科绩点，不分课程性质）。
- MCP `compute_gpa_with_scheme(scheme, term)`（mcp_tools.py:128-153）：用 `grade_records()`（§6.3 记录）；方案解析 `_resolve_scheme`（:112-125）：内置 id/名称/名称子串 → 别名（保研/奖学金/全部/所有，且不与自定义方案重名）→ 自定义方案（**只用 schemes.json 的 key 集合，忽略 scheme_rules 的 base+overrides**）。计入 = 选中且 credit>0（**不排除 ungraded**）；`weighted_score` 只在 score_valid 课程上求（分母为这些课程学分），`weighted_gpa` 只在 point 非空课程上求（各自分母），保留 3 位；返回 `{scheme, term|"全部学期", courses, credits(2位), weighted_score, weighted_gpa, included:[课程名]}`。
- CLI `gpa`（无 csv）：读 `official_gpa` 安全存储，打印 `来源：<source> <endpoint>` 与各 item；`gpa --probe` 见 §9。

### 6.6 官方绩点与回退（meta.py）

- `fetch_official_gpa(client, xh, grades)`（meta.py:802-865）：先 `fetch_rxyl_official_gpa`（rxylgpacxcx.do，body `pageSize/pageNumber`；路径顺序 :754 `%2A` → `*` → `/cjcx/rxylgpacx/` → `/rxylgpacx/`；上次成功路径缓存在 `gpa_endpoint.txt`）；再依据元数据发现的 gpaish 动作与 `GPA_CANDIDATES`（:46-56）逐个尝试（参数变体 XH/XH1..6/学期）；**全部失败时 `gpa_from_jw_points(grades)`**（:378-394）：Σ(jw_point·credit)/Σcredit（仅 jw_point 非空且 credit 非 0 的课程）→ `{"plan":"","source":"grades_jw_point","items":[{"key":"JW_WEIGHTED","label":"教务单科绩点学分加权（全部课程）","value":"x.xxx"},{"key":"JW_COUNT",…}]}`；仍无 → `Unavailable`。官方值**原样展示字符串**（不重算），解析见 §5.5（DISPLAY 优先、caption > GPA_FIELDS > 字段名）。

### 6.7 口径差异汇总（重写时须选定一个并保持各端一致）

| 场景 | core.gpa（CLI/MCP compute_gpa/`gpa_all`） | App 前端 gradeTotals | MCP compute_gpa_with_scheme | grade_calculator.calculate_selection（未使用） |
|---|---|---|---|---|
| 单科绩点来源 | 只用分数换算 | jw_point 优先，否则换算（导入时缺失为 null） | 同 App | 成绩单绩点列 |
| "通过" | 不计入 | 教务来源：ungraded，不计入；**导入来源：不算 ungraded，分数按 0 计入**（parse_score 无效） | score 无效 → 不计入加权分；point=None → 不计入绩点 | score 无效按 0 |
| "不通过" | 计入，绩点 0 | 计入，分数按 0、绩点 0 | 分数不计入；绩点 0 计入 | 分数按 0 |
| 无法解析的成绩 | 不计入 | 分数按 0 计入（提示） | 分数不计入 | 按 0 计入 |
| 任一课无绩点 | — | 加权绩点 = null | 只在有绩点的课上求 | None |
| 自定义方案 | — | base+overrides | 仅保存的 key 集合 | — |
| 数字判定 | `replace(".","",1).isdigit()`（"95分"/全角无效） | parse_score（NFKC、允许"分"） | 同 App | 同 App |

## 7. iCal 导出规则

### 7.1 `core.to_ics(courses, first_monday, periods=None)`（core.py:73-95）

- 节次表：`dict(PERIODS)` 再用 `periods`（`{节次: ("HH:MM","HH:MM")}`，键会 int()）覆盖。
- `first_monday`：ISO 日期字符串（第 1 周周一）；某次课日期 = `first_monday + (w-1) 周 + (weekday-1) 天`。
- 每门课 × 每个周次生成一个**独立 VEVENT**（不用 RRULE）。`start` 或 `end` 节不在节次表中 → 该事件静默跳过。
- 日历头：`BEGIN:VCALENDAR`、`VERSION:2.0`、`PRODID:-//SuperJLU//CN`、`X-WR-CALNAME:吉大课表`、`X-WR-TIMEZONE:Asia/Shanghai`。
- 事件：`UID:{uuid4()}@jlu-toolkit`（**每次导出随机**，重复导入会产生重复事件）、`DTSTAMP:{UTC now %Y%m%dT%H%M%SZ}`、`DTSTART;TZID=Asia/Shanghai:YYYYMMDDTHHMM00`、`DTEND;TZID=Asia/Shanghai:…`（取 start 节开始时间、end 节结束时间）、`SUMMARY:{name}`、`LOCATION:{location}`、`DESCRIPTION:教师 {teacher}｜第{w}周 第{start}-{end}节`、内嵌 `VALARM`（`TRIGGER:-PT15M`、`ACTION:DISPLAY`、`DESCRIPTION:上课提醒`）。
- 行尾 `\r\n`，末尾也有 `\r\n`。
- **未做**：VTIMEZONE 组件（引用 TZID 却不定义）、文本转义（`,` `;` `\` 换行）、75 字节折行、`adj`/istk 信息不写入。

### 7.2 调用方与课程来源

- CLI `ics`（cli.py:233-242）：课程 = `timetable.courses_from_csv(csv)` 或 `timetable.courses(data)`（教务原课表 → 调停课（按 settings.apply_adjustments）→ 个人修改，停课课次不导出：`timetable.to_courses` 过滤 `src=="cancelled"` 的行，timetable.py:111-113）；`first_monday` = 参数 → `settings.first_monday` → `calendar.first_monday`，缺失 exit 2；`periods` = `periods.json`（教务节次）或内置默认；写入 `-o`（默认 `schedule.ics`）。
- Web UI（范围外，仅引用）：ui.py:1459-1461 用 `store.courses()` 生成，响应 `text/calendar; charset=utf-8`，`Content-Disposition: attachment; filename="jlu-schedule.ics"`。
- **考试不导出到 iCal**（`exams` 模块无 iCal 函数）。
- 已知答案：`tests/test_core.py` `test_ics`：`examples/schedule.csv` + first_monday 2026-09-07 → VEVENT 数 = 16+8+8 = 32；`test_meta.py` `test_ics_uses_periods`、`test_overlay.py` `test_ics_uses_user_view`、`test_timetable.py` `test_cli_today_ics_and_store_read_same_view` 覆盖节次覆盖与统一视图。

## 8. MCP 工具清单（mcp_server.py + mcp_tools.py）

- 入口：`jlu-toolkit-mcp = jlu_toolkit.mcp_server:main`（pyproject.toml）；`FastMCP("SuperJLU")`（mcp_server.py:11），`mcp.run()` 默认 stdio 传输。依赖可选包 `mcp`（函数内导入）。工具 JSON Schema 由 FastMCP 按 Python 类型注解自动生成（下表"参数"即 schema：名称、类型、默认值；无默认值者为 required）。
- 数据源：默认 `ui.data_dir()`（= `CFG/data`，与 App/CLI 同一份）；环境变量覆盖 `JLU_SCHEDULE_CSV`（mcp_tools.py:39）、`JLU_GRADES_CSV`（:77）、`JLU_EXAMS_CSV`（:159,168）。**MCP 从不自行登录**；标注"联网"的工具复用已保存会话或访问公开站点。
- 统一错误：本地无数据时返回 `{"error": "本地还没有<什么>，请先用新版 SuperJLU App 登录同步一次，或运行 jlu-toolkit sync后再试。"}`（`_err` :31-32，`LOGIN_HINT` :16）。

| # | 工具名（mcp_server.py 行） | 参数 | 实现 / 返回 | 联网 |
|---|---|---|---|---|
| 1 | `courses_on_day`（:15-18） | `week: int`, `weekday: int`(1-7) | `timetable.courses(data)`（教务+调停课+个人修改的统一视图）或 `JLU_SCHEDULE_CSV` → `core.courses_on` → `[Course.__dict__]`（name, teacher, location, weekday, start, end, weeks…） | 否 |
| 2 | `compute_gpa`（:20-23） | `term: str = ""` | `core.gpa(grades, term or None)` → `{gpa, credits}` | 否 |
| 3 | `list_grades`（:25-28） | `term: str = ""` | `[Grade.__dict__]`（name, credit, score, term, jw_point, nature） | 否 |
| 4 | `gpa_schemes`（:30-33） | — | `{"builtin":[{id,name,description}], "saved":[{name, courses: key 数, base}]}` | 否 |
| 5 | `compute_gpa_with_scheme`（:35-39） | `scheme: str`, `term: str = ""` | §6.5：`{scheme, term, courses, credits, weighted_score, weighted_gpa, included}`；找不到方案 `{"error"}` | 否 |
| 6 | `exams`（:41-44） | `include_past: bool = False` | `{count, exams:[Exam.to_dict() + countdown(文本) + days_left]}`；默认 `exams.upcoming`（按结束时间），include_past 时按 start 排序（无 start 排后）；已同步但为空 → `{count:0, exams:[], note}` | 否 |
| 7 | `academic_progress`（:46-49） | — | 读加密 `completion`：`{plan, required, earned, missing, passed, calculated_at, groups:[{name,nature,required,earned,missing,passed}], unfinished_groups:[name]}` | 否 |
| 8 | `timetable_adjustments`（:51-54） | — | `mcp_tools.adjustments`（:54-71）：`{term, auto_apply, count, applied_to_timetable, items:[{course, kind(缺省"调课"), before/after:{weekday, weekday_text("星期一"…), periods:"s-e", weeks:[…]}, new_location, new_teacher, applied_at}], synced}`；未同步时 count=null + note（"不代表没有调课"） | 否 |
| 9 | `college_notices`（:56-60） | `college: str = ""`, `keyword: str = ""`, `limit: int = 20`, `refresh: bool = False` | college 空 → `{channels:[{id,name,cached}], all_channels, hint}`（按 prefs.order + 其它已缓存栏目）；否则按栏目 id 或学院名子串匹配，refresh 时 `college.fetch`+`save`，再走 `ui.oa_notices_api(store, {category, keyword, limit∈[1,200]})` | refresh 时（公开学院站） |
| 10 | `free_rooms`（:62-74） | `campus: str`, `date: str = ""`, `periods: str = "1-2"`, `building: str = ""`, `room_type: str = ""`, `seat_min/seat_max/exam_seat_min/exam_seat_max: int = 0`, `weeks: str = ""`, `weekday: int = 0`, `extra: dict|None = None` | `ui.rooms_api(store, {campus, date, periods, building, kind, seat_min, seat_max, exam_min, exam_max, mode: weeks?"week":"date", weeks, weekday, extra})`（ui.py:584） | 是（教务，已存会话） |
| 11 | `list_buildings`（:76-80） | `campus: str` | `ui.buildings_api(...)["buildings"]` | 是/缓存 |
| 12 | `list_room_types`（:82-86） | — | `ui.room_types_api(...)["types"]` | 是/缓存 |
| 13 | `plan_courses`（:88-101） | `status: str = ""`（已修/在修/未修/未通过，精确）, `term: str = ""`（包含）, `nature: str = ""`（nature 或 category 包含） | `secure_store.load_json(plan_courses)` → `cli.filter_plan` → `{count, courses}` | 否 |
| 14 | `sessions_status`（:103-107） | — | `sessions.all_status()`（各站点会话状态，只读本地） | 否 |
| 15 | `session_status`（:109-113） | — | `jwxt.session_status()`（needs_login 等） | 否 |
| 16 | `oa_notices`（:115-136） | `category: str = ""`, `keyword: str = ""`, `limit: int = 20`, `refresh: bool = False` | `oa.resolve_category`；refresh 或无缓存文件时 `JwxtClient().load_session()` + `oa.fetch_notices(c, ch, keyword, limit, channel_filter=bool(category))` + `oa.save`；返回 `{channel, updated, count, items}`（`oa.cached_items` 后再按标题/单位关键词本地过滤） | refresh 或首次（OA，需校园网/VPN） |
| 17 | `oa_new_matches`（:138-143） | `limit: int = 20`, `since: str = ""`(ISO) | `{rules: list_rules(), matches: recent_matches(limit, since)}` | 否 |
| 18 | `list_campuses`（:145-149） | — | `ui.campuses_api(...)["campuses"]` | 是/缓存 |

注：mcp_server.py:7 的 `from . import core` 与 :92 的 `import json as _j`（plan_courses 中）未使用（:119 的 `_j` 在 oa_notices 中有使用）；ui.py 中的 `rooms_api/buildings_api/room_types_api/campuses_api/oa_notices_api` 属 ui.py（不在本清单范围），此处只记录调用约定。

## 9. CLI 命令（cli.py）

- 入口：`jlu-toolkit` / `superjlu` → `cli:main`（pyproject.toml）；Windows exe `packaging/jlu_toolkit_exe.py` → `cli.main`；`superjlu_exe.py` → `desktop.main`。`main`（cli.py:19-24）捕获 `SessionExpiredError` → stderr + **exit 3**。stdout/stderr 重配为 UTF-8（:11-16）。`--version` 输出 `jlu-toolkit 1.3.4`。
- 退出码约定：0 成功；1 登录/网络/教务错误；2 用法错误/缺数据/sync 部分失败/OA 错误；3 会话需重新登录（status、sessions keepalive、SessionExpiredError）；130 交互输入 EOF。

| 子命令（定义行） | 参数 | 行为 |
|---|---|---|
| `sessions`（:51-54；`_cmd_sessions` :1071-1100） | `action∈{list,clear,check,keepalive}`(默认 list)，`site`，`--json` | list：`sessions.all_status()` 表格；clear/check 需 site（`sessions.SITES`）；keepalive：`sessions.keepalive()`，不活跃 exit 3，输出"已通过统一认证续期" |
| `campus`（:55-57；:1048-1068） | `--probe`（必需），`--json` | `campus.probe(JwxtClient())` 匿名探测；打印 `probe_table`、vpn_url 格式、vpn_key |
| `status`（:58-60；:27-41） | `--check`，`--json` | 默认不联网读 `session_status()`；--check 先 `session_alive()`；needs_login → exit 3 |
| `ics`（:62-65；:233-242） | `csv?`，`--first-monday`，`-o`(默认 schedule.ics) | 课表来源：给 csv 则 `timetable.courses_from_csv`（root=`timetable.root_for_csv`），否则数据目录统一视图；first_monday 缺省取 settings/校历，缺失 exit 2；`core.to_ics(cs, fm, periods)` |
| `gpa`（:67-72；:243-258） | `csv?`，`--term`，`--probe`，`-o/--out`，`--debug` | 见 §6.5；`--probe` → `meta.probe_gpa`，报告写 `-o` 或 `<tmp>/jlu_gpa_probe.json`，终端打印 hit/has_xh/modules_seen/gpaish_actions/captions/tries 摘要（:701-730） |
| `today`（:74-77；:259-263） | `csv?`，`--week`(必填)，`--weekday`(必填) | 打印"第s-e节 名称 @ 地点" |
| `fetch`（:79-142；`_cmd_fetch` :539-579） | `--user`(邮箱前缀，非学号)，`--password`，`--save-credentials`，`--force-login`，`--schedule-out`(schedule.csv)，`--grades-out`(grades.csv)，`--exams-out`(exams.csv)，`--term`，`--what∈{all,schedule,grades,exams}`，`--probe`，`--debug`，`--show-captcha`，`--no-auto-captcha` | `--probe`：`jwxt.probe_reachability()`；否则 `_ensure_login`（:388-508）：有会话且 `session_alive` → `bootstrap_emap_apps`+保存；否则清会话 → 用户名/密码（参数 → 已存凭据 → getpass，Termux 失败回退可见输入）→ `login_password` → WRONG_PASSWORD 打印服务器文案 / NEED_SECOND_FACTOR → `_interactive_second_factor`（:302-385：自动识别图形码最多 5 次，失败/错误自动刷新，之后手动；TOO_FREQUENT/SESSION_EXPIRED/其它失败 exit 1；微信码输入后 `login_second_factor`，失败可重试，重试时自动识别次数清零）→ 可选保存凭据 → `bootstrap_emap_apps` → `save_session`（提示是否含 CASTGC）。拉取：课表 `_fetch_merged_schedule`（:511-536：若输出就是数据目录 schedule.csv 只写教务原样；否则合并调课（按 App 设置）+ 个人修改）；成绩 + 打印 core.gpa；考试 + 倒计时（all 模式下失败只警告） |
| `exams`（:144-146；:593-610） | `csv?`，`--all` | 读数据目录或给定 CSV；打印 "⏱ 倒计时 名称 时间 地点 座位" |
| `explore`（:148-154；:657-674） | `--term`，`-o/--out`，`--debug` | 需已存会话；`explore.run_explore` 只读探测 → `write_report`（默认 Termux 下载目录或当前目录 `jlu_explore_report.json`） |
| `sync`（:156-162；:677-698） | `--term`，`--data-dir`，`--debug` | 需已存会话；`sync.sync_all(client, root, term)`；打印不含个人数值的摘要 JSON；任一项 ok=false → exit 2 |
| `rooms`（:164-184；:840-926） | `--campus`，`--date`，`--periods`(1-2)，`--building`，`--type`(dest kind)，`--seats`/`--exam-seats`（`100-`/`50-120`/`-80`/`100`，`_range` :733-744），`--weeks`，`--weekday`，`--field 名=值`(可重复)，`--list-types`，`--list-fields`，`--sort`(name/building/seats/exam_seats，前缀 - 降序，`sort_rooms` :747-754)，`--list-campuses`，`--list-buildings`，`--probe`，`--json`，`-o`，`--debug` | 查询经 `ui.build_room_query` + `rooms.query_rooms_any(client, q, rooms_profile.json, first_monday)`；probe 报告默认 `<tmp>/jlu_rooms_probe.json`；缺 --campus exit 2 |
| `plan`（:186-196；:763-831） | `--probe`，`--debug-known`，`--refresh`，`--status`，`--term`，`--nature`，`--json`，`-o`，`--debug` | 默认读加密 plan_courses；无缓存/--refresh → `plan.fetch_plan` → `scrub` → 加密保存，并 `attach_to_completion` 更新 completion；--probe 报告 ASCII JSON 写 `<tmp>/jlu_plan_probe.json`；输出按课组分组"已修 x/y 学分" |
| `oa`（:198-214；`_cmd_oa` :999-1045，`_cmd_oa_sub` :947-996） | `action∈{notices,subscribe,watch}`，`sub_action∈{add,list,remove}`，`rule_id`，`-k/--keywords`，`--dept`，`--interval`(30，最小 10)，`--once`，`--probe`，`--category`，`--keyword`，`--limit`(30)，`--pages`(5)，`--json`，`--debug` | notices：`oa.fetch_notices` + `oa.save`；--probe：`oa.probe` + `discover_channels` → 写 `DATA/oa_channels.json`（明文 `{channelId: 名称}`）；subscribe add/list/remove；watch：循环 `watch_once`，间隔 `max(10, interval)` 分钟，Ctrl+C 退出 |
| `adjustments`（:216-217；:613-626） | `--json` | `mcp_tools.adjustments()` 的文本/JSON 呈现 |
| `college`（:218-223；:629-644） | `college?`，`-k/--keyword`，`-n/--limit`(20)，`--refresh`，`--json` | `mcp_tools.college_notices` 的呈现 |
| `route`（:224-225；:647-654） | `mode?∈{direct,webvpn}` | 无参数显示当前方式；有参数 `webvpn.set_mode`（与桌面 App 共用） |
| `ui`（:226-230；:929-942） | `--port`(8765)，`--demo`（临时目录 `jlu-ui-demo-*` + `ui.seed_demo`，示例数据来自 `jlu_toolkit/data/demo/`），`--data-dir`，`--open` | `ui.serve(port, root, open_browser)` |

另有 `python -m jlu_toolkit.ui_check [--no-rooms] [--seats 100]`（ui_check.py:108-119）：本机随机端口起 UI，带令牌头 `X-SuperJLU-Token` 请求 `/`、`/api/data`、`/api/session`，可选 `POST /api/rooms/campuses`、`/api/rooms/buildings`、`/api/rooms`，只打印计数（ASCII JSON），异常打印 `{"error": 类名}` 返回 1。桌面启动器见 §10.2。

## 10. 版本检查与桌面外壳

### 10.1 update_check.py（只读，匿名，永不抛异常）

- 目标仓库 `REPO = "Runa-Asahi/SuperJLU"`（update_check.py:30）；`API = https://api.github.com/repos/Runa-Asahi/SuperJLU/releases/latest`（:31）；`RELEASES_PAGE = https://github.com/Runa-Asahi/SuperJLU/releases/latest`（:32）。与 pyproject.toml Homepage 一致。
- 本机版本 `current_version()`（:22-28）：依次取环境变量 `SUPERJLU_APP_VERSION`（Android 由 jlu_android 注入 APK versionName）、`jlu_toolkit.__version__`（"1.3.4"），去前缀 v/V，首个能 `parse_version` 的；否则原样或"未知"。
- 版本比较：`parse_version(s)`（:39-44）正则 `^\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?` → 三元组（缺省 0），**后缀（-beta 等）被忽略**；`is_newer(latest, current)` 为元组比较 `a > b`（:47-49）。
- 请求：头 `Accept: application/vnd.github+json`（页面回退时 `text/html`）、`User-Agent: SuperJLU/<version>`（:71-73）；**不跟随重定向**（`_NoRedirect` :76-78；HTTPError 作为响应返回以读状态码和 Location）。
- 尝试顺序 `_attempts`（:120-124）：`native-api` → `native-page` → `urllib-api` → `urllib-page`；native（Android/Windows 系统 HTTPS，`network.native_open`）不可用时跳过（:144-145）。
  - api（:96-103）：404 → `{}`（视为尚无正式版）；≥400 → OSError；否则读 ≤200 000 字节 JSON。
  - page（:106-117）：期望 3xx 且 Location 匹配 `LATEST_TAG_RE = /releases/tag/(v?\d+(?:\.\d+){0,2}[^/?#\s]*)`（:18）→ `{"tag_name": tag, "html_url": "https://github.com/<REPO>/releases/tag/<tag>"}`；3xx 指向 `/releases` → `{}`；否则 OSError。
- `summarize(release, current)`（:57-68）：非 dict / 无 tag_name / draft / prerelease → `{ok:true, current, has_update:false}`；否则 `{ok:true, current, latest(去 v), has_update, url(仅允许 https://github.com/<REPO>/releases 前缀，否则 RELEASES_PAGE), published_at(前 10 位)?}`。
- `check(force=False, timeout=6, fetch=None, now=None, deadline=15)`（:179-195）：进程内缓存 `_cache`（`_lock` 保护）——成功 TTL 6 h（`TTL` :33）、失败 30 min（`FAIL_TTL` :34）；命中缓存返回 `{…, cached:true}`；整次检查在守护线程中执行，`DEADLINE=15`s 超时 → `CheckFailed("timeout after 15s")`（`_with_deadline` :161-176）；任何失败 → `{ok:true, current, has_update:false, unavailable:true, reason}`；结果附 `checked_at`（本地 "YYYY-MM-DD HH:MM"）。`local()`（:198-200）不联网。
- 调用方：`GET /api/update`（ui.py:1414-1420；`?local=1` → `local()`，`?force=1` → 强制）；首页 HTML 注入 `<span id="upd-v">版本</span>`（ui.py:1356）。**不下载、不自动更新**。

### 10.2 desktop.py（Windows 单文件 exe 入口，也可在其它系统运行）

- 单实例：`existing_instance()`（desktop.py:103-109）读 `CFG/desktop.json` 的端口，`is_running(port)`（:87-100）用不走代理的 opener GET `http://127.0.0.1:<port>/api/session`（**不带令牌**），看响应头 `Server` 是否含 `SuperJLU-UI` 或旧名 `JLUToolkitUI`（401 也算）；状态文件丢失时再探测 `DEFAULT_PORT=8765`。已有实例 → 打开 `ui.launch_url(old)`（`/?t=<令牌>`，同一配置目录令牌相同）后退出。
- 启动：`start_server`（:124-142）优先绑定 127.0.0.1:8765，失败用空闲端口；Windows 关闭 `allow_reuse_address`（否则两进程可绑同一端口，:118-121）；后台线程 `serve_forever`；写 `desktop.json {"port","pid"}`；日志 `CFG/desktop.log`（只记不带令牌的地址，:210）。
- 托盘：pystray + Pillow，图标只用 `assets/brand/superjlu.ico`（PyInstaller 下为 `sys._MEIPASS/assets/brand/superjlu.ico`，`resource_path` :148-151），菜单"打开 SuperJLU"（默认）/"退出"；缺 pystray/Pillow/图标 → 前台运行，打印带令牌的地址，Ctrl+C 退出（:230-234）；退出时 shutdown、server_close、删除自己的 desktop.json。
- 令牌：`httpd.RequestHandlerClass.auth_token`；`ui.launch_url(base, token)` = `base + "/?t=" + token`（ui.py:108-110），服务端校验后种 Cookie `superjlu_t` 并 302 回 `/`；API 也接受头 `X-SuperJLU-Token`（ui.py:113-120）。令牌文件 `ui_token`（ui.py 常量 TOKEN_FILE，属 ui.py 范围）。

### 10.3 ui_prefs.py

见 §5.16。作用：把 WebView localStorage 中的 `jlu-*` 偏好落盘，避免端口变化（origin 变化）导致偏好丢失（模块 docstring :1）。写入加锁并原子替换（:43-61）。

## 11. TODO / FIXME / 已知缺陷 / 可疑 bug

| # | 位置 | 问题 | 理由 / 影响 |
|---|---|---|---|
| B1 | jwxt.py:62-63 | `EP_EXAMS = KNOWN["exams_alt"].path`（wdksap.do）、`EP_EXAMS_ALT = KNOWN["exams"].path`（cxxsksap.do），名字与 endpoints 对调 | `fetch_exams`（jwxt.py:1403-1410）配对正确（cxxsksap→requestParamStr/datas.cxxsksap，wdksap→平铺参数/datas.wdksap），属命名陷阱而非功能错误；重写时以"路径+参数形态+datas key"三元组为准 |
| B2 | core.py:27 | `parse_weeks` 先判断 `endswith("单"/"双")` 再 `rstrip("单双周")` | 输入 "1-16单周" 以"周"结尾，odd=False，被解析成 1..16 全部周；只有 "1-16单" 能正确识别单周。CSV 由本程序导出时不含单双字样（`_weeks_to_csv` 只输出区间），但用户手写/第三方 CSV 会踩坑 |
| B3 | core.py:56 | `score_to_point` 数字判定用 `replace(".","",1).isdigit()` | 负数、带空白（"  90"——调用前 load_grades 已 strip，EMAP 路径 `_emap_str` 也 strip）、"90分" 均落入等级查表 → None → 不计入 GPA，静默丢课 |
| B4 | core.py:87 | iCal UID 每次随机 | 同一课表重复导出/订阅会产生重复事件，无法增量更新 |
| B5 | core.py:80-93 | 引用 `TZID=Asia/Shanghai` 但无 VTIMEZONE；SUMMARY/LOCATION/DESCRIPTION 未按 RFC 5545 转义、未折行 | 严格解析器（部分 Outlook/Android 日历）可能拒收或把时间当浮动时间；课程名含逗号/分号会被截断 |
| B6 | core.py:85 | 起止节不在节次表中的课程静默跳过 | 12、13 节或教务自定义节次缺失时课程从日历中消失且无提示 |
| B7 | jwxt.py:664 | HTTPError 分支固定 utf-8 解码 | 若错误页是 GBK 会乱码，影响 `extract_cas_error`/关键字判定（成功分支则用响应 charset） |
| B8 | jwxt.py:1288 | `_post_form` 只有在 code≠200 或正文不以 `{` 开头时才把正文交给登录页判定 | 合理（避免 JSON 中出现"二次认证"等字样误判），记录以便重写保持一致 |
| B9 | jwxt.py:1396-1402 | `fetch_exams` 未给学期时调用 `current_semester()`，若返回 None 仍以 `XNXQDM=""` 请求 | 服务端可能返回全部/空数据，未显式报错 |
| B10 | webvpn.py:114 | `finish_connected` 把整个 jar（含 CAS、iedu cookie）存入站点 `vpn` | 注释称有意为之（供换票），但使 vpn 站点文件包含 CAS 凭据副本；删除/登出时需两处一起清 |
| B11 | des_tpass.py:177,192 | `strToBt` 取 `ord(ch)` 的低 16 位 | JS 版按 UTF-16 码元处理；非 BMP 字符（emoji、生僻字扩展区）在 Python 中是 1 个码点、JS 中是 2 个码元，分块与 `pl`/`ul` 长度都会与浏览器不一致 → 含此类字符的密码无法登录。重写（TS 天然 UTF-16；Rust 需显式 encode_utf16）时应以 JS 行为为准 |
| B12 | des_tpass.py:452-463 | `des()`/`des_encrypt`/`des_decrypt` 硬编码 key `OqxQ1Iea4njSROH/N06Tuw==` | jlu_toolkit 内无调用，死代码；保留会误导读者以为密码有本地 DES 加密存储 |
| B13 | captcha_util.py:300-305 | `_ocr_digits_pillow_simple` 永远返回 None | 空的保留扩展点，未被调用 |
| B14 | captcha_solver.py:130-137 | kNN 平票时取最近邻；`sorted((dist, digit))` 在距离相等时按数字字符排序 | 确定性但偏向小数字；重写需复现同样的排序键才能与测试样本结果一致 |
| B15 | web_login.py:111-112 | `start` 仅在 service 与默认不同才传 service | 仅为兼容测试替身；无功能影响 |
| B16 | web_login.py:148-149 | `TOO_FREQUENT` 时不 reset，但已识别成功的图形码未保存（`_captcha` 仍为旧值/空） | 用户稍后点"重新发送"会重新识别，属预期；但若用户不重发直接 `verify`，会以空 `code` 提交 |
| B17 | sessions.py:298 | `migrate_cas_from_jwxt(c.jar if any(True for _ in c.jar) else None)` | 空 jar 时退回从磁盘迁移；逻辑正确但隐晦 |
| B18 | sessions.py:137-148 | `_write_status` 对非 jwxt 站点直接 `write_text`，无原子替换、无异常捕获 | 并发写（UI 多线程）可能丢失其它站点状态；磁盘错误会向上抛 |
| B19 | campus.py:440 | `probe()` 报告中输出 `vpn_key` 明文 | 密钥本就是公开前端常量，风险低，但重写时可省略 |
| B20 | campus.py:24-28 | 顶层 `from cryptography…` 无保护导入 | pyproject 把 cryptography 列为必需依赖，但 secure_store 设计为"缺 cryptography 退回明文"；campus 被 webvpn/sso/sessions 间接导入，缺 cryptography 时 WebVPN 与 sessions.find_check 均会 ImportError（sessions._campus 捕获 ImportError → 无钩子） |
| B21 | network.py:248 | 恢复前 `time.sleep` 阻塞调用线程 | ≤0.15 s，可接受；记录以便异步重写 |
| B22 | network.py:194 | WinHTTP 首行 `int(first.split()[1])` | HTTP/2 状态行或异常头会抛 ValueError（不在 except 的 OSError/URLError 中），直接冒泡为非 NetworkError |
| B23 | webvpn.py:100-104 | `connect()` 中先判断主机/登录页再判断 code≥400 | 主机为 vpn 但 4xx 时错误文案为"尚未确认登录"，可接受 |
| B24 | meta.py:754 vs endpoints.py:54-58 | `fetch_rxyl_official_gpa` 先试 `%2A` 版（注释"实测 %2A 可用"），而 endpoints 注释说字面量 `*` 为主、`%2A` 为回退 | 两处说法矛盾；`gpa_endpoint.txt` 缓存会让首个成功路径固定下来，影响不大，但重写时应两者都保留 |
| B25 | meta.py:343-345 | `meta._post` 遇到登录页只抛 `LoginError`，不调用 `try_cas_refresh` | 与 `_post_form` 行为不一致：学业/校历/节次请求在教务会话过期而 CAS 仍有效时不会自动续期（enter_emap_app 能续期的情况除外） |
| B26 | meta.py:868-878 | `fetch_plan_courses` 请求 `/jwapp/sys/jwpubapp/...` 却以 xsfacx 应用入口为 Referer，且未先 enter jwpubapp | 依赖调用方先 enter xsfacx；跨应用调用可能 403 |
| B27 | plan.py:432 | `fetch_plan` 中 `best["done"]` 分支：`explore()` 只会产出 `plan`/`trees`，永远不会产出 `done` | 死代码；且若旧缓存里有 done 而无 plan 会 KeyError（`best["plan"]`） |
| B28 | plan.py:246 | `_status` 中 `"已修" in r or "通过" in r and "未" not in r` 依赖 and/or 优先级 | 语义为 `已修 in r or (通过 in r and 未 not in r)`，结果正确但易误读；`r=="1"` 被当作"已修"，若学校用 `1` 表示"在修"会误判（未验证） |
| B29 | rooms.py:478-482 | `_paged` 统一把 pageSize 改为 200，覆盖各方案中的 500 | 方案里的 `pageSize=500` 实际从不生效 |
| B30 | rooms.py:588-589 | 命中即写 profile（即使 rows 为空） | 空结果的方案也会被固化为下次首选 |
| B31 | academic.py:206 | 重算完成后 `summary(self.client_factory())` 新建客户端确认账号未切换 | 合理；但若新客户端会话失效会抛异常 → 状态 unconfirmed（已提交）——不会重复提交，符合"不重放写操作"原则 |
| B32 | exams.py:86-96 | `format_countdown` 对已开始未结束的考试显示"已结束"；`upcoming` 用 end 判断 | 两处判定不一致 |
| B33 | exams.py:48-50 | KSSJMS 无法解析时用 `KSRQ T00:00` 作开始时间 | 倒计时与 iCal（若导出考试）会显示 0 点 |
| B34 | adjust.py:30 | `EP_OVERALL`（全校整体调课）定义但未使用 | 节假日整体调课不会反映到课表 |
| B35 | sync.py:96 | `term = term or client.current_semester()` 若为 None，后续 schedule 抛 JwxtError、calendar 用空学期 | 学期接口失败时整次同步大面积失败 |
| B36 | explore.py:247-248 | `run_explore` 内 import `ui` 获取 first_monday | 核心模块反向依赖 UI 模块（循环/打包风险） |
| B37 | oa.py:508 | `oa.save`/`merge_detail` 直接 `write_text`，非原子 | 与 college.save 的 .tmp→replace 不一致；同步与 UI 读正文并发时可能读到半截 JSON（load 失败回退为空） |
| B38 | oa.py:443 | 翻页去重用 `{x["id"] for x in items}` 每条重建集合 | O(n²)，100 条无碍 |
| B39 | oa.py:42 | `_assert_read_only` 只看路径末段；`attachdownload.jsp` 等不受影响 | 搜索 POST（search_request）不经过该检查 |
| B40 | oa.py:232 | 附件 URL 编码依赖 3 层 Base64 + "whir" 盐 + 76 列换行 | 重写必须逐字节复现换行位置（换行参与外层编码），否则下载链接失效；已知答案向量见 tests/test_notice_real_pages.py:28-35（`test_oa_encoder_matches_server`，注释称与服务端 BASEEncoderAjax.jsp 输出一致） |
| B41 | oa_subscribe.py:143 | `seen` 只追加本次新 id，截断 2000 | 若 OA 第 1 页出现很早的旧通知（取消置顶后再置顶）且已被挤出 seen，会被当作新通知再提醒一次 |
| B42 | oa_subscribe.py:113 | 关键词只匹配标题与单位，不匹配正文 | 与服务端搜索（可命中正文）行为不同 |
| B43 | college.py:470 | 学院缓存按 `(time, id)` 字符串倒序 | 无日期条目（time=""）永远排最后；id 为字符串比较 |
| B44 | college.py:82 | `SOURCES` 在导入时从 catalog 构建，catalog 读失败才用 2 所兜底 | 与 `catalog()` 的兜底结构不同（后者无 parser 字段）——一致性靠测试 |
| B45 | college.py:510-513 | 正文请求失败重试一次时，判断超时用 `getattr(e,"reason",e)` | 仅 Python ≤3.9 中 socket.timeout 不是 TimeoutError 子类、会被多重试一次；pyproject.toml:8 要求 >=3.10，受支持版本上无影响（低优先级，移植提醒） |
| B46 | grade_calculator.py:330-344 | `calculate_selection`、`load_courses` 仓库内无调用方 | 实际计算在前端 JS（ui_page.py:558）；重写时以前端口径为准或统一 |
| B47 | mcp_tools.py:122-124 | MCP 自定义方案只用 `schemes.json` 的 key 集合，忽略 `scheme_rules.json`（base+overrides） | 与 App（ui_page.py:563）结果不同：之后新同步的成绩在 App 中按基础模板自动计入，在 MCP 中不计入 |
| B48 | mcp_tools.py:142-152 vs ui_page.py:558 | MCP 加权分只在有效成绩上求、不排除 ungraded；App 把无效成绩按 0 计入、排除"通过" | 同一方案两端数值可能不同（见 §6.7） |
| B49 | core.py:52 vs grade_calculator.py:38 | "不通过"在 core 中 → 绩点 0 计入；在 parse_score 中无效 | 口径分裂 |
| B50 | grade_calculator.py:305 | `nature_category` 先判"必修"子串 | "非必修"等文案被归为必修 |
| B51 | cli.py:953 | `oa subscribe add` 的 channel 只接受纯数字 `--category`，否则传空（→默认 179577） | CLI 无法订阅学院栏目（API 可以），且非数字的 OA 栏目名被静默替换为默认栏目 |
| B52 | cli.py:241 | `open(x.o,"w").write(...)` 未显式关闭 | CPython 下引用计数即关闭；PyPy 等可能延迟落盘 |
| B53 | update_check.py:39-49 | 版本比较忽略预发布后缀 | `v1.3.5-beta` 与 `1.3.5` 视为相同；API latest 本就不返回 prerelease，影响小 |
| B54 | desktop.py:72-75 | `desktop.json` 非原子写；多实例几乎同时启动时都可能判定"无旧实例" | 两个实例都启动（第二个端口回退为随机端口） |
| B55 | ui_check.py:50 | 使用 `urllib.error.HTTPError` 但只 `import urllib.request` | 依赖 urllib.request 隐式导入 urllib.error，能运行但脆弱 |
| B56 | mcp_server.py:126-129 | `oa_notices` 在 refresh=false 但无缓存文件时会联网登录态请求 OA | 与工具描述"否则读本地"不完全一致 |
| B57 | tests/conftest.py:8-11 | conftest 只隔离 `XDG_CONFIG_HOME`，未全局设置 `JLU_TOOLKIT_NO_KEYRING` | 走 secure_store 的测试在装有 keyring 的开发机上可能读写真实钥匙串条目 `jlu-toolkit/storage-key`（静态推断，未运行验证） |
| B58 | tests/fixtures/grades_demo.csv | 无任何测试或文档引用 | 孤立 fixture |

说明：范围内源码 `TODO|FIXME|XXX|HACK` 标记为 **0 处**（AST/正则扫描，§99.4）；上表全部是阅读中发现的问题或可疑点，按"影响 / 理由"给出，未经运行验证。

## 12. 测试与 fixtures

### 12.1 总览（AST 静态统计，未运行）

- `tests/` 下 73 个 pytest 文件、共 591 个 `test*` 函数；11 个 Node 测试 `js_*_test.js`（`node:vm` 从 `jlu_toolkit/ui_page.py` 中截取前端函数执行；`js_tree_test.js` 由 test_plan.py 调用；`test_academic_ui.py`、`test_campus_service_ui.py`、`test_room_grade_ui.py` 等是调起对应 JS 测试的 Python 包装）。
- `tests/conftest.py`：autouse fixture `_isolated_config` 把 `XDG_CONFIG_HOME` 指向 `tmp_path/xdg`（**所有测试不读写真实配置目录**）；`_ui_token_bypass` 默认把 `ui._token_ok` 替换为恒真，带 marker `real_ui_auth` 的测试（test_ui_token.py）才校验令牌。**注意**：conftest 未全局设置 `JLU_TOOLKIT_NO_KEYRING`，只有部分测试文件自行设置（test_sessions.py:16、test_login_persist.py:18、test_webvpn_route.py:64、test_campus.py:127/139、test_secure_store.py:70）；其余会经 `secure_store` 写加密缓存的测试（如 test_meta 的 sync_all、test_bootstrap、test_academic_policy）在装有 keyring 的机器上**可能读写真实系统钥匙串的 `jlu-toolkit/storage-key`**（静态推断，未运行验证）。
- `test_core.py` 使用相对路径 `examples/grades.csv`、`examples/schedule.csv`（须在仓库根目录运行 pytest）。
- 测试声明的原则（docstring）：不访问学校服务器、只用合成/去标识数据、绝不提交真实学业重算（test_academic_policy.py:1）。

### 12.2 按模块的覆盖（文件 → 测试函数，括号内为测试数）

| 领域 | 测试文件 | 覆盖要点（测试名摘要） |
|---|---|---|
| DES / 登录 | test_jwxt.py(26) | `test_strenc_matches_login10_js_vectors`（**DES 已知答案向量，test_jwxt.py:11-28**）、`encrypt_password_bundle`、周次/教师解析、EMAP 行→Course/Grade（含数值字段强转）、登录页分类（二次认证/密码错误/"用户名或密码错误"无"或"）、用户名规范化（去邮箱后缀）、mock 的密码登录/2FA/微信码（读 cookie `recheck_mobile_error_info`）/验证码下载（拒绝 HTML）、会话保存加载、Termux 下载目录、凭据保存、课表抓取、enter_emap_app（被送回 CAS 时需要 CASTGC）、`_post_form` 403 文案、cookie 摘要 |
| CAS 错误 / 换票 / 持久化 | test_cas_server_error(3)、test_emap_cas_exchange(3)、test_login_persist(12)、test_secure_store(10)、test_secure_store_android(5)、test_sessions(9)、test_ilearn_follows(1)、test_ui_accounts(1) | CAS 错误文案提取；只有 tpasssessionid 也先试换票；记住我字段、保存全部 CAS cookie、经 CAS 续期成功/落到登录页、session_alive 只试一次 CAS、keepalive、加密缓存与明文迁移、离线 keepalive；AES-GCM 往返无明文、旧明文迁移、无 keyring 不保存密码、错误密钥清晰报错、会话状态生命周期、多账号；Android Keystore 后端（模拟 Chaquopy jclass：格式 `JLUK1`、迁移、丢失密钥报错）；会话注册表与加密文件 |
| 验证码 | test_captcha_solver(3)、test_captcha_util(7)、test_captcha_readonly(1)、test_web_login(11) | 模板 ≥100 且每个 12×16；`fixtures/captcha_solve` 8 张样本识别率 ≥0.9；垃圾输入 → None；JPEG 校验（拒 HTML/过小，16×16 band 结构）、多路径保存、ASCII 渲染；只读目录跳过保存；应用内登录：识别失败给重试、重试预算、完整 2FA 流程、密码错误不记住、复用已存密码、不在磁盘留验证码 |
| 网络 / WebVPN / 免登 | test_network(9)、test_webvpn_route(15)、test_manual_connection(7)、test_browser_handoff(9)、test_sso(6)、test_campus(15)、test_campus_vpn_offline(5)、test_connectivity_hint(5)、test_android_direct_network_hint(9)、test_teaching_errors(7) | SSL EOF 逐跳恢复且保留 cookie/重定向；密码/OTP/登出/ticket/外部主机**不重放**；证书错误不降级；非原生平台只重试一次；错误分类与查询串脱敏；**WebVPN 已知答案向量**（test_webvpn_route.py:15-21：`https://cas.jlu.edu.cn/tpass/login` → `https://vpn.jlu.edu.cn/https/48714f71342f7a336d582f7e285737375ccd605402c6dbebb4864756174f/tpass/login`，以及带端口/http 的往返）；只代理 iedu 与 oa、CAS service 参数保持原值、学院站不代理；VPN 会话独立；ticket 只出现在 302 Location；vpn_url 编解码（含旧密钥解码）、各站 check_* 钩子；连通性提示 |
| 教务数据 | test_meta(32)、test_replay(8)、test_plan(12)、test_plan_e2e(3)、test_plan_selected_extras(3)、test_completion_refresh(11)、test_completion_zero(2)、test_academic_policy(9)、test_sweep_nov2(3)、test_ui_explore(11) | 校历/节次解析、官方 GPA 解析（rxylgpacx、ZGCJGPA、拒绝单科成绩行、XM 丢弃）、绩点候选/参数变体、gpa 不可用回退 jw_point、sync 摘要无个人数值、explore 脱敏；离线回放（§12.3）；培养方案树、WCXF=0 回退；学业重算需确认、去重、超时不重提、失败不自动重放；考试 KSSJMS 解析与倒计时 |
| 空教室 | test_rooms(14)、test_room_day(21)、test_rooms_conflict(3)、test_rooms_free_date(2)、test_room_auto_slot(2)、test_login_rooms_ux(7) | 节次参数、周次/星期、元数据解析与方案保存、分页、全天空闲缓存范围/过期/并发隔离、部分分页不能确认"无"、批量限流 |
| 课表 | test_core(4)、test_adjust(15)、test_overlay(18)、test_timetable(7) | `parse_weeks("1-5单")==[1,3,5]`、`score_to_point("85")==3.5`、`("59")==0.0`、`("通过") is None`、examples 成绩学分合计 13、examples 课表 iCal 事件数 32；调停课合并（按 JXBID 匹配、幂等、真实行回归）；个人修改 overlay（v1→v2、按学期、撤销、导入合并、目标缺失报告）；CLI/MCP/iCal/App 同一视图 |
| 成绩计算 | test_grade_calculator(18) | **模板与加权已知答案**（test_grade_calculator.py:26-36：保研 = [高数, 大学英语]、奖学金 = [高数, 军事理论]，加权分 520/6、加权绩点 21.2/6）；导入不覆盖教务成绩；重复课程身份与 overrides；CSV 别名/编码/标题行；Excel 首个可识别 sheet、按实际单元格读取；歧义成绩列拒绝；损坏工作簿；5 MB 上限；`不及格 == 55`（core 与 calculator 一致） |
| 通知 | test_oa(30)、test_oa_subscribe(8)、test_college(10)、test_article(15)、test_notice_real_pages(6)、test_notices_colleges_vpn(10)、test_ui_oa(13) | OA 列表/详情/只读守卫/搜索变体/置顶校验/时间规整/排序；**附件 URL 编码已知答案**（test_notice_real_pages.py:28-35）；订阅 CRUD、首次 seed、提醒不崩溃、HTTP API；学院解析（博达/医院三种）、离站链接丢弃、网络失败保留缓存；正文清洗 |
| 外壳 / UI | test_desktop(11)、test_update_check(14)、test_ui_token(14)、test_prefs_persist(6)、test_ui_check(1)、test_ui_links(7)、test_brand(4)、test_bootstrap(4)、test_android_*（共 27）、test_ui_*、test_mobile_polish、test_more_hidden_entries、test_ux_session_ui 等 | 单实例/端口回退/托盘缺失；版本比较、外部 URL 拒绝、失败静默并缓存、deadline、页面回退解析；令牌持久化与校验；偏好白名单与注入转义；其余为 ui.py/ui_page.py/Android 外壳（不在本清单范围，仅列出） |
| MCP / CLI | test_mcp_tools(12)、test_oa(`test_cli_all_handlers_defined` 等) | 无数据友好提示、默认读 App 数据目录、环境变量覆盖、方案列表、考试倒计时、学业进度、调课、学院通知缓存/刷新、CLI exams/route/adjustments/college |

### 12.3 可直接复用为"录制样本"的数据

| 文件 | 内容 | 可复用性 / 注意 |
|---|---|---|
| `tests/fixtures/replay/replay.json`（5428 B） | 以接口路径为键的 EMAP 响应：`/jwapp/sys/xywccx/modules/xywccx/cxxsjbxx.do`（datas.cxxsjbxx：BYNJDM, PYFADM, XH, XM）、`…/cxscfa.do`（PYFADM, SCLBDM, XH）、`…/cxscfakzkc.do`（6 行：CJ, KCH, KCLBDM_DISPLAY, KCM, KCXZDM(_DISPLAY), KSLXDM_DISPLAY, KZH, PYFADM, RDKCH, SFTG(_DISPLAY), SFXK, TDKCH, WID, XF, XH, XNXQDM(_DISPLAY), XS, ZSCJ）、`/jwapp/sys/xsfacx/modules/pyfacxepg/kzcx.do`（5 行：FKZH, KZH, KZM, PYFADM, WCXF, YQXF）、`…/kzkccx.do`（KCH, KCM）、`/jwapp/sys/cjcx/modules%2Acjcx/rxylgpacx/rxylgpacxcx.do`（BJDM(_DISPLAY), CJDPM, SFFB, WID, XM, XZNJ(_DISPLAY), YXDM(_DISPLAY), ZGCJGPA, ZYDM(_DISPLAY)）；每项 `{"code":"0","datas":{<key>:{"totalSize","pageSize","rows"}}}` | **首选的契约测试样本**（字段名与吉大一致）。test_replay.py 的 docstring 声明"合成、去标识……值虚构"；本次只检查了形状：XH 为 7 个 ASCII 字符、XM 为 9 个 ASCII 字符（不是 8 位学号、也不是中文姓名），未逐值核实，本报告不复制其值 |
| `replay/rooms_meta.json`（470 B） | 空教室元数据缓存：`modules_ok, actions, discovered_do, fields(9), dicts{XXXQDM, JXLDM, JASLXDM}, search[2]{name,caption,xtype,dict,builder}` | 可直接作为 rooms_meta 缓存样本 |
| `replay/rooms_rows.json`（54 KB） | 205 行空教室：`JASDM, JASMC, JXLDM(_DISPLAY), XXXQDM(_DISPLAY), JASLXDM(_DISPLAY), SKZWS(int), KSZWS(int), KXRQ, KXSJ, KXJC` | 分页/过滤/排序测试样本；无个人数据 |
| `fixtures/oa_live_p1.html`（5953 B） | OA 列表第 1 页（11 个 `font14` 条目） | 列表解析样本（test_oa `test_live_page1_fixture`） |
| `fixtures/oa/detail_71711774.html`、`detail_71736581.html` | 真实 OA 通知详情页（2026-11 抓取） | 正文/图片/表格/附件解析与附件 URL 编码样本；为公开通知但含教职工单位/人名，复用前需人工过目 |
| `fixtures/college/csw_xytz.html`、`ccst_xytz.html`、`csw_detail.html`、`jdyy_detail.html`、`jdey_detail.html`、`zrlyyy_detail.html` | 学院/医院公开页面（列表与正文） | 博达/医院解析与正文容器样本 |
| `fixtures/captcha_solve/0000-0007.jpg` + `labels.json` | 8 张 CAS 验证码 + 标签（4 位数字） | 验证码求解器回归集（阈值 ≥90%） |
| `fixtures/sample_captcha.jpg`（1034 B） | 单张验证码 | JPEG 校验与 mock 下载 |
| `fixtures/grades_demo.csv`（397 B） | 表头 `课程名称,课程性质,总成绩,学分,绩点,学年学期` 的合成成绩单 | **没有任何测试或文档引用**（grep 结果为空）；可作为成绩单导入样本 |
| `examples/*.csv`（仓库根，范围外但被 test_core 使用） | 课表/成绩/考试样例 | iCal 事件数、学分合计的已知答案 |
| `jlu_toolkit/data/demo/*` | 演示数据：calendar、completion、exams.csv、grades.csv、official_gpa、periods、schedule.csv | `ui --demo` 种子；可作 UI 快照数据（periods 即 11 节默认时间表） |

已知答案向量汇总（重写的首批单元测试）：DES `strEnc`（test_jwxt.py:11-28）、WebVPN URL（test_webvpn_route.py:15-21）、OA 附件编码（test_notice_real_pages.py:28-35）、模板/加权（test_grade_calculator.py:26-36）、core 绩点/周次（test_core.py）、验证码样本集（captcha_solve）、官方 GPA 回放（test_replay.py `test_official_gpa_replay`）。

## 99. 方法、取舍、改动清单、验证输出、存疑与遗留风险

### 99.1 设计与理由

- **按规格章节组织，而不是按文件**：重写团队要按"接口 / 登录 / 存储 / 模型 / 算法"实现，按章节可直接拆成任务；每条事实都带 `文件:行`，便于回到源码核对。§1 的模块表由 AST 自动生成，保证"每个公开函数至少出现一次"。
- **纯静态 + 机械清单交叉校验**：人工逐文件通读 40 个模块，再用 AST 抽取 URL 字面量、`.do` 路径、写文件位置、公开顶层定义、导入关系，与报告文本做差集（§99.4），作为遗漏检查。
- **测试即规格**：已知答案向量（DES、WebVPN、OA 附件编码、模板加权、验证码样本、官方 GPA 回放）是重写后最先该移植的单元测试，§12 单独汇总。

### 99.2 放弃的备选方案及原因

| 备选 | 放弃原因 |
|---|---|
| 运行 pytest 验证行为 | 会在仓库内生成 `.pytest_cache`/`__pycache__`（违反只读）；且 conftest 未全局禁用 keyring，部分测试可能写系统钥匙串（§12.1） |
| 把仓库复制到 scratchpad 跑已知答案向量 | 向量已写在测试里，静态引用即可；执行仍有导入时副作用（keyring、网络模块）的风险，收益不抵风险 |
| 实测学校接口确认字段 | 任务明确禁止访问学校服务器 |
| 完整梳理 `ui.py`/`ui_page.py` | 不在范围内；只在成绩方案、数据目录、令牌、iCal 下载等核心模型落在其中时引用行号 |
| 用 pydoc/自动 API 文档代替 | 只能给出签名，给不出协议细节（请求头、字段名、错误判定、加密格式） |

### 99.3 改动清单

- **仓库：无任何改动**（只做了 `cat`/`sed`/`grep`/`ls`/`stat`/`git status|log|diff|branch` 等只读操作；AST 脚本只解析源码文本，不导入仓库模块，不产生 `__pycache__`）。仓库里的 `.venv`（本地时间 22:11:19 创建）、`jlu_toolkit/__pycache__` 与 `tests/__pycache__`（22:11:54–22:12:13，cpython-313、pytest-9.2.0 字节码）、`.pytest_cache`（22:13:28）都是**本次会话期间由其它进程生成**的（本会话 22:11:09 开始；整个会话的工具调用记录中没有 uv/pip/pytest/python 导入仓库代码的操作），与 `uv.lock` 的改动时间（22:11:31）吻合，判断为并行会话运行了 `uv sync` + pytest。均被 .gitignore 忽略，本代理未触碰。
- 新建文件全部在 scratchpad：`docs/rewrite/inventory/parts/*.md`（分章节草稿）、`docs/rewrite/inventory/tools/{tests_ast,fixtures_scan,replay_scan,mod_ast,docs}.py`（只读 AST 扫描脚本）、本报告 `docs/rewrite/inventory/core.md`。

### 99.4 真实验证输出

1. 仓库状态（本次会话开始 06:11:18Z 时 `git status --short` 为空；收尾时）：
```
$ git rev-parse --show-toplevel; git status --short
<repo>
 M uv.lock
```
   `uv.lock` 的修改时间是本地 2026-12-07 22:11:31（= 06:11:31Z），即会话开始约 13 秒后；本代理当时正在 `cat -n jwxt.py`，整个会话的工具调用记录中没有任何 `uv`/`pip`/`pytest` 调用。判断为**其它并行会话所改**（diff：`requires-python` 从 `>=3.9` 变为 `>=3.10`，与 pyproject.toml:8 一致，像是重新 `uv lock` 的结果；65 增 748 删）。按"保留其他会话的未提交改动"原则，未触碰。
2. AST 统计：范围内模块 40 个、13 550 行；`tests/` pytest 文件 73 个、`test*` 函数 591 个、Node 测试 11 个；fixture 文件 23 个（含 8 张验证码样本与 labels.json）。
3. 遗漏检查（AST 字面量 vs 报告文本）：URL 主机字面量 13 个，**报告未覆盖 0 个**；`.do` 路径字面量 112 个，按完整路径末段比对有 17 个未直接出现，逐个复核后：12 个以花括号写法覆盖（如 `modules/pyfacxepg/{cxpyfakz,kzkccx,cxfakc,grpyfakccx,pyfakccx}.do`），5 个是 docstring 中的示例占位（`cjcx/xxx.do`、`*.do`、`*cx*.do`），**实际遗漏 0**。公开顶层定义在 §1.2 模块表中全部列出。
4. `TODO|FIXME|XXX|HACK` 标记：范围内 **0 处**。宽泛异常捕获（`except Exception`/`BaseException`/裸 except，AST 统计）：secure_store 9、jwxt 8、explore 8、desktop 5、sync 4、update_check 4、cli 3、college 3、web_login 3，其余 ≤2；范围内 `noqa` 出现 72 处（ui.py 的 13 处不计）。
5. 写文件位置：正则抽取 43 处（`write_text`/`write_bytes`/`os.replace`/`open(…,"w")`），逐处定位目标文件名后与本报告做字符串比对，28 个目标文件名（如 `network-route.json`（webvpn.py:44）、`session_status.json`（jwxt.py:284）、`sessions_status.json`（sessions.py:148）、`storage-key.wrapped`（secure_store.py:172）、`cache_meta.json`、`browser-handoff.json`、`academic_meta.json`、验证码图片、各 probe 报告等）**全部出现在 §4**。
6. 完整性脚本（最终稿上重跑）：报告中 46 个不同的 `§N.M` 引用全部指向存在的标题（首轮发现 1 个悬空的 §4.9，已补写）；350 处 `文件.py:行` 引用的行号均不超过对应文件行数（仅能检查带文件名的引用，裸 `:行` 引用依上下文人工确认）；范围内代码读取的 12 个环境变量键全部出现在报告中。
7. `jlu_toolkit/data/` 9 个条目逐个比对，全部写入 §4.8。

### 99.5 存疑 / 未验证

- **所有学校服务器行为均未实测**：CAS/EMAP/OA/WebVPN/学院站的字段、状态码、重定向、错误文案全部来自代码、注释（如"浏览器实测""2026-10 PC 实测"）与 fixture。尤其：OA 服务端搜索"不带 channelId 才生效"（oa.py:352 注释）、官方 GPA 路径 `*` 与 `%2A` 谁为主（B24 两处注释矛盾）、`GRADE_POINT_FIELDS` 单科绩点字段名（注释"待 explore 确认"）、`plan._status` 中 `"1"` 的含义（B28）。
- 已知答案向量**未运行**，只确认其在测试中存在并与代码路径对应。
- §12.1 关于"部分测试可能写真实系统钥匙串"是静态推断（未运行，未确认具体哪些测试实际触发 keyring 后端）。
- FastMCP 生成的 JSON Schema 细节（如 `Optional[dict]` 的表示）按 Python 类型注解推断，未实际生成。
- 82 个"小"公开函数（多为谓词、路径、格式化辅助，如 `college.is_channel`、`desktop.read_state`、`plan.credit_of`）只在 §1.2 模块表中列名，未逐个描述行为。
- Android/Windows 原生传输（Chaquopy `java` 桥、WinHTTP ctypes）只读了 Python 侧；Java/Kotlin 侧不在范围。
- B45 只在 Python ≤3.9 有影响（3.10 起 socket.timeout 是 TimeoutError 的别名）；pyproject.toml:8 要求 `>=3.10`，所以在受支持版本上实际影响为零，保留仅作移植提醒。

### 99.6 遗留风险（重写时）

1. **DES 字符语义**：Python 版按码点低 16 位，JS 原版按 UTF-16 码元；含非 BMP 字符的密码两边不一致（B11）。TS 天然一致；Rust 要显式 `encode_utf16`。
2. **口径分裂**：同一份成绩在 CLI/MCP/App 三处算出不同加权值（§6.7、B47-B49），重写需先定唯一口径并迁移已保存的方案（`schemes.json` key 格式含 `legacy_key`）。
3. **明文个人数据**：`grades.csv`、`exams.csv`、`schedule.csv`、`imported_grades.json` 明文落盘；只有 official_gpa/completion/plan_courses 加密（§4.5）。iOS/Android 重写应统一放进加密存储。
4. **抓取脆弱**：OA 列表解析依赖 `a.font14`、学院站依赖博达/三种医院模板正则、正文依赖 15 个 CSS 类名；页面改版会静默返回空（`status:"empty"`）。
5. **写操作安全**：唯一写接口 `bysc.do` 的"确认 + 不重放 + 账号校验"约束（§2.11、academic.py）必须原样保留；网络层"密码/OTP/ticket/登出不重放"规则（network.py、tests/test_network.py）同样是安全边界。
6. **反向依赖 ui**：核心模块经 `ui.data_dir()`/`ui.Store` 取数据目录（§1.1），重写时若照搬结构会把 UI 层带进核心。
7. **cryptography 硬依赖**：campus.py 顶层导入（B20），缺包时 WebVPN 与会话钩子整体不可用，与"缺 cryptography 回退明文"的设计相矛盾。
8. **工作区并发改动**：`uv.lock` 在本次只读盘点期间被其它会话修改（§99.4），提交前需由其所有者确认。
