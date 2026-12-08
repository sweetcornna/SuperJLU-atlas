# SuperJLU v1.3.4 UI 层盘点（重写规格用）

> 范围：`jlu_toolkit/ui.py`（1668 行）、`jlu_toolkit/ui_page.py`（1249 行，内嵌整页 HTML/CSS/JS，约 247 KB）、`jlu_toolkit/desktop.py`（246 行）、`jlu_toolkit/overlay.py`（295 行），以及 tests 里与 UI/JS 相关的测试。任务书写的 `desktop.py` 和 `overlay.py` 实际都在 `jlu_toolkit/` 下，仓库根目录没有这两个文件。
> 为了说清接口形状，还浅读了被 UI 直接调用的模块，只看返回字典、错误字段和存储位置，没有深入它们的内部逻辑：`ui_prefs.py`、`ui_check.py`、`web_login.py`、`webvpn.py`、`sessions.py`、`netstatus.py`、`connectivity.py`、`update_check.py`、`academic.py`、`oa_subscribe.py`、`secure_store.py`、`jwxt.py`（会话状态部分）、`sso.py`、`timetable.py`、`core.py`/`exams.py`/`rooms.py` 的数据类；宿主侧读了 `android/app/src/main/java/cn/superjlu/app/MainActivity.java`、`TranscriptChromeClient.java`、`android/app/src/main/python/jlu_android.py`、`packaging/superjlu_exe.py`、`start_local.py` 和 `启动SuperJLU.cmd`。
> 方法：全部是静态阅读。没有运行 pytest 或 node 测试，没有 import `jlu_toolkit`，没有启动服务，也没有访问任何学校服务器或外网。没有修改仓库里的任何文件，只执行过只读命令。会话开始时 `git status --short` 显示 ` M uv.lock`；报告完成时 `git status` 已经为空，HEAD 仍是 `41bf926`，`git stash list` 为空，`git reflog` 只有 clone 一条。这期间 uv.lock 是怎么变回去的不清楚，见第 13 节。
> 行号约定：`ui_page.py:N` 指 Python 源文件的物理行号（JS 都写在 `PAGE = r"""…"""` 里，一行通常就是一个函数）；`ui.py:N` 同理。

## 0. 结论摘要（给重写决策用）

- **架构**：Python 标准库 `ThreadingHTTPServer` 只监听 127.0.0.1，提供一个单页应用加约 50 个 JSON 接口。五端外壳（浏览器、Windows 托盘 exe、Android WebView、CLI `jlu-toolkit ui`、`start_local.py`）共用 `ui.make_handler`。重写成原生应用后，这些 HTTP 接口就是天然的“核心 API 契约”。可以保留成进程内调用，也可以继续用本地 HTTP，第 1 节给出了逐个接口的契约。
- **鉴权**：本机令牌放在 `<config>/ui_token`，浏览器侧用 Cookie `superjlu_t`，原生侧用请求头 `X-SuperJLU-Token`。另外有 Host 白名单、POST 必须带 JSON Content-Type（防 CSRF），SSO 跳转额外带一个进程级 nonce。
- **前端**：一个全局快照 `D`，由 `/api/data` 或各 POST 返回的完整快照覆盖，全部重新渲染（innerHTML 字符串模板）。界面偏好放在 `localStorage` 的 `jlu-*` 键，经 `POST /api/prefs` 同步落盘。空教室的全天数据只缓存在内存里。
- **主要缺陷**（第 6 节有完整清单）：
  1. 课表“双击/双击空白格添加课程”在当前代码里完全失效。合并提交 `02bfb6a` 丢掉了格子的 `data-d/data-p` 属性。
  2. 通知“关键词订阅”的“最近命中”在 UI 路径里从不计算，只有 CLI `watch` 会写入。
  3. 空教室收藏超过约 33-40 个后，服务端偏好不再更新，每次打开页面都会被旧值覆盖回去，造成数据丢失。
  4. 所有 GET 路由没有兜底异常处理。
  5. 加密缓存存在时，`/api/data` 每次要解密 4 次、读 4 次钥匙串或 Keystore。


## 1. 本地 HTTP 服务：路由、JSON 结构、鉴权、并发模型

### 1.1 启动入口与监听

下表五个宿主都调用 `ui.make_handler(store, login=None, token=None)`（ui.py:1178）生成同一个 Handler 类。

| 宿主 | 入口 | 端口 | 线程 |
|---|---|---|---|
| CLI `jlu-toolkit ui` | `cli.py:226` 注册子命令 → `cli.py:942` `ui.serve(port, root, open)` → ui.py:1651 | 默认 8765（`--port` 可改） | 主线程 `serve_forever`，`ThreadingHTTPServer`（标准库默认 `daemon_threads=True`） |
| Windows exe | `packaging/superjlu_exe.py` → `desktop.main()`（desktop.py:198） | 先试 `DEFAULT_PORT=8765`，被占用则改用随机端口（desktop.py:124-142 `start_server`） | 守护线程 `superjlu-ui`（desktop.py:140）；主线程跑 pystray 托盘 |
| 源码一键启动 | `启动SuperJLU.cmd:19` `uv run --extra captcha python start_local.py` → `desktop.start_server` + 打开浏览器 | 同上 | 同上 |
| Android | `android/app/src/main/python/jlu_android.py` `start(files_dir)` | `PREFERRED_PORT=18765`，失败则随机端口 | `httpd.daemon_threads=True`（jlu_android.py:43），守护线程 `jlu-ui`（:44） |
| 自检 | `ui_check.run(rooms, root)` | 随机端口 | 同上 |

- 只绑定 `127.0.0.1`。Host 头白名单 `ALLOWED_HOSTS=("127.0.0.1","localhost")`（ui.py:30），在 `_host_ok`（ui.py:1267）里校验，不匹配返回 `403 forbidden`（text/plain）。
- `BaseHTTPRequestHandler` 没有设置 `protocol_version`，所以走 HTTP/1.0，每个请求一条连接，连接结束即关闭。`server_version="SuperJLU-UI"`；`log_message` 被静音。
- 存储根目录：`ui.data_dir()`（ui.py:54），等于 `jwxt.config_dir()/data`。`config_dir()` 取 `$XDG_CONFIG_HOME/jlu-toolkit`，未设置时为 `~/.config/jlu-toolkit`。Android 端把 `XDG_CONFIG_HOME` 设成 `<filesDir>/config`。
- `desktop.py` 的单实例逻辑：
  - `state_path()` 指向 `config_dir()/desktop.json`，内容 `{"port":…, "pid":…}`。
  - `is_running(port)`（desktop.py:87-100）不带令牌请求 `/api/session`，看响应头 `Server` 是否以 `SERVER_HEADERS=("SuperJLU-UI","JLUToolkitUI")` 开头。被 401 拒绝也算“在运行”（测试 `test_ui_token.py:169 test_desktop_detects_instance_through_401`）。
  - 第二次启动时直接打开 `launch_url(url, token)`，然后退出（desktop.py:198-242）。
  - 日志写到 `config_dir()/desktop.log`。

### 1.2 鉴权（本机令牌）

**令牌**
- 文件 `config_dir()/ui_token`（`TOKEN_FILE`，ui.py:70），由 `load_or_create_token()`（ui.py:87-105）读取或生成。
- 内容必须匹配 `^[A-Za-z0-9_-]{32,128}$`，否则视为损坏，用 `secrets.token_urlsafe(32)` 重新生成。
- 写入方式：先写 tmp，再 `os.replace`，并 `chmod 0600`。令牌在进程之间持久保存。
- `make_handler` 把它挂在 `H.auth_token` 上，Android 通过 `jlu_android.auth_token()` 取得。

**三种通行方式**（`_token_ok`，ui.py:113-121；`_gate`，ui.py:1271-1295）
1. 请求头 `X-SuperJLU-Token: <token>`（`TOKEN_HEADER`，ui.py:69）。原生侧（Android 保活请求、ics 兜底下载）用这种。
2. Cookie `superjlu_t=<token>`（`TOKEN_COOKIE`，ui.py:68）。浏览器和 WebView 用这种。
3. 首次打开时访问 `GET /?t=<token>` 或 `/index.html?t=<token>`。用 `hmac.compare_digest` 比对通过后，回 `302 Location: /`，并带上：
   - `Set-Cookie: superjlu_t=<token>; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000`
   - `Referrer-Policy: no-referrer`
   - `launch_url(base, token)`（ui.py:108）返回 `base + "?t=" + token`。

**放行与拒绝**
- 公开路径 `_PUBLIC_PATHS=("/favicon.svg","/favicon.ico")` 不需要令牌。
- 没带令牌访问页面路径 `/`、`/index.html`：返回 `401` 的 `LOCKED_PAGE`（ui.py:74-80，“请从 SuperJLU 打开界面”）。这个页面不含任何 `<script>`，CSP 为 `default-src 'none'; style-src 'unsafe-inline'`。
- 没带令牌访问其他路径：返回 `401 {"ok":false,"auth_required":true,"error":"未授权的本地请求：请从 SuperJLU 重新打开界面"}`。

**防 CSRF**
- 所有 POST 必须带 `Content-Type`，且值包含 `application/json`，否则返回 `403 forbidden`（ui.py:1467）。
- Cookie 设了 `SameSite=Strict`。

**Android WebView**（`MainActivity.openUi`，MainActivity.java:237-244）
- 用 `CookieManager` 预先写入 `superjlu_t` Cookie（带 HttpOnly）。
- 写入失败时退回到 `?t=` 方式。

**SSO 跳转的额外防护**
- `SSO_NONCE=secrets.token_urlsafe(18)`（ui.py:62），每个进程一个。
- `/api/sso/jump` 要求同时满足：
  - 带令牌；
  - `n=SSO_NONCE`；
  - `Sec-Fetch-Site` 头为 `same-origin`、`none` 或不存在（ui.py:1193-1265）。
- 测试 `test_ui_token.py:95 test_sso_ticket_not_reachable_without_token` 覆盖了攻击链“不带令牌取 nonce，再拿 CAS ST”。

**所有响应的公共头**（`_send`，ui.py:1297）
- `Cache-Control: no-store`
- `X-Content-Type-Options: nosniff`
- 例外：`/api/oa/webvpn` 和 `_sso_jump` 的 302 是直接调 `send_response` 发出的，不带这两个头。

**页面本身**（ui.py:1352-1359）
- CSP：`default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'`。
- 服务端注入两处内容：
  - 把当前版本号写进 `<span id="upd-v">`；
  - 在首帧主题脚本前插入 `ui_prefs.inline_script(store.root)`，即 `<script>window.__PREFS={…};</script>`，其中 `<`、`>`、`&` 被转义成 `\u003c` 这类形式。

**请求体上限**（`_body`，ui.py:1311-1316）
- `/api/grades/import` 为 7,500,000 字节，其他接口为 1,000,000 字节。超出时抛 `ValueError("请求过大")`，返回 400。
- 请求体为空时按 `{}` 处理。

### 1.3 并发与线程模型（含锁）

| 共享对象 | 位置 | 保护方式 | 说明 |
|---|---|---|---|
| `Store.lock` | ui.py:127 | `threading.Lock` | 只包住本地写：`overlay_action`(220)、`import_grades`(320)、`save_scheme`(348)、`delete_scheme`(367)、`save_settings`(378/387)、成绩刷新写 csv(511)。**`refresh_from_jwxt`/`sync.sync_all` 写 CSV 和缓存时不持锁**（ui.py:486-496）。 |
| `Store.room_day_lock` | ui.py:129 | 非阻塞 `acquire(blocking=False)` | 同一时间只允许一个“全天空闲”批次；拿不到锁时抛 `ValueError("全天空闲正在加载，请稍后重试")`。 |
| `Store.room_day_cache` / `room_day_warm` | ui.py:130-131 | 在 `room_day_lock` 内读写 | 只在内存；TTL 300 s，最多 36 条；预热（`enter_emap_app`）TTL 60 s，按会话作用域 `sha256(route+jar)` 隔离（`_room_session_scope`，ui.py:649）。 |
| 全天空闲并发 | ui.py:722 | `ThreadPoolExecutor(max_workers=min(4,n), thread_name_prefix="room-day")` | 每个 worker 用 `_room_query_client`（ui.py:634）拷贝一份 cookie jar，互不共享可变网络状态（测试 `test_room_day.py:291`）。 |
| `_img_cache` | ui.py:804 | **无锁**模块全局 dict | 超过 48 条时整表清空（见第 6 节）。 |
| `login` / `vpn_login` | ui.py:1180-1181 | 由 `web_login.LoginFlow` 内部的锁保护，锁在网络请求和验证码识别期间一直持有 | 进程内单例，只有一个登录流程。也就是说同一时间只有一个用户、一个流程；并发的第二个请求会阻塞，直到前一个完成。 |
| `academic_job = Recalculator(store, _client)` | ui.py:1183；academic.py:137-215 | `Recalculator.lock` | 用守护线程 `academic-recalculation` 执行“重新计算学业完成情况”（POST `bysc.do` 后轮询 `byscjd.do`，最多 120 s）。忙碌时 `/api/academic/refresh` 返回 409。 |
| `ui_prefs._lock` | ui_prefs.py:16 | `Lock` | 先写 tmp 再 `os.replace`，是原子写。 |
| `sso._status_lock` | sso.py | `Lock` | 保护 `config_dir()/browser-handoff.json` 的读写。 |
| `connectivity.check_all` | connectivity.py:64 | `ThreadPoolExecutor(max_workers=len(TARGETS))` | 并发探测 cas、jwxt、oa、vpn 四个目标。 |

- **没有服务端互斥的长任务**：`/api/refresh`、`/api/grades/refresh`、`/api/oa/refresh`、`/api/network/check`、`/api/network/vpn`。只靠前端的布尔标志去重（`bootRefreshing`、`gradeSyncing`、按钮 disabled）。
- **请求阻塞**：每个请求在自己的线程里同步执行网络 I/O，没有超时预算。只有 `/api/update` 由前端用 `AbortController` 设了 25 s（ui_page.py:1200）。
- **后台线程**：除了 Recalculator，服务端没有定时任务。订阅检查、保活都由外部触发：CLI `watch`，或 Android 每 15 分钟一次的 `/api/session/keepalive`。


### 1.4 GET 路由（do_GET，ui.py:1346-1462）

先过 `_gate`。随后 `_oa_sub("GET")`（ui.py:1350）优先处理订阅接口。路径匹配时会先去掉查询串（`self.path.split("?")[0]`）。

| 路径 | 行 | 查询参数 | 响应（200 时） | 失败 | 前端调用处 |
|---|---|---|---|---|---|
| `/`、`/index.html` | 1352 | `t`（只在 `_gate` 里用于换 Cookie） | `text/html` 整页 `PAGE`，已注入版本号和 `window.__PREFS` | 401 锁定页 | — |
| `/favicon.svg`、`/favicon.ico` | 1360 | — | 读包内 `jlu_toolkit/data/favicon.*`，类型为 `image/svg+xml` 或 `image/x-icon` | — | `<link rel=icon>` |
| `/api/prefs` | 1365 | — | `{ok:true, prefs:{"jlu-…":"…"}}` | — | 页面不调用，首帧靠注入的 `__PREFS` |
| `/api/sessions` | 1368 | — | `sessions.all_status()`，即 `{ok, sites:[{id,name,host,auth,vpn,captcha,state,checked_at,needs_login,optional_login,message,has_check,external_browser}]}`；`id ∈ {jwxt,pay,xsxk,ilearn,vpn,lib,cas}` | — | ui_page.py:1154 `loadSessions` |
| `/api/session` | 1371 | — | `{...jwxt.session_status(), ...cache_info(store)}`。前者为 `{state:"ok"/"expired"/"missing"/"unknown", logged_in, needs_login, session_expired, message, checked_at, saved_at, storage}`（jwxt.py:293-325，读 `config_dir/session_status.json`）；后者为 `{offline, cached_at, needs_bootstrap, bootstrapped}`（ui.py:470-483） | — | 727 `load()`；1224 `lgPost` 用来探测后端是否还活着 |
| `/api/network/state` | 1374 | — | `webvpn.state()`，即 `{ok, mode:"direct"/"webvpn", vpn:<sessions.status("vpn")>, last_connection:{route, checked_at}, note}` | — | 1165 `loadNetworkState` |
| `/api/network/device` | 1377 | — | `{ok:true, platform, transport, validated, captive_portal, direct_hint}`。Android 端通过 Java `cn.superjlu.app.NetworkStatus.current()` 取得 `"transport\|1\|0"`；桌面端为 unknown，hint 为空 | — | 1164 `loadDeviceNet` |
| `/api/oa/webvpn` | 1382 | — | 302 到固定的 `https://vpn.jlu.edu.cn/`，不转发 Cookie | — | 373 `#oa-src` 链接 |
| `/api/oa/notices` | 1392 | `category`、`keyword`、`limit`（1-500） | `oa_notices_api`（ui.py:932-975）返回 `{ok, channel, channel_name, count, fetched_at, items:[{id,title,time,dept,top,url}]}`。学院频道另加 `source:"college", status, hint, source_url` | `ValueError` → 400 | 1138 `loadOA` |
| `/api/oa/channels` | 1394 | — | `oa_channels_api`（ui.py:895-908）返回 `{ok, channels:[{id,name,kind:"oa"/"college"/"link"}], prefs, filtered}` | — | 1138 |
| `/api/oa/catalog` | 1396 | — | `oa_catalog_api`（ui.py:911）返回 `{ok, catalog:{categories:[{id,name,colleges:[{id,name,scrape,cols}]}]}}` | — | 1118、1131 |
| `/api/oa/prefs` | 1398 | — | `oa_prefs_api`（ui.py:916）返回 `{ok, prefs}` | — | 页面不调用 GET，只用 POST |
| `/api/oa/img` | 1400 | `u`：图片原始 URL | 原始图片字节，类型按魔数识别（PNG、JPEG、GIF、BMP、WEBP）；`notice_img` 在 ui.py:814-839 | 主机不允许时 `ValueError` → 400 JSON；取图失败 → 502 空体，并写 `notice_detail.log` | 由 `_proxy_imgs`（ui.py:842）把正文里的 `<img src>` 改写成 `/api/oa/img?u=` |
| `/api/oa/notice` | 1409 | `id` | `{ok:true, item:{id,title,time,dept,top,url,text,html,attachments:[{name,url}]}, detail_error?}`（`oa_notice_api`，ui.py:1004-1069；缺正文或 `dv<DETAIL_VERSION` 时去拉取） | 404 `{ok:false,error:"本地没有这条通知"}` | 1143 `openOA` |
| `/api/update` | 1414 | `local=1` 或 `force=1` | `local=1` 时返回 `update_check.local()`，即 `{ok,current,has_update:false}`，不联网；否则返回 `check(force)`，即 `{ok,current,latest,has_update,url,unavailable?,reason?,checked_at,cached?}` | — | 1200、1205、1206 |
| `/api/links` | 1421 | — | `campus_links_api()`（ui.py:1122-1175）返回 `{ok, links:[{id,name,icon,url,purpose,login,campus_only,vpn_url}], source, dropped, warning?}`。SSO 可用的条目再加 `sso_url` 和 `handoff`（`sso.last_status`）；`vpn` 条目加 `vpn_help_url`；有 `vpn_url` 且在 `BROWSER_TARGETS` 中的加 `vpn_sso_url`。顶层加 `route` | — | 1183 `loadLinks` |
| `/api/sso/jump` | 1434 | `id`、`n`、`route=direct/webvpn`、`stage=start/target/setup` | 302 到 `sso.issue_ticket` 的结果，或到目标 URL；带 `Referrer-Policy: no-referrer`。`stage=setup` 返回“浏览器 VPN 登录说明”HTML 页 | nonce 错误或 Sec-Fetch-Site 不对 → 403；站点未知 → 404；参数错误 → 400；`BrowserJumpError` → 409 “暂未完成免登”HTML；目标不是 jlu 域名 → 502 | 校园入口的 `<a href>` |
| `/api/login/accounts` | 1436 | — | `{ok:true, accounts:[{username,…}]}`，绝不返回密码 | — | （页面用 `/api/login`） |
| `/api/login` | 1438 | — | `{ok:true, saved_username, accounts, session:<jwxt.session_status()>}` | — | 1223 `openLogin` |
| `/api/academic/recalculate` | 1442 | — | `{ok:true, state:"idle"/"submitting"/"running"/"syncing"/"success"/"failed"/"unconfirmed", message, progress}` | — | 675 轮询 |
| `/api/data` | 1444 | `grade_source=jwxt/import` | 整份快照 `Store.snapshot(source)`，结构见 1.7 | **未捕获异常**（第 6 节） | 675、678、726、727 |
| `/api/schedule/overlay` | 1448 | — | 附件 `superjlu-schedule-edits.json`（`Content-Disposition: attachment`），内容为 `{"version":2,"terms":{term:[ops]}}` | — | 392 `#kb-export` 和 763（Android 用 fetch 读取文本） |
| `/api/grades/colleges` | 1452 | — | `{ok:true, links:[{name,url}]}`，来源是 `jlu_toolkit/data/grade_colleges.json`（4 个学院），经 `_link_ok` 过滤 | — | 796 |
| `/api/ics` | 1455 | — | `text/calendar` 附件 `jlu-schedule.ics`，由 `core.to_ics(store.courses(), first_monday, periods)` 生成，每节课设课前 15 分钟提醒 | 400 `{error:"缺少开学日期：请先刷新（自动读取校历）或在设置里手动填写"}` | 395 `#ics`；Android 的 `DownloadListener` 拦截 |
| `/api/oa/subscriptions` | 1350→1318 | `limit`（默认 20） | `{ok, rules:[{id,keywords,depts,channel,created}], matches:[…]}`（oa_subscribe.py:239-260） | 400 | 718、723 `loadSubs` |
| 其他 | 1462 | — | 404 `not found`（text/plain） | | |

### 1.5 POST 路由（do_POST，ui.py:1464-1630）

前置条件依次为：`_gate`；`Content-Type` 必须包含 `application/json`；`_oa_sub("POST")`。

**路径匹配**用的是 `self.path ==`，即包含查询串的完整路径。所以 `POST /api/data?x` 这类带查询串的请求会落到 404。

**统一错误映射**（ui.py:1612-1630）
- `jwxt.NetworkError` → 502 `{ok:false, error:<teaching_error 简短文案>, error_kind, connection_action, network_error:true, can_connect_vpn, ...cache_info}`
- `jwxt.SessionExpiredError` → 401 `{ok:false, error, session_expired:true, site}`
- `jwxt.JwxtError`（含 `LoginError`）→ 400 `{ok:false, error, connection_action}`
- `ValueError` → 400 `{ok:false, error}`
- 其他异常 → 500 `{ok:false, error:"出了点问题，请稍后再试；如果一直这样，请重新打开 SuperJLU"}`，同时用 `logging.getLogger("superjlu.desktop").exception` 记录

`teaching_error(path, e)`（ui.py:42-51）按 `TEACHING_ACTIONS`（ui.py:32-39）把路径映射成动作名，返回三种文案之一：
- 证书错误：“安全连接验证失败，请检查设备时间和网络后重试。”
- `LoginError`：“请在「更多 → 登录」选择当前网络对应的方式，登录后重试。”
- 其他：“{动作}失败，请检查网络或在「更多 → 登录」切换登录方式后重试。”

`TEACHING_ACTIONS` 中的路径与动作：
- `/api/rooms` → 空教室查询
- `/api/rooms/campuses` → 校区加载
- `/api/rooms/day-period`、`/api/rooms/day` → 全天空闲加载
- `/api/rooms/buildings` → 教学楼加载
- `/api/rooms/types` → 教室类型加载
- `/api/rooms/fields` → 查询条件加载
- `/api/grades/refresh` → 成绩同步
- `/api/refresh` → 教务同步
- `/api/session/keepalive` → 会话检查

**返回快照的分支**：`/api/schemes`、`/api/schemes/delete`、`/api/settings` 不在分支里自己 return，而是执行到 ui.py:1611，统一返回 `{ok:true, ...store.snapshot(body.grade_source||"jwxt")}`。

| 路径 | 行 | 请求体 | 响应 | 特殊错误 | 前端调用处 |
|---|---|---|---|---|---|
| `/api/prefs` | 1473 | `{set:{"jlu-x":"v"或null}, remove:["jlu-x"]}` | `{ok:true, prefs}` | 非法键或值被静默丢弃（ui_prefs.py:24-33） | 12（`Storage.prototype.setItem` 补丁，keepalive fetch） |
| `/api/sessions/check` | 1476 | `{site:"jwxt"/"vpn"}`（默认 jwxt） | `{ok:true, site:<sessions.check(sid)>}` | 其他 site 返回 400：“仅支持验证应用内教务或 WebVPN；…” | 1185 `#links-check` |
| `/api/schemes` | 1482 | `{name, include:[key], base:"postgraduate"/"scholarship"/"comprehensive", grade_source}` | 快照 | 名称为空、保留名（`__postgraduate__`、`__scholarship__`、`__all__`）、base 非法时返回 400（`save_scheme`，ui.py:337-364） | 788 |
| `/api/grades/import` | 1485 | `{filename, data:<纯 base64>}`（前端读 dataURL 后去掉前缀；服务端 `base64.b64decode(validate=True)`）；解码后不超过 `calc.MAX_UPLOAD_BYTES`（5 MB）；`calc.courses_from_bytes(filename, data)` 按扩展名解析 .xlsx、.xls、.csv；写入 `imported_grades.json`（ui.py:307-322） | `{ok:true, ...snapshot("import")}` | 400，附中文原因 | 813 |
| `/api/grades/source` | 1488 | `{grade_source:"import"/"jwxt"}` | `{ok:true, ...snapshot(source)}` | — | 825 |
| `/api/grades/refresh` | 1491 | `{auto:bool}` | `{ok:true, grade_result:{ok,count,skipped?}, ...snapshot()}`；`auto` 为真且 grades.csv 未满 600 s（`GRADE_AUTO_SYNC_INTERVAL`，ui.py:499）时跳过 | 网络错误 502；没有会话时 400 | 729 |
| `/api/schemes/delete` | 1494 | `{name, grade_source}` | 快照 | — | 789 |
| `/api/schedule/overlay` | 1496 | `{action, …}`，见 1.8 | `{ok:true, ...store._schedule_snapshot()}`（只含课表的 8 个键） | 400，附中文原因 | 526 `kbPost` |
| `/api/settings` | 1499 | `{first_monday?:"YYYY-MM-DD"/"", apply_adjustments?:bool, grade_help_seen?:bool}` | 快照 | 日期不是周一时返回 400 | 756、802、827、829 |
| `/api/rooms` | 1501 | 见 1.9 | `{ok:true, mode, date, week, weeks, weekday, periods:[s,e], total, hidden_special, rooms:[Room]}` | “请选择校区”等返回 400；网络 502 | 1082 |
| `/api/rooms/day` | 1503 | `{…查询条件, mode:"date", date, day_periods:[1..12]}`（1-4 个），或 `day_ranges:[[1,2],…]`（1-4 对） | `{ok:true, date, records:[{date,complete:true,fetched_at,rooms,period/range,cached}], partial?, failed_period?, failed_periods?, error?, connection_action?, session_expired?}` | 400：“请先查询空教室，再加载全天空闲”、“全天空闲正在加载，请稍后重试” | 1058 |
| `/api/rooms/day-period` | 1505 | 单节次版本 | 同上（单条） | | **页面不调用** |
| `/api/network/check` | 1507 | `{}` | `connectivity.check_all()`（connectivity.py:63-78），即 `{ok, checked_at, python, tls_library, services:[{id,name,host,port,reachable,authentication_checked,http_status,final_host,transport,error_kind,error,milliseconds}], note, hint?, pattern?, device_hint?}` | — | 1169 |
| `/api/network/vpn` | 1510 | `{}` | `webvpn.connect()`，即 `{...state(), jwxt_ready, warning}` | 400、502 | 1232 `#lg-vpn-continue` |
| `/api/network/direct` | 1513 | `{}` | 设置 `set_mode("direct")` 后返回 `webvpn.state()` | | **页面不调用**（直连登录成功后，`direct_login_flow` 会自己切换线路） |
| `/api/rooms/buildings` | 1517 | `{campus}` | `{ok:true, buildings:[…]}`，经 `_cached`（ui.py:756）**永久**缓存在 `buildings2_<campus>.json`（无 TTL、UI 无清除入口） | | 863 |
| `/api/rooms/types` | 1519 | `{}` | `{ok:true, types:[…]}`，缓存在 `room_types.json` | | 873 |
| `/api/rooms/fields` | 1521 | `{}` | `{ok:true, fields:[{name,caption,xtype}]}`，缓存在 `room_fields2.json` | | 873 |
| `/api/rooms/campuses` | 1523 | `{}` | `{ok:true, campuses:[…]}`，缓存在 `campuses.json`；无会话时返回内置 `CAMPUSES`（ui.py:531-533） | | **页面不调用**（页面写死了 `CAMPUSES`；`ui_check` 会调用） |
| `/api/login/start` | 1525 | `{username, password, remember}`（`remember` 默认 true；password 为空表示使用已保存的密码） | `{ok:true, step:"success", …}` 或 `{ok:true, step:"need_second_factor"}` | `NetworkError` → 502 `{ok:false, error:<附直连提示>, network:true, vpn_hint:true, vpn_url}`；密码错误等为 `ValueError` → 400 | 1226 |
| `/api/login/send_code` | 1540 | `{}` | `{ok:true, step:"code_sent"}` 或 `{ok:true, step:"need_second_factor", retry:true, error}`（自动识别图形验证码） | “发送太频繁，请稍后再试”、“二次认证会话已失效，请重新输入账号密码” | 1228 |
| `/api/login/verify` | 1542 | `{wechat_code}` | 成功时返回 `{ok:true, step:"success", mode:"direct", jwxt_ready:true}`；验证码错误返回 `{step:"code_sent", error:"微信验证码不正确或已过期"}` | | 1230 |
| `/api/login/cancel` | 1544 | `{}` | `{ok:true, step:"idle"}` | | 1232、1234 |
| `/api/vpn/login/start`、`send_code`、`verify`、`cancel` | 1546-1554 | 同上 | 同上（走 `webvpn.login_flow()`） | | 1226-1234（前缀按 `LG.target` 切换） |
| `/api/oa/prefs` | 1538 | `{apply_home:true, home_college}`，或 `{enabled:[id], order:[id], onboarded:true, home_college}` | `{ok, prefs, channels}`（`oa_prefs_save_api`，ui.py:921-929） | | 1116、1129、1137 |
| `/api/oa/refresh` | 1555 | `{category}` | `oa_refresh_api`（ui.py:1072-1086）返回 `{ok, …}`（`oa.REFRESH_LIMIT`/`REFRESH_MAX_PAGES`） | `NetworkError` → 502 `{ok:false, error, offline:true, error_kind, campus_required:false, browser_vpn_supported:true, app_vpn_supported}`；`LoginError` → 400 `{login_needed:true}` | 1150 |
| `/api/session/keepalive` | 1575 | `{}` | `{ok, alive, refreshed_via_cas, session, ...cache_info}`；会话过期时抛 `SessionExpiredError`，返回 401 | | **只有 Android 原生**调用（MainActivity.java，每 15 分钟） |
| `/api/academic/refresh` | 1581 | `{}` | 执行 `academic.Sync(force=True).completion()` 和 `.curriculum()` 后返回 `{ok:true, ...snapshot()}` | 重算进行中返回 409：“教务正在重新计算，请完成后再更新” | 678 |
| `/api/academic/recalculate` | 1590 | `{confirmed:true}`（必须是布尔 true） | `{ok:true, ...job}` | 未确认时返回 400 | 677 |
| `/api/refresh` | 1592 | `{force_academic:bool}` | `{ok:true, result:<sync_all 摘要>, ...snapshot()}`；完成后写 `bootstrap_done` | `LoginError` → 401 `{ok:false, error, session_expired:true, site, result:<部分结果>, ...snapshot()}` | 726 `fullRefresh` |
| `/api/oa/subscriptions` | 1469→1318 | `{keywords:[…]/"…", depts, channel}` | 201 `{ok:true, rule:{id,keywords,depts,channel,created}}` | 400；规则上限 100 | 718 `#sub-add` |

### 1.6 DELETE 路由（do_DELETE，ui.py:1334-1344）

| 路径 | 响应 | 前端调用处 |
|---|---|---|
| `/api/login/accounts/<url 编码的用户名>` | `{ok, accounts}`；用户不存在时返回 404 | 1219 `lgAcc`（先 `confirm()`） |
| `/api/oa/subscriptions/<id>` | `{ok:true, removed:id}`；不存在时返回 404 `{ok:false, error:"规则不存在：<id>"}` | 724（两次点击确认） |
| 其他 | 404 | |


### 1.7 `/api/data` 快照结构（`Store.snapshot(source)`，ui.py:409-446）

前端的全局变量 `D` 就是这个对象。几乎所有写操作返回的也是它（或它的子集），重写时可以当作“视图模型”契约。

**课表部分**（`_schedule_snapshot`，ui.py:396-407）

| 键 | 类型 | 含义 |
|---|---|---|
| `courses` | `[row]` | 由 `timetable.view(root)["rows"]` 得到（timetable.py:101）。每行包含 `Course` 的全部字段：`name, teacher, location, weekday, start, end, weeks[], jxbid, kch, adj, istk`（core.py:10-15），另加 `key`（`name\|weekday\|start-end`）、`src`（`official`、`edited`、`custom`、`cancelled`）、`oid`，以及可能出现的 `hint`（timetable.py:79/81 的两种调停课提示） |
| `schedule_issues` | `[{id, kind:"missing"/"changed"/"invalid", …}]` | `overlay.apply_overlay` 产生的提示 |
| `schedule_ops` | `[op]` | 当前学期的修改列表 |
| `schedule_adjust` | `{enabled, count, applied, cancelled, fetched_at}` | `adjustments_info`（ui.py:183-194） |
| `schedule_edits` | int | 修改条数 |
| `schedule_term` | str | 当前学期 |
| `schedule_other_terms` | int | 其他学期的修改条数 |
| `schedule_can_undo_reset` | bool | 撤销文件存在且属于本学期 |

**成绩、考试、方案**

| 键 | 类型 | 含义 |
|---|---|---|
| `grades` | `[record]` | `grade_records(source)`（ui.py:267-305）。每条 = `Grade` 字段 `{name, credit, score, term, jw_point, nature}`，另加：<br>`key`：JSON 串 `[term,name,nature,ordinal]`<br>`legacy_key`：`term\|name`<br>`nature`：取不到时为“未标注”；能按 `plan_courses.json` 唯一推断时用推断值<br>`numeric_score`、`score_valid`<br>`ungraded`：成绩为“通过”且不是导入数据<br>`point`<br>`point_source`：`reported`、`missing`、`estimated`<br>`required`<br>`builtin:{postgraduate, scholarship, comprehensive}` |
| `grade_source` | `"jwxt"/"import"` | 成绩来源 |
| `has_imported_grades` | bool | |
| `grade_filename` | str 或 null | |
| `grade_notes` | `[str]` | 导入时的提示 |
| `exams` | `[Exam]` | `{name, start:"YYYY-MM-DDTHH:MM"或"", end, location, seat, kind, term}`（exams.py:14-24）。用 `ex.upcoming(…, 1970-01-01)` 排序：有时间的在前按开始时间排，待定的在后 |
| `schemes` | `{name:[key]}` | `schemes.json` |
| `scheme_rules` | `{name:{base, overrides:{key:bool}}}` | `scheme_rules.json` |

**设置与日历**

| 键 | 类型 | 含义 |
|---|---|---|
| `settings` | `{first_monday?, apply_adjustments?, grade_help_seen?}` | `settings.json` |
| `calendar` | `{first_monday, term, total_weeks, …}` | `calendar.json` |
| `periods` | `{节次:[开始,结束]}` 或空 | `periods.json` |
| `first_monday`、`first_monday_source` | str 或 null；`"manual"/"calendar"/null` | 手动设置优先 |

**学业**

| 键 | 类型 | 含义 |
|---|---|---|
| `official_gpa` | 对象或 null | 加密缓存 `official_gpa.json` |
| `academic_meta` | `academic.state(root)`，去掉 `owner` | `academic_meta.json` |
| `completion`、`plan_courses` | 对象或 null | 加密缓存 |
| `gpa_all` | `core.gpa(grades)` | |

**元信息**

| 键 | 类型 | 含义 |
|---|---|---|
| `updated` | ISO 时间（精确到分钟）或 null | 三个 CSV 中最大的 mtime |
| `offline`、`cached_at`、`needs_bootstrap`、`bootstrapped` | | 来自 `cache_info`（ui.py:470-483） |

### 1.8 课表修改（overlay）协议：`POST /api/schedule/overlay`

**存储**
- 文件 `<data>/schedule_overlay.json`（明文，缩进 1）。v2 结构为 `{"version":2, "terms":{"<学期>":[op…]}}`（overlay.py:30 `VERSION=2`）。
- v1 结构 `{ops:[…]}` 由 `normalize`（overlay.py:171-186）迁移到当前学期。无法识别的文件报错“这不是 SuperJLU 课表修改备份文件”。

**op 结构**
- 公共字段：`id` 为 8 位十六进制，由 `secrets.token_hex(4)` 生成。
- `{"id","op":"add","course":{name,teacher,location,weekday,start,end,weeks}}`
- `{"id","op":"hide","target":"name|wd|s-e","weeks":[…]或null,"base":{weeks,location,teacher},"jxbid"?,"quiet"?}`。`weeks:null` 表示整门课。
- `{"id","op":"edit", …与 hide 相同, "set":{可编辑字段}}`。可编辑字段 `EDITABLE=("name","teacher","location","weekday","start","end")`（overlay.py:32）。

**请求体按 action 区分**（`Store.overlay_action`，ui.py:217-254，全程持有 `Store.lock`）

| action | 其他字段 | 行为 |
|---|---|---|
| `add` | `course:{name,teacher,location,weekday,start,end,weeks[]}` | `_course` 校验（overlay.py:48-63）：<br>课程名 1-60 字，否则“课程名不能为空”<br>星期 1-7，节次 `1≤s≤e≤20`，否则“星期或节次超出范围”<br>周次 1-30 且至少一周，否则“请至少选择一周”<br>教师不超过 40 字；地点不超过 60 字，为空时默认“待定” |
| `hide` | `target`、`jxbid`、`weeks[]` | 目标必须在当前“教务+调课”课表中，否则报“找不到要修改的课程，请刷新后重试”（`make_op`，overlay.py:219-234） |
| `edit` | `target`、`jxbid`、`weeks[]`、`set{}` | `_patch` 只保留真正变化的字段，否则报“没有要修改的内容” |
| `update` | `id`、`course` 或 `set` | add 类换课程内容，edit 类换改法；其他报“这条修改不能这样改”（overlay.py:249-263） |
| `remove` | `id` | 删除这条修改 |
| `ack` | `id` | “我知道了”：目标还在时以当前教务为准更新 `base`；找不到时设 `quiet:true`（overlay.py:266-276） |
| `detach` | `id` | 未生效的 edit 转成自定义课（add）；hide 直接去掉（overlay.py:282-295） |
| `reset` | — | 本学期修改清空；原列表写入 `schedule_overlay.undo.json` `{term, ops}` 供撤销 |
| `undo_reset` | — | 撤销文件属于本学期时，把旧 ops 加回列表前面；否则报“没有可以撤销的恢复操作” |
| `import` | `doc` | `normalize` 后执行 `merge_import`：备份里有的学期整体替换，其他学期保留 |
| 其他 | | 报“未知的课表修改操作” |

- 除 reset 外，任何成功的操作都会删除撤销文件（ui.py:253-254）。

**合成规则**（`apply_overlay`，overlay.py:70-114；`timetable.build`）
1. 先在教务课表上合并调停课（`adjust.merge`，需开启 `settings.apply_adjustments`，默认开）。停课行标为 `src:"cancelled"` 并灰显。
2. 再按顺序叠加 ops。匹配时优先用 `jxbid`（同时要求星期、节次一致），否则用 `target` 键（`_match`）。
3. 问题提示：
   - `missing`：“教务课表里已找不到这门课（可能调课或取消了），这条修改暂未生效”。带 `quiet` 时不提示。
   - `changed`：“你修改之后教务又更新了这门课，请核对一下”（`base` 与当前教务不一致时）。
   - `invalid`：“这条修改的数据已损坏，已跳过”。
4. `cancelled` 行不能作为修改目标（测试 `test_timetable.py:59`）。

### 1.9 空教室查询协议（`build_room_query`，ui.py:551-581；`rooms_api`，584-603）

**请求体**
- `campus`：必填，“01”到“06”，否则报“请选择校区”。
- `mode`：`date`（默认）或 `week`。
- `date`：`YYYY-MM-DD`，默认今天。
- `periods`：`"a-b"`，默认 `"1-2"`。
- `building`、`kind`、`seat_min`、`seat_max`、`exam_min`、`exam_max`（int，0 表示不限）。
- `weeks`：week 模式必填，“如 6 或 6-8”。
- `weekday`：week 模式为 1-7。
- `extra`：`{字段名: 值}`。
- `hide_special`：bool，隐藏特殊教室。

**处理**
- 学期取 `calendar.term`。周次和星期由 `rooms.week_and_weekday(date, first_monday)` 推出。
- 每次成功查询都会写 `rooms_profile.json`。这个文件是“全天空闲”的前置条件。

**响应**
- `{mode, date, week, weeks, weekday, periods:[s,e], total, hidden_special, rooms:[Room]}`。
- `Room` 为 `{name, building, campus, seats, kind, exam_seats, free_date, free_periods, free_time}`（rooms.py:79-91）。

**校区**（`CAMPUSES`，ui.py:531-533，与 ui_page.py:865 重复）
- 01 前卫、02 南岭、03 新民、04 朝阳、05 南湖、06 和平。

**全天空闲**（`room_day_api`，ui.py:614-631；`_room_day_batch`，656-753）
- 只接受单个日期。
- `day_periods` 为 1-4 个互不相同、取值 1-12 的整数；或 `day_ranges` 为 1-4 个 `[奇,偶]` 对，取值 `[1,2]` 到 `[11,12]`。两者不能混用（测试 `test_room_day.py:228`）。
- 每条成功记录缓存 300 s。翻页不完整的结果不会被当作“确认空闲”（测试 `test_room_day.py:112-137`）。

### 1.10 本地存储文件清单（重写时的数据迁移面）

**数据目录 `<config>/data/`（`Store.root`）**

| 文件 | 格式 | 写入者 | 加密 |
|---|---|---|---|
| `schedule.csv` | UTF-8-BOM CSV，10 列：`课程,教师,地点,星期,开始节,结束节,周次,教学班,课程号,教务调课标记`（jwxt.py:1534-1553 `export_courses_csv`）；旧的 7 列格式仍可读（测试 `test_adjust.py:236`） | `sync.sync_all` | 否 |
| `grades.csv` | UTF-8-BOM CSV：`课程,学分,成绩,学期,教务绩点,课程性质`（jwxt.py:1556 `export_grades_csv`，直接 `open("w")`，非原子） | `sync`、`refresh_grades_from_jwxt` | 否 |
| `exams.csv` | CSV（`课程,开始,结束,地点,座位号,考试名称,学期`，exams.py:10） | `sync` | 否 |
| `schedule_meta.json`、`calendar.json`、`periods.json`、`schedule_adjustments.json` | JSON | `sync` | 否 |
| `settings.json` | `{first_monday?, apply_adjustments?, grade_help_seen?}` | `save_settings` | 否 |
| `schemes.json`、`scheme_rules.json` | JSON | `save_scheme` | 否 |
| `imported_grades.json` | `{filename, grades:[Grade], notes:[str]}` | `import_grades` | 否（**导入的完整成绩单是明文**） |
| `schedule_overlay.json`、`schedule_overlay.undo.json` | 见 1.8 | `overlay_action` | 否 |
| `official_gpa.json`、`completion.json`、`plan_courses.json` | 实际落盘为 `<name>.enc` | `secure_store.save_json` | **是**（AES-256-GCM，见下） |
| `cache_meta.json` | `{name:{updated_at}}` | `secure_store` | 否 |
| `academic_meta.json` | 学业重算状态与时间（含 `owner`，API 返回时去掉） | `academic` | 否 |
| `bootstrap_done` | ISO 时间文本 | `refresh_from_jwxt` | 否 |
| `campuses.json`、`buildings2_<campus>.json`、`room_types.json`、`room_fields2.json`、`rooms_profile.json` | JSON | 空教室接口 | 否 |
| `oa_notices.json`、`college_news.json`、`oa_source_prefs.json` | JSON | `oa`、`college` | 否 |
| `oa_subscriptions.json`、`oa_matches.json`、`oa_seen.json` | JSON（上限 100、300、2000） | `oa_subscribe` | 否 |
| `notice_detail.log` | 文本，超过 64 KB 截断 | `_notice_log`（ui.py:978-989） | 否 |
| `ui_prefs.json` | `{"jlu-*":"str"}`，限制：键数 ≤32，每值 ≤2048 字符，总量 ≤16 KB | `ui_prefs.update`（原子写） | 否 |

**配置目录 `<config>/`**

| 文件 | 说明 |
|---|---|
| `ui_token` | 0600 |
| `desktop.json`、`desktop.log` | 桌面端单实例状态与日志 |
| `network-route.json` | `{version:2, mode:"direct"/"webvpn"}` |
| `session_status.json` | 教务会话状态 |
| `sessions_status.json` | `{site:{state, checked_at, reason}}` |
| `browser-handoff.json` | SSO 跳转状态，只存枚举 |
| `session.enc`（jwxt）、`session-<site>` | `SecretFile` 加密的 Cookie |
| `credentials.enc` | `SecretFile(config_dir, "credentials")`，内容为 `{username, password, accounts:[{username,password}]}`，最近使用的排第一（jwxt.py:185-240）。只有能加密时才保存密码；不能加密时删除旧的明文文件，只保留会话 |
| `storage-key.wrapped` | 仅 Android |

**加密格式**（secure_store.py）
- 文件格式：`b"JLUT1" ‖ nonce(12B) ‖ AESGCM(key).encrypt(nonce, plaintext, aad)`。AAD 为 `"jlu-toolkit:" + name`（secure_store.py:262/292，`SERVICE="jlu-toolkit"`）。
- 主密钥 32 B：
  - 桌面端放在系统钥匙串，service 为 `jlu-toolkit`，条目为 `storage-key`，值是 base64 编码（secure_store.py:193-216）。
  - Android 端用 Android Keystore 别名 `jlu-toolkit-storage` 包裹，包裹后的 blob 为 `b"JLUK1" ‖ len(iv) ‖ iv ‖ ct`，写入 `storage-key.wrapped`（secure_store.py:153-169）。
- 钥匙串或 cryptography 不可用时，退回为 0600 明文 JSON，并在 stderr 警告一次（secure_store.py:224-233）。设置 `JLU_TOOLKIT_NO_KEYRING=1` 可强制退回。
- 读到旧的明文缓存时，会透明迁移为加密文件。
- **每次 `load()` 都会调用 `_get_key(create=False)`（secure_store.py:285），读一次钥匙串或做一次 Keystore unwrap，没有内存缓存**（见第 6 节性能项）。


## 2. 页面、标签、弹窗、卡片：功能与交互

整页是一个 HTML 文档（ui_page.py:1 起 `PAGE = r"""…"""`），分为四段：
- CSS：14-283 行；
- HTML 骨架：284-432 行；
- 主脚本：433-1241 行，`<script>"use strict"…`；
- 尾部 Python 常量：1244-1249 行，包括：
  - `SHOW_BROWSER_PREFERENCES`（1245）；
  - `ANDROID_EXTRAS_CARD`（1246）、`BROWSER_PREFERENCES_CARD`（1247）；
  - 1248-1249 用这两张卡片替换 HTML 中 397-398 行的占位注释。

另有首帧脚本写在 `<head>` 里（12 行，见 3.3）。

### 2.0 外壳

**Header**（285-287）
- 左侧：Logo SVG、标题“SuperJLU”、副标题“吉大人的一站式服务”，以及 `#upd`“更新于 …”。
- 右侧依次为：
  - 主题三按钮 `.thm`：◐ 系统、☀ 浅色、☾ 深色；
  - `#sync-ind` 同步指示（旋转图标，`aria-label="正在刷新"`）；
  - `#refresh`“⟳ 强制刷新”。点击执行 `fullRefresh({forceAcademic:true})`（832）。
- header 粘顶，带 `backdrop-filter` 模糊，并处理 `env(safe-area-inset-*)`。

**全局横幅**（288-290）
- `#sess`：会话状态条，由 `renderSession`（730-747）渲染。课表页只显示一行“下一节课”，登录状态收成右侧按钮；其他页只留一行登录提醒。
- `#offl`：离线徽章“⏏ 离线数据 · 更新于 MM-DD HH:MM”，`title` 为“登录失效或网络不通，显示的是本机缓存”（695）。
- `#boot`：首屏加载占位。成功后移除；失败时显示“加载失败 + 重试”（1210）。

**底部导航 `<nav>`**（407）共 7 个按钮，`data-t` 对应 `#t-<id>`：

| data-t | 图标 | 文字 |
|---|---|---|
| `kb` | ▦ | 课表 |
| `cj` | ◎ | 成绩 |
| `xy` | ◔ | 学业 |
| `js` | ⌂ | 教室 |
| `ks` | ⏱ | 考试 |
| `oa` | ✉ | 通知 |
| `sz` | ☰ | 更多 |

- 点击处理（750）：
  - 切换 `.on`；
  - `scrollTo(0,0)`；
  - 调用 `scheduleGradeCompact` 和 `renderSession`；
  - 第一次进入成绩页时自动打开成绩说明弹窗。
- 各标签另外挂的懒加载监听：
  - `xy`：`pollAcademicRecalculation`（681）；
  - `js`：`roomAutoSlot`，首次还调用 `roomsInit`（874）；
  - `oa`：`loadOA` 后接 `loadSubs`（1151）；
  - `sz`：`loadLinks(false)` 和 `loadNetworkState`（1186）；更新提示的“已读”也在这里处理（1204）。
- 布局：
  - 宽度 ≥760px 时，nav 变成底部居中的悬浮胶囊（58-65）；
  - Android 内嵌（`.in-app`）时，`nav{padding-bottom:4px}`、`body{padding-bottom:84px}`（259-261，测试 `test_android_ui_polish.py:14`）。
- 深链 `fromHash`（1208）：`#<tab>` 或 `#cj&scheme=<模板名>`。

**Toast**（`toast(m,error)`，439）
- 底部 96px 处，最多同时 3 条。
- 3650ms 开始离场动画，4000ms 移除。
- `error=true` 时用错误色。

### 2.1 课表 `#t-kb`（291-299；JS 442-554、748-778）

**结构**
- `#kb-issues`：修改冲突提示。
- `#kb-next`：下一节课。
- 周导航：`#prev` ‹、`#wkn`“第 N 周”、`#next` ›、`#today`“本周”。
- `#grid`：CSS Grid，第 1 列为节次，2-8 列为周一到周日，至少 11 节（`renderGrid`，492-504）。节次列显示节号，下面用 `<em>` 写开始时间（来自 `D.periods`）。
- `#kb-add`“＋ 添加课程”，旁边提示“点一节课可以修改或隐藏，双击空白格添加这一节”。

**周次计算**
- `weekOf(date)`（442）= `floor((date − first_monday)/7 天) + 1`。
- 上限 `maxWeek()`（490）= `D.calendar.total_weeks`，缺失时为 16。
- 初始周设为今天所在周，并夹在 `[1, maxWeek]` 内（727）。

**课程块 `.cls`**
- 背景色 `color(name)`（491）：对课程名做字符串哈希，取 `COLORS` 10 色之一（437）。
- 停课行 `src:"cancelled"` 用灰色 `#8a9099`，`opacity:.62`，课名和地点加删除线（110）。
- 角标（108-110）：
  - “改”：`src:"edited"`；
  - “自”：`custom`；
  - “调”：`adj`，黄底 `#ffe08a`；
  - “停”：`#b42318`。
- 块内显示：`<b>` 课名、`<i>` 地点、`<i class="tm">` 起止时间（500）。节次列同时显示开始时间 `<em>` 和结束时间 `<em class="pe">`（499，测试 `test_ui_declutter.py:8`）。

**下一节课 `#kb-next`**
- 由 `nextClass(courses, periods, firstMonday, now, maxW)`（443-475）和 `nextClassLabel`（476-489）计算：先找正在上的课，再找今天后续的课，再往后续日期找，最多到 `maxW` 周。
- 渲染为一行：左侧标签 `lab.k`（正在上的课用 `.now` 样式），右侧整行是按钮 `#kb-next-go`，内容为 `lab.t` 课名和 `lab.sub` 时间地点。点击跳到那节课所在的周（742-744）。未登录时右侧加“登录”或“重新登录”按钮；没有课表时文案为“登录后同步课表”或“还没有课表 · 点右上角刷新”（738-741）。
- 每 60 秒刷新一次（748），页面重新可见时也刷新（749）。

**翻周手势**（`kbSwipe(dx,dy,dt,width)`，766；触摸处理 775-777）
- 同时满足以下条件才算翻周：
  - 单指；
  - `dt ≤ 900ms`；
  - `|dx| ≥ max(120, 0.35×网格宽)`；
  - `|dx| > 2.5×|dy|`；
  - 速度 `|dx|/dt ≥ 0.3 px/ms`。
- 左滑下一周，右滑上一周，实现上是程序化点击 `#next`/`#prev`。
- 多指（`s.multi`）不处理。位移超过 10px 视为滚动，并取消点按。
- 测试 `tests/js_swipe_widget_test.js` 固定了阈值。

**点击课程**
- 点击、Enter 或空格打开 `kbOpen(course)`（753、755）。
- 弹出 `#kb-dlg`（527-533），内容为课程详情加操作按钮：
  - 教务课：“修改”“本周不上”“删除这门课”“关闭”；
  - 已有修改的课：“恢复教务原样”；
  - 停课的灰行：只读，说明“这节课第 N 周不上，其他周照常。关闭「更多 → 学期」里的「自动应用调课/停课」可按原始安排显示。”
- 删除和恢复都先 `confirm()`：
  - 删除：“在你的课表里隐藏「X」的所有周？刷新课表也不会再出现，可以在「更多 → 我的课表修改」里恢复。”
  - 恢复：“撤销你对这门课的修改，恢复教务原样？”

**空白格**
- 单击（`e.detail<2`）时 `kbHint`（778）给格子加 `.hint` 类，显示 `::after` 文字“双击添加课程”，1800ms 后消失。
- 双击（754）或 450ms 内连点两次（777）时，调用 `kbAddAt(el)`（752）：
  - 用 `kbBlankSeed(d, p, occ, week, maxP)`（512）生成新课种子；
  - 奇数节自动配成相邻的偶数节，例如第 3 节变成 3-4 节；
  - 如果相邻格已被占，就只占 1 节；
  - 然后打开 `kbForm(null, seed)`；
  - 500ms 内防重。
- **这个功能现在是坏的**，见第 6 节 B1。

**添加或修改表单 `kbForm`**（534-542）
- 字段：课名、教师、地点、星期、开始节、结束节、周次。
- 自定义课用周次选择器，可勾选单周，`kbWeeks`（513）把连续区间和单双周格式化成“1-8周、10-16双周”。
- 周次选择器有快捷按钮“全选、单周、双周、清空”。教务课的修改另有“修改范围”单选：“只改本周（第 N 周）”或“所有周”（536）。
- 校验文案：“请填写课程名”“结束节不能早于开始节”“请至少选择一周”。保存成功提示“已保存，刷新课表也不会覆盖”。
- 从空白格进入时，表单说明为“已按空白格填好：…填写课程名即可保存，星期、节次和周次还能改。”（537）
- 请求由 `kbSkipReq`、`kbDeleteReq`、`kbEditReq` 构造（523-525），经 `kbPost`（526）调用 `POST /api/schedule/overlay`，再把返回的 8 个课表键合并进 `D`，并执行 `renderGrid`、`renderKbExtras`。

**冲突提示 `#kb-issues`**（`renderKbExtras`）
- `kbIssueTitle`、`kbIssueActions`（518）按问题类型给出按钮：
  - `invalid`：只有“删掉这条修改”（remove）；
  - `missing`、`changed`：“我知道了”（ack）；`missing` 且是 edit 类时，再加“保留为自定义课”（detach）；最后都有“删掉这条修改”（remove）。
- 点击由 `kbActionClick` 统一分发。

**“我的课表修改”卡片**（`#kb-edits-card`，位于“更多”页，见 2.7）

### 2.2 成绩 `#t-cj`（300-328；JS 555-637、779-826）

**概览卡 `#grade-overview`**
- 来源标签 `#grade-source`：“当前账号 · 教务成绩”或“文件预览”。
- `#grade-pin`：吸顶开关。状态存在 `jlu-grade-pinned`，默认开启（574-587）。
- `#grade-help`：打开说明弹窗。
- 4 个数值格：加权成绩、加权绩点（各保留 3 位小数）、计入学分、计入课程（已选数/总数）。
- 用模板时显示“较模板 ±x.xxx”差值（`renderGradeDelta`，594）。
- **吸顶紧凑条**：
  - 桌面端 `#grade-compact-live` 在宽度大于 520px、概览滚出视口时显示（`updateGradeCompact`，576-582）；
  - 移动端使用 `.grade-mobile-live`；
  - 头部高度变化由 `ResizeObserver` 写入 `--app-header-height`。

**教务官方统计 `#ogpa`**（`renderOfficial`，644-645）
- 只读，展示 `official_gpa.items[{label,value}]`。
- `available===false` 时提示“吉大教务暂未提供「学分绩点统计」接口…”。
- 导入模式下隐藏。

**模板（方案）**
- `#scheme` 是 `<select>`，分组为“内置模板”和“自定义模板”。内置模板 `GRADE_BUILTINS`（555）：
  - `__postgraduate__`：“保研加权（不含限选课程）”，base 为 `postgraduate`；
  - `__scholarship__`：“奖学金加权”，base 为 `scholarship`；
  - `__all__`：“所有课程”，base 为 `comprehensive`。
- 每条成绩记录的 `builtin.{postgraduate,scholarship,comprehensive}` 由服务端 `grade_calculator` 计算，决定默认是否计入。
- 规则文案 `gradePolicy`（566）：
  - 保研：“排除选修、限选、通用学术英语、体育、军事理论、军事训练。”
  - 奖学金：“只计必修，排除英语、体育、军事训练；军事理论计入。”
  - 综合：“计入所有有学分课程。”
- **勾选逻辑**：
  - `#gt` 每行有一个 checkbox，`data-k=record.key`；勾选结果存在全局 `Set include` 中。
  - `gradeSchemeSelection(grades, builtin, rule, keys)`（563）决定一个模板的选择集：
    - 内置模板取 `builtin[base]`；
    - 自定义模板取 `rule.overrides[key]`，没有覆盖时退回 `builtin[rule.base]`；
    - 旧模板（只有 key 列表）用 `key` 或 `legacy_key` 匹配。
  - `dirty` 等于当前选择是否不同于模板保存的选择（`gradeSelectionChanged`，564）。dirty 时显示“● 有未保存的修改，另存模板后可重复使用”，并启用“恢复”按钮 `#grade-restore`。
  - `renderTemplateSummary`（605-612）列出相对 base 模板“增加了”和“减少了”的课程。前 5 门直接显示，其余折叠成“等 N 门课”。
  - 切换模板时若 dirty 会先 `confirm()`。
  - `#saveas` 打开 `#grade-save-dialog` 填写名称：
    - 内置名报“请使用其他模板名称”；
    - 同名时 `confirm("已存在同名模板，覆盖它？")`；
    - 保存调用 `POST /api/schemes {name, include:[…], base:gradeBase, grade_source}`（788）。
  - `#del` 删除自定义模板，先 `confirm`（789）。
  - 批量按钮（783-785）作用于**全部**成绩，与当前筛选无关：
    - `#all`：全选；
    - `#none`：全不选；
    - `#grade-required`：追加所有 `required && credit>0` 的课程，不清除已有勾选。
- **计算口径** `gradeTotals`（558）：
  - 只统计已选、`credit>0`、且不是“通过”类的课程。
  - 加权成绩 = Σ(numeric_score×credit) / Σcredit。无法换算的成绩按 0 计入，并在 `invalid` 计数里标出。
  - 加权绩点要求每门都有 `point`，缺一门就显示“—”。
  - `point_source=="estimated"` 的课程计入 `estimated`，界面写“N 门使用估算绩点”。
  - 等级制换算（说明弹窗 425 行）：优秀 95、良好 85、中等 75、及格 65、不及格 55（测试 `test_grade_calculator.py:289 test_failing_grade_is_55_everywhere`）。

**筛选** `details #grade-filter`
- 条件：
  - 学期多选 `#grade-terms`、性质多选 `#grade-natures`；
  - 成绩、绩点、学分区间（min/max）；
  - `#grade-inclusion`：计入 / 未计入；
  - `#grade-status`：通过、不及格、无法换算、缺失绩点、未标注性质。
- 搜索 `#grade-search` 匹配“课名 性质 学期”；顶部还有单学期下拉 `#termf`。
- `#grade-reset` 清空全部条件；生效条件数显示在 `#grade-filter-count`。
- **排序**：点击可排序表头（性质、学分、成绩、绩点、学期），按“降序 → 升序 → 默认”循环；默认按学期倒序（560）。

**数据核对 `#grade-issues`**（588-593）
- 按钮“成绩无法换算 · N 门”“缺失绩点 · N 门”“未标注性质 · N 门”，点击即筛选。
- 已选中有无法换算的成绩时显示红色警示。

**教务同步**
- `#grade-sync`“⟳ 同步教务成绩”调用 `refreshGradeData(false)`（729）。
- 登录有效且不在导入模式时，`load()` 会调用 `refreshGradeData(true)` 自动同步；服务端 10 分钟内跳过。
- 状态文字写在 `#grade-sync-status`（`gradeStatusText`，567）。

**导入成绩单**（804-826）
- `#grade-import` 选文件，`#grade-file` 的 accept 为 `.xlsx,.xls,.csv`。也支持整页拖放，在 document 上监听 dragover 和 drop。
- 前端校验扩展名和 5MB 上限，用 `FileReader.readAsDataURL` 取 base64，再 `POST /api/grades/import`。成功后 toast“已导入 N 门课程，无需登录即可在本地计算”。
- 导入后进入“文件预览”模式：
  - `#grade-use-jwxt`“使用教务成绩”调用 `POST /api/grades/source {grade_source:"jwxt"}`；
  - `#grade-view-import` 可切回导入数据；
  - `#grade-notes` 折叠显示“导入说明 · N 项”。

**成绩说明弹窗 `#grade-help-dialog`**（422-429；JS 793-803）
- 内容：三个内置模板的规则、等级制换算、“推免”相关关键词复制按钮（免试、推荐优秀应届本科毕业生免试攻读研究生、推免），以及学院链接（`GET /api/grades/colleges`）。
- 关闭时写 `localStorage jlu-grade-policy-v1=1`，并 `POST /api/settings {grade_help_seen:true}`（双重记录，见 3.3）。

### 2.3 学业 `#t-xy`（329；JS 644-693）

**学业数据卡 `academicCard`**（674）
- 显示学校计算时间和本地缓存时间；两者不一致时提示有新结果。
- 两个按钮：
  - “从教务更新”调用 `updateAcademicData`（678），即 `POST /api/academic/refresh`；
  - “请教务重新计算”调用 `startAcademicRecalculation`（676），打开 `#academic-confirm` 确认弹窗。
- 确认后执行 `POST /api/academic/recalculate {confirmed:true}`（677），之后每 2 秒轮询 `GET /api/academic/recalculate`（675），直到 `success`、`failed` 或 `unconfirmed`。
- 状态消息来自 `job.message`。**`progress` 字段从不显示**。

**刷新失败卡 `progErrCard`**（671）
- 由 `progRefreshError(result)`（670）从 `/api/refresh` 的 `result.completion` 和 `result.plan_courses` 生成，例如“登录已过期，请到「更多 → 账号」重新登录后再刷新。”
- 带“重试”按钮，点击执行 `fullRefresh({forceAcademic:true})`。

**总览**
- 卡片：`c.plan` 名称；大号已修学分 / 要求学分；“✓ 已满足毕业学分”或“还差 N 学分”；以及进度条。
- **课组树**（`c.tree` 存在时）：
  - `treeNode(fixEarned(n), depth)`（662-663）递归渲染 `<details>`，缩进为每层 10px、最多 4 层；
  - 每个节点显示已修/要求学分、进度条，以及课程表（状态、课程号、课程名、学分、学时、性质、考试类型、修读学期、开课单位、成绩）；
  - `fixEarned` 用课程状态里的“已修”学分修正服务端给出的 0 值（测试 `test_plan.py:157/170`）。
- **扁平课组**（没有 tree 时）：“各类课程”列表加进度条。
- **未归组课程 `unmatchedCard`**（664-665），按原因分组：
  - `selected_now`：本学期已选；
  - `substitute`：替代或认定；
  - `kzh_not_in_tree`：课组号不在树中；
  - `no_kzh`：无课组号。
- **培养方案课程筛选 `planFilters`**（651-652）：三个下拉框，状态（已修、在修、未修、未通过）、修读学期、性质；改变时通过 document 级 change 事件重新渲染（693）。
- `hydrateGroups`（666-667）：服务端没给课组课程时，用 `plan_courses` 按课组号或名称回填，并重算已修学分。

### 2.4 教室（空教室）`#t-js`（330-359；JS 834-1095）

**表单联动**（只有一张表单，没有模式页签；测试 `test_login_rooms_ux.py:40`）
- **校区**：`#rcs` 是 6 个 radio 按钮，对应隐藏的 `#rc`。
  - 上次选择存在 `localStorage["superjlu.room.campus"]`（`RCKEY`，866）。
  - 切换时执行 `loadBuildings()`（863），带代数守卫，过时的请求结果会被丢弃。
- **日期、周次、星期三向联动**：
  - `#rd` 改日期时，`rdToWeek`（834）推出 `#rwd` 星期和 `#rw` 周次；
  - `#rw` 或 `#rwd` 改动时，`weekToRd`（835）推出日期；
  - 最后改的是哪个，就决定查询模式 `RM`：`date` 或 `week`（859）；
  - `roomQueryMode`（860）：周次为非纯数字（如 `6-8`），或没有日期，或没有开学日期时，走 week 模式。
- **节次与自习时间双向联动**：
  - `#rp1`/`#rp2` 为 1-14 节，`#rst`/`#ret` 为时间。
  - `periodsToStudy`（841）和 `studyToPeriods`（842）按 `D.periods` 互相换算；没有时用内置的 `DEF_PERIODS` 11 节表（839）。
  - 用 `_rSync` 防止两边互相触发造成循环。
  - 起止节自动保序：改 rp1 时，若 rp2 小于 rp1，就把 rp2 拉到 rp1。
- **预设** `#rst-presets`：上午 1-4、下午 5-8、晚上 9-12。
- **自动选时段**：
  - `roomAutoSlot`（848）调用 `roomNextSlot(map, now)`（846），取正在上的或下一节开始的连续两节；当天课都结束了就选次日第 1-2 节。
  - 选好后在 `#rauto` 写“已按现在的时间选好今天第 a-b 节，可以直接查询，也可以自己改。”
  - 用户手动改过任一字段后（`_rTouched`，850）不再自动覆盖。
- **其他条件**：
  - `#rb` 教学楼、`#rt` 教室类型；
  - `#rhs` 隐藏特殊教室，默认勾选；
  - `details #rmore` 中有座位数区间 `#rs1`/`#rs2`、考试座位区间 `#re1`/`#re2`，以及 `#rextra` 动态额外字段，来自 `/api/rooms/fields` 的 `[{name,caption}]`。

**查询** `#rq`“查询空教室”调用 `runRoomQuery`（1075-1095）
- `roomReadQuery()`（1018）读出 `{mode, campus, building, kind, date, weeks, weekday, hide_special, periods:"a-b", seat_min, seat_max, exam_min, exam_max, extra}`。
- 按“查询签名”去重；用 generation 和 revision 双计数丢弃过时的响应。
- 失败时由 `showRoomFailure`（1073）显示 `#room-error`：
  - 技术性消息（匹配 `/HTTP\s*\d{3}|尝试：|cxkxjs|Traceback/` 或长度超过 160）一律替换为简短文案；
  - `#room-switch-login`“去切换登录方式”跳到更多页，并设 `location.hash="sz"`（1074）。

**结果 `#rres`**（`renderRooms`，980-1010）
- 两种视图，记在 `jlu-room-view`（`roomViewPreference`，902）：
  - **表格**：列 `RCOLS`（875）为教学楼、教室类型、教室名称、上课座位数、考试座位数；可排序（`RS={k,d}`）。
  - **卡片**：`roomDayCard`，按楼分组上色。`roomGroupColors`（936）用 `data-tone` 1-9 色。
- 卡片显示 `roomCardName`（877）简化后的教室名，例如“前卫-敬信教学楼-C区307”简化为“C区307”（测试 `js_room_grade_ui_test.js`）。阶梯教室由 `roomIsTiered` 判断。
- **收藏**：
  - 星标切换后存入 `localStorage["jlu-room-favorites"]`，值为 JSON 数组，最多 500 项。
  - 每项是 `JSON.stringify([campus, JSON.stringify([building, name])])`（906-907、944-945）。
  - 可勾选“只看收藏”。
- **全天空闲**：
  - 一次查询成功后，后台按 `ROOM_DAY_BLOCKS`（上午 1-4、下午 5-8、晚上 9-12，905）分批调用 `/api/rooms/day`，每批 4 节，由 `ROOM_DAY_QUEUE` 串行（1046-1066）。
  - 结果用于：
    - `roomDayGauge` / `roomDayArc`：卡片上的全天占用弧形图；
    - `roomFollowup`：显示“之后还空到第几节”；
    - `updateRoomNextBadges`：“下一节空”徽章。
  - 部分失败时提示“部分节次未获取，未确认的节次已单独标出，可重试。”
- **教室详情弹窗 `#room-detail`**（`showRoomDetail`，953；`renderRoomDayDetail`，961）：逐节显示空闲、占用或未确认，点击背景关闭（969-974）。

**前端缓存**：`ROOM_DAY_CACHE` 为 Map，最多 3 个“查询作用域”，单条记录 300000ms 过期。路由变化或登录后会清空（`clearRoomCache`）。详见 3.2。

### 2.5 考试 `#t-ks`（360；JS 638-643）

- 每场考试一张卡片：左侧倒计时 `cd(e)`（638），右侧课名、`fmtTime`（“YYYY-MM-DD HH:MM–HH:MM”或“时间待定”）、地点、“座位 N”和考试类型。
- 倒计时规则：

| 情况 | 大字 | 小字 | 样式类 |
|---|---|---|---|
| 无开始时间 | ? | 待定 | — |
| 已开始 | ✓ | 已结束 | `past` |
| 剩余 ≥1 天 | 天数（向下取整） | 天 | ≤3 天时为 `soon` |
| 剩余 <1 天 | 小时数（向上取整） | 小时 | `soon` |

- 注意：用的是开始时间，所以考试进行中就已显示“已结束”。服务端 `ex.upcoming` 以结束时间为准，但 `snapshot` 传入的 `now` 是 1970 年，因此过去的考试也会全部返回，交给前端标“已结束”。
- 数据为空时显示“暂无考试安排数据（刷新后若教务已发布会显示在这里）”。
- 没有自动刷新。60 秒的定时器只刷新“下一节课”，不更新考试倒计时，直到下一次 `renderAll`。

### 2.6 通知 `#t-oa`（361-378；JS 1096-1151、716-725）

**首次引导卡 `#oa-pick`**“选你的学院”
- 条件：`prefs.onboarded` 为假。
- 读 `/api/oa/catalog`，按大类折叠，`cs` 类默认展开；单选学院。
- “跳过”（`#oa-pick-skip`）或“确定”（`#oa-pick-ok`）后执行 `POST /api/oa/prefs {apply_home:true, home_college}`（1137）。

**频道条 `#oa-ch`**
- 每个频道一个按钮，`OACH` 默认 `"179577"` 即校内通知。
- 引导完成后每个频道多出 `‹ ›` 移动按钮，执行 `oaMove`，即 `POST /api/oa/prefs {order, enabled, onboarded:true}`（1116）。
- 末尾“＋”展开 `#oa-manage` 管理面板：按大类勾选学院，“保存”（按钮 `#oa-man-save` 在 1121，处理逻辑在 1124 及之后到 1129）。
  - 可抓取的学院取前 2 个栏目，id 形如 `<cid>-<colkey>`；
  - 其他学院只保留官网入口，id 为 `<cid>-site`。

**列表**
- `loadOA`（1138）：先 `GET /api/oa/channels`，再 `GET /api/oa/notices?category=<OACH>`。
- `renderOA`（1099-1109）：
  - 置顶项带“置顶”标签；每行显示“标题 / 单位 · 时间”；
  - 键盘 Enter 可打开；
  - 离线时插入离线徽章。
- 学院频道的状态处理：
  - `network_error` 或 `need_campus` 时显示“学院官网暂未连通”和提示；
  - `link_only` 时显示“打开学院官网查看通知”和“打开官网 ↗”。
- 顶部 `#oa-meta` 显示“N 条 · 更新于 …”。
- `#oa-ref`“更新”执行 `POST /api/oa/refresh {category}`（1150）。

**搜索**
- `#oa-kw` 关键词和 `#oa-dept` 单位下拉只在**前端过滤已缓存的列表**（`oaFilter`，1097，匹配“标题+单位”）。
- 服务端 `oa_notices_api` 的 `keyword` 参数页面没有使用。

**正文 `#oa-detail-v`**（`openOA`，1142-1148）
- 结构：返回按钮、“在 OA 中打开 ↗”或“打开原文 ↗”、标题、单位与时间，然后是正文。
- 外链按钮由 `oaLink`（1098）生成，只允许 `jlu.edu.cn` 及其子域，以及 `.jdyy.cn`、`.jdey.com.cn`、`.zrlyyy.com`。
- 正文三选一：
  - 有 `i.html` 时直接作为 innerHTML 插入（服务端已 `article.clean_html` 并改写图片地址）；
  - 否则用纯文本 `i.text`；
  - 再否则显示 `detail_error`。
- 加载失败的图片直接移除（1148）。
- 附件列表“📎 名称”，`target=_blank rel=noopener noreferrer`。前端不再校验附件 URL，但服务端 `_oa_item` 已经用 `_oa_url` 或学院的 link 函数过滤过（ui.py:860-861）。
- 正文 HTML 由 `article.clean_html` 按白名单重建（article.py:15-80，`_KEEP`/`_DROP`/`_VOID` 集合从 15 行开始）：
  - 只保留基础排版标签；
  - `img` 只保留 src 和 alt，且 src 必须是吉大域名或原站；
  - `a` 只保留 href（http 或 https），并强制 `target=_blank rel=noopener noreferrer`；
  - `td`/`th` 只保留 colspan 和 rowspan（2-50）；
  - 丢弃所有其他属性。

**关键词订阅 `#oa-sub`**（716-725）
- 输入：关键词（逗号分隔，如“讲座,补考”），发文单位可选。
- 添加时 `POST /api/oa/subscriptions {keywords, depts, channel:OACH}`，规则绑定到当前频道。
- 规则列表每条有“删除”。删除需要点两次：第一次按钮变成“确认删除”，3 秒内再点才执行。注释说明这是为了避开 Android WebView 中 `confirm()` 的问题。
- “最近命中”列表点击打开正文。**UI 路径不会产生命中**，见 B2。
- 请求用 `subReq`（716），直接 fetch，不走 `api()`。后端没有这个接口时（404 且非 JSON）显示“当前版本还没有订阅功能”。


### 2.7 更多 `#t-sz`（379-405；JS 1152-1206、756、827-832、757-765）

**卡片 1：校园服务 `#links`**（380；`renderServiceLinks`，1181）
- 内置入口来自 `jlu_toolkit/data/campus_links.json`，共 6 项：

| id | 名称 | 图标 | URL | campus_only |
|---|---|---|---|---|
| `jwxt` | 教务系统 | ▦ | `https://iedu.jlu.edu.cn/jwapp/sys/emaphome/portal/index.do` | 是 |
| `pay` | 校园网缴费 | ₪ | `https://ip.jlu.edu.cn/pay/` | 是 |
| `xsxk` | 选课 | ✎ | `https://icourses.jlu.edu.cn/xsxk/profile/index.html` | 否 |
| `ilearn` | 学在吉大 | ✦ | `https://ilearntec.jlu.edu.cn/` | 否 |
| `vpn` | 校园 VPN | ⛨ | `https://vpn.jlu.edu.cn/` | 否 |
| `lib` | 图书馆 | ▤ | `https://lib.jlu.edu.cn/` | 否 |

- 用户可以用 `config_dir()/campus_links.json` 覆盖（`hidden` 隐藏、新增、替换），但必须是 https 的 `jlu.edu.cn` 域名（`_link_ok`，ui.py:1103）。服务端强制：
  - `jwxt` 始终为 `campus_only`；
  - `xsxk` 和 `ilearn` 不能被设成需要 VPN（ui.py:1122-1175）。
- 校内专用的入口会自动生成 WebVPN 地址：`campus.vpn_url`（campus.py:89-110）生成 `https://vpn.jlu.edu.cn/{scheme[-port]}/{iv+ct 的 hex}{path}?{query}`，其中主机名用学校公共入口的 AES-128-CFB 参数加密。
- 每个入口是一块紧凑卡片 `.lk`（测试 `test_ui_declutter.py:23`），包含：
  - 状态点 `serviceDot`：上次免登失败为红；会话 ok、过期、未登录分别着色；
  - 主链接 `servicePrimary`：优先用 `/api/sso/jump?…` 免登跳转，否则用原始 URL；
  - 次链接 `serviceVpnAlt`：当前是直连就给“经 WebVPN”，当前是 WebVPN 就给“直连”；
  - 悬停提示 `serviceTip`：用途、登录方式、“校外可点「经 WebVPN」”或“校外需先连校园 VPN”、“应用内：已登录 · 时间”、“上次免登：…”、“有浏览器 VPN 登录说明”。
- 打开方式：Android 内嵌时不加 `target=_blank`，由原生 `BrowserPicker` 接管；桌面端加 `target=_blank`。
- 按钮：
  - `#links-refresh`“刷新”；
  - `#links-check`“验证教务”：`POST /api/sessions/check {site:"jwxt"}`，结果写在 `#links-state`；
  - 首次点击后按钮文字永久变成“验证应用内教务会话”（1185），与初始文字不一致。
- 刷新时机：切到“更多”标签时 `loadLinks(false)`，30 秒内节流；窗口获得焦点或页面重新可见、且当前在“更多”页时 `loadLinks()` 强制刷新（1186-1188）。

**卡片 2：账号**（381-387）
- `#lginfo` 三种文案：“✓ 已登录”“登录已过期，请重新登录。”“登录后同步课表、成绩和考试。”
- 连接方式二选一（`[data-login-mode]`）：
  - “校园网直连”`direct`，提示“连着校园网时选这个。”
  - “校外 WebVPN”`webvpn`，提示“在家、用流量或热点时选这个。”
- `#device-net-hint`（仅 Android 直连时显示）：“当前走移动数据”或“Wi-Fi 未通过网关认证”，来自 `netstatus.direct_hint`。
- `#lgbtn` 的文字随状态变化（1158）：
  - 选的方式与当前线路不同：“切换方式并登录”；
  - 已登录：“重新登录 / 切换账号”；
  - 其他：“登录并同步”。
- 线路显示：`#network-route-current`“当前：校园网直连 / 校外 WebVPN”，`#network-route-last`“最近成功连接：直连 / WebVPN”。
- `#login-feedback`：登录后的警告，例如“WebVPN 已连接，但教务尚未验证，请重试登录或同步。”
- 固定文案：“目前仅支持本科生教务，研究生暂不支持。”
- **连接检测**（折叠 `details`：“连接检测 · 看看现在能不能连上学校网站。”）
  - `#network-check`“检测连接”执行 `POST /api/network/check`（1169）。
  - 运行中显示“正在检测实际 HTTPS 入口，不读取账号或改变登录状态…”。
  - 结果表“服务 / 连接 / 说明”：
    - 服务列为名称和 host:port；
    - 连接列为“可达”或“未连通”；
    - 说明列为错误信息，或“HTTP 状态 · 系统 HTTPS 或 Python HTTPS · N ms”。
  - 表下附“校外提示”“手机网络”提示（`networkCheckFooter`，1168），以及折叠的“技术信息（反馈问题时可附上）”：Python 版本和 TLS 库。

**卡片 3：设置**（388-396）
- **外观**：“跟随系统 / 浅色 / 深色”三个 `.thm` 按钮，与 header 同步（828）。
- **学期与调课**（折叠）：
  - `#calinfo`：“第 1 周周一：YYYY-MM-DD（手动覆盖 / 来自教务校历）· 学期 · 共 N 周 · 今天第 N 周”。没有校历时显示“尚未读取校历：点右上角“刷新”自动获取开学日期。”
  - `#fm` 日期输入，`#savefm`“保存覆盖”，执行 `POST /api/settings {first_monday}`，日期必须是周一。
  - `#clrfm`“恢复教务校历”，执行 `{first_monday:""}`。
  - `#adj-on`“自动应用调课/停课”开关，执行 `POST /api/settings {apply_adjustments}`（756）。`#adj-info` 说明当前调课条数（`adjInfoText`，544）。
- **我的课表修改** `details #kb-edits-card`（391-394；757-765）：
  - `#kb-edits-sum` 摘要，`#kb-edits-list` 每条修改的文字说明（`kbOpText`）和删除按钮。
  - “导出备份”：`<a id="kb-export" href="/api/schedule/overlay" download="superjlu-schedule-edits.json">`。在 Android 上（763）改为：
    - fetch 文本，放进 `#kb-backup-text`（位于 `#kb-backup-box`）；
    - `navigator.canShare({files})` 为真时，用 `navigator.share` 分享文件；
    - `#kb-copy`“复制”（764）先试 `navigator.clipboard.writeText`，失败再试 `execCommand("copy")`。
  - “导入备份”：`#kb-import-btn` 触发 `<input type=file #kb-import>`，读取文本后由 `kbImportText` 解析，执行 `POST /api/schedule/overlay {action:"import", doc}`。
  - “粘贴备份内容”：`#kb-paste` 文本框加 `#kb-paste-ok`“导入”。
  - “恢复教务原样” `#kb-reset`（758）：先 `confirm("把本学期课表恢复成教务原样？你的修改会先收起来，马上可以「撤销恢复」。")`，再执行 `{action:"reset"}`。
  - “撤销恢复” `#kb-undo`（759）执行 `{action:"undo_reset"}`，仅在 `schedule_can_undo_reset` 为真时显示。
- **导出到手机日历**：`<a id="ics" href="/api/ics" download>`“导出”，说明“课前 15 分钟提醒”。处理函数 `exportIcs`（830）：
  - 非 Android：走原生下载；
  - Android：fetch 文本后先尝试 `SuperJLU.shareIcs(text)`，再尝试 `navigator.share`；同时原生 `DownloadListener` 也会拦截 `/api/ics`（见 5.1）。

**卡片 4（占位）**：`<!--BROWSER_PREFERENCES_CARD-->`（397，在 1249 替换）
- 卡片“外部浏览器”（1247）：
  - 说明“跟随系统默认浏览器，或指定一个应用。仅影响本应用。”；
  - 按钮 `<a id="browser-settings-button" href="superjlu://browser-settings">设置默认浏览器</a>`。
- 默认 `hidden`，只有 UA 含 `SuperJLU-Android` 时显示（1165）。
- 开关 `SHOW_BROWSER_PREFERENCES=True`（1245）。

**卡片 5（占位）**：`<!--ANDROID_EXTRAS_CARD-->`（398）“小组件与后台”（1246，在 1248 替换；`axInit`，1166）
- 只有 `window.SuperJLU.setLockNotify` 存在时显示。
- `#ax-pin`：添加桌面小组件，`data-pin` 取 0 今日、1 本周、2 下一节，调用 `SuperJLU.pinWidget(kind)`；仅在 `canPinWidget()` 为真时显示。
- `#ax-notify`“锁屏显示下一节课”开关，调用 `setLockNotify(bool)`；初始值来自 `lockNotifyEnabled()`。
- `#ax-battery` 调用 `requestBatteryExemption()`；`#ax-autostart` 调用 `openAutostartSettings()`；`#ax-hint` 显示 `backgroundHint()`。

**卡片 6：关于 `#ver-card`**（399-403；1191-1206）
- 内容：“版本 v`<span id="upd-v">`”（服务端注入）、`#upd-m` 状态、`#upd-go`“前往下载”（`has_update` 时显示，链接为 `j.url`）、`#upd-chk`“检查更新”、`#upd-tech`/`#upd-why`“详细原因”、`#upd-auto`“自动检查新版本”（存在 `jlu-update-auto`，值为 `on`/`off`）。
- 检查流程：
  - 页面加载 4 秒后，开启自动检查时调用 `updCheck(false)`，即 `GET /api/update`；关闭时调用 `/api/update?local=1`。
  - 手动检查调用 `?force=1`，25 秒超时。
  - 文案：“当前已是最新版本哦！”；失败时“暂时连不上 GitHub，稍后再试”。
- 有新版本时，导航“更多”按钮上加 `.upd-dot` 小圆点；进入“更多”后把 `latest` 记入 `jlu-update-seen` 并去掉圆点。不弹窗、不强制更新。
- 隐私声明：“数据与隐私：所有数据只保存在本机，不会上传到任何服务器。”

### 2.8 弹窗（`<dialog>`）

| id | 行 | 触发 | 内容与交互 |
|---|---|---|---|
| `#login` | 408-419；JS 1212-1240 | `#lgbtn`、会话条的“登录”、`openLogin(target)` | 见 2.9 |
| `#kb-dlg` | 420 | 点课程、添加课程、双击空白格 | `kbOpen` 或 `kbForm` 的内容 |
| `#room-detail` | 421 | 点教室卡片 | “所选时段空闲 · 以本次教务查询结果为准”；教室资料；全天逐节状态；“关闭教室详情” |
| `#grade-help-dialog` | 422-429 | 首次进成绩页、`#grade-help` | 见 2.2；“我知道了”关闭 |
| `#grade-save-dialog` | 430 | `#saveas` | “另存为自定义模板”：模板名称输入（placeholder“例如：软件学院保研”）、“取消”、“保存模板” |
| `#academic-confirm` | 431 | “请教务重新计算” | “让教务重新计算？……”、“暂不计算”、“确认重新计算” |
| `#toast` | 432 | `toast()` | 通知容器，不是 dialog |

另外还用到原生 `confirm()` 的地方：
- 切换模板时放弃修改（782）；
- 覆盖同名模板（788）；
- 删除模板（789）；
- 删除已保存账号（1219）；
- 课表删除和恢复（531）；
- `#kb-reset`。

Android 端需要 `TranscriptChromeClient` 才能让 `confirm()` 生效；订阅删除特意改用“点两次”。

### 2.9 登录流程 UI（`#login`，408-419；`LG` 状态机，1212-1240）

**状态** `LG = {step:"pw"/"cap"/"code", target:"jwxt"/"vpn", busy, retry, resendAt, acc:[用户名]}`

**打开** `openLogin(target)`（1223）
1. 还不知道 `LOGIN_MODE` 时先 `loadNetworkState`。
2. 决定目标：`target==="vpn"` 时标题为“校外登录 · WebVPN 与教务”，否则为“校园网登录 · 直连教务”（`#lgt`）。
3. `GET /api/login` 后填入 `saved_username`，渲染账号 chip `#lga`：点击切换账号，“×”删除账号（先 `confirm`，再 `DELETE /api/login/accounts/<u>`）。
4. 已登录或账号已保存时，密码框显示掩码 `PW_MASK`（8 个 •）。提交掩码时发送空密码，服务端据此使用已保存的密码（1228：`password:$("#lgp").value===PW_MASK?"":…`）。
5. 已登录时显示 `#lgok`“✓ SuperJLU 已登录，如需切换账号可直接修改”。

**表单** `#lg1`
- `#lgu` 账号，placeholder“邮箱前缀”，说明“账号是邮箱前缀（不是学号）…”。
- `#lgp` 密码。
- `#lgr`“记住我（会话失效时免输密码）”。

**步骤**（`lgSubmit`，1227-1231）
1. `pw`：`POST {prefix}start {username, password, remember}`。
   - `prefix` 是 `/api/login/` 或 `/api/vpn/login/`。
   - 返回 `step==="success"` 时进入 `lgDone`。
   - 否则进入 `cap`，并**自动**调用 `lgSendCode`（测试 `test_login_rooms_ux.py:22`）。
2. `cap`：`POST {prefix}send_code`。图形验证码由服务端自动识别，界面不显示。
   - 返回 `code_sent` 时进入 `code`，并设 `resendAt=now+60s`。
   - 返回 `retry` 时停在 `cap`，按钮显示“重新发送”。
3. `code`：显示 `#lg2`“✓ 账号密码已通过”和 `#lg3` 微信验证码输入框 `#lgw`（“到「智慧吉大」查看「统一身份认证」消息”）。
   - `POST {prefix}verify {wechat_code}`，成功后进入 `lgDone`。
   - `#lg-resend`“重新发送（Ns）”的倒计时由每秒一次的 `setInterval` 刷新（1238）。
4. 提交按钮 `#lgo` 的文字依次为“登录”、“发送微信验证码”或“重新发送”、“完成登录”。

**错误处理**
- 错误显示在 `#lge`。
- `lgPost`（1224）遇到 fetch 异常时，再探测 `/api/session`：
  - 后端还活着：“和 SuperJLU 后台的连接中断了（教务响应慢或被安全软件拦截），请再点一次重试”；
  - 否则：“SuperJLU 后台已经退出，请从托盘或开始菜单重新打开 SuperJLU 后再登录”。
- 网络类错误（`vpn_hint`、`network`，或正则 `/无法连接|连接超时|网络连接|NetworkError|校外|VPN/` 匹配）显示 `#lgvpn`：“连不上教务或统一认证时，请先在浏览器打开 <校园 VPN>…”。
- `can_connect_vpn` 为真（统一认证已通过、但教务直连不通）时：
  - 显示 `#lg-vpn-continue`“通过应用内 WebVPN 继续”，按钮转为主按钮；
  - 点击执行 `POST /api/network/vpn`，然后 `lgDone`，并在后台 `POST /api/login/cancel`（1232）。
- 错误含“重新输入账号密码”或“已失效”时，回到 `pw` 步骤。

**完成** `lgDone(result)`（1225）
1. `clearRoomCache`，关闭弹窗，设置 `LOGIN_MODE`。
2. 依次执行 `loadNetworkState` 和 `loadLinks`。
3. 如果是 vpn 目标且 `!jwxt_ready`：只给出警告，不刷新。
4. 否则：`lgInfo(true)`，把 `D.needs_bootstrap` 置为 true，执行 `fullRefresh({toastOnStart:"登录成功，正在刷新各页面…"})`，最后再 `loadNetworkState`。

**取消** `lgCancel`（1234）
- 触发：`#lgx`“取消”，或 Esc（`cancel` 事件）。
- 发送 `POST {prefix}cancel`，然后关闭弹窗。

**并发防护**：所有 `await` 之后都检查 `LG!==flow`，丢弃过时流程的结果。


## 3. 前端状态管理、缓存与离线策略

### 3.1 状态模型（全部是 `<script>` 顶层的可变全局变量，没有框架）

| 变量 | 行 | 含义 |
|---|---|---|
| `D` | 438 | `/api/data` 的完整快照（1.7），是唯一的“数据源” |
| `week` | 438 | 课表当前显示的周 |
| `include` (Set) / `current` / `dirty` / `gradeBase` / `gradeSort` | 438、556 | 成绩勾选集合、当前模板 id、是否有未保存修改、基础规则、排序 |
| `gradeSessionState` | 438 | `ok`、`expired`、`missing`、`unknown` |
| `gradeSyncing` / `gradeImporting` / `bootRefreshing` | 728、804、714 | 并发标志，用于防止重复请求 |
| `gradePinned` / `gradeCompact` | 574 | 吸顶状态 |
| `KB_CS` | 497 | 当前周可见的课程行，与 DOM 的 `data-i` 对应 |
| `academicBusy` / `academicJob` / `academicNotice` / `academicUpdating` / `academicPollTimer` | 672 | 学业重算任务 |
| `PF`、`PROG_ERR` | 648、669 | 培养方案筛选、刷新错误 |
| `RM`、`RR`、`RS`、`_rTouched`、`_rSync`、`RMETA`、`ROOM_*` | 843-1017 | 空教室表单模式、结果、排序、联动锁、全天缓存和队列 |
| `OA`、`OAQ`、`OAERR`、`OACH`、`OACHS`、`OAPREFS`、`OACAT`、`OAMANAGE`、`OAPICK` | 1096 | 通知 |
| `SITES`、`LINKN`、`LINKS_LAST`、`LINKS_PENDING` | 1152、1182 | 校园服务 |
| `LOGIN_MODE` / `ACTIVE_LOGIN_MODE` / `DEVICE_NET_HINT` / `LG` / `LOGGED` | 1157、1163、1212、1222 | 登录 |
| `UPD` | 1192 | 更新检查结果 |

**数据流**
1. 启动（1210）：`load()`（727）把 `/api/data` 赋给 `D`，执行 `renderAll()`，再请求 `/api/session`：
   - `logged_in` 且 `needs_bootstrap` 时执行 `fullRefresh()`，即全量同步；
   - 否则 `refreshGradeData(true)`，自动同步成绩，服务端 600 秒内跳过。
2. 写操作的返回：服务端返回完整快照或子集，前端整体替换 `D`，或用 `gradeRefreshSnapshot(prev,next)`（568）在导入模式下保留 5 个成绩键，然后 `renderAll()`。
   - 例外：`kbPost` 只合并课表的 8 个键。
3. `renderAll()`（705-712，1209 又包了一层）重建以下内容：离线徽章、会话条、小组件推送、更新时间、开学日期、学期下拉、课表网格、课表附加区、成绩筛选项、模板下拉、成绩表、考试、官方 GPA、学业、校历信息。**每次都是全量 innerHTML 重建**。
4. 统一请求封装 `api(path, body)`（441）：
   - 有 body 就发 POST JSON，否则 GET；
   - `network_error` 时把错误写到 `#network-summary`（“最近请求失败：…”）；
   - `session_expired` 时：执行 `clearRoomCache()`；site 为 jwxt 时设 `gradeSessionState="expired"`；响应里带快照就合并进 `D` 并标 `offline:true`；
   - `offline===true && ok!==false` 且状态为 200 或 401 时，当作成功返回；
   - 其他非 2xx 或 `ok:false` 时抛 `Error(j.error)`，并带上 `.payload` 和 `.connectionAction`；
   - **`r.json()` 没有 try**：响应是纯文本（403 forbidden、404 not found、5xx HTML）时，会抛出 `SyntaxError`，原始信息直接显示给用户（见 B11）。
5. 绕过 `api()`、直接用 `fetch` 的地方：
   - `loadSessions`（1154）、`loadDeviceNet`（1164）、`updCheck`（1200）、`lgPost`（1224）；
   - `subReq`（716）；
   - 成绩说明关闭（802）、`fullRefresh` 失败后的兜底 `/api/data`（726）；
   - 首帧偏好同步（12）、`lgCancel`（1234）。

### 3.2 缓存

**服务端（磁盘）**
- 课表、成绩、考试、校历、学业：一直缓存，直到下次成功同步时整体覆盖。同步失败时保留旧数据（测试 `test_adjust.py:140`、`test_ui_oa.py:244`）。
- 空教室元数据（校区、楼、类型、额外字段）：**永久**缓存，没有 TTL，界面也没有入口清除（`_cached`，ui.py:756-765）。
- 通知：
  - 列表在 `oa_notices.json` 和 `college_news.json`；
  - 正文在拉取后写回，`DETAIL_VERSION` 升级时重新拉取一次；离线时保留旧正文（测试 `test_article.py:167/178`）。
- 更新检查：`update_check.check` 带 TTL 的缓存，失败也缓存（测试 `test_update_check.py:35`）。

**服务端（内存）**
- `room_day_cache`：300 秒，最多 36 条，按会话作用域隔离。
- `room_day_warm`：60 秒。
- `_img_cache`：最多 48 张通知图片，超过后整表清空。

**前端（内存，刷新页面即失）**
- `ROOM_DAY_CACHE`（1017-1039）：最多 3 个作用域（`roomScopeKey` 由 mode、date、campus、building、kind、座位区间、extra 组成，不含节次）。单节记录 300000ms 过期。
  - `roomCachedResult` 能直接用已缓存的逐节记录**在本地求交集**，回答多节查询，标 `from_cache:true`。
  - 路由变化（1161）、登录（1225）或会话过期（441）时清空。
- `LINKS_LAST`：30 秒节流；`OACAT`：每次页面加载只取一次；`RMETA`：类型和字段只取一次，失败时重置。

**前端（持久）**：`localStorage` 加 `ui_prefs.json` 同步，见 3.3。

**页面本身**：所有响应都是 `Cache-Control: no-store`，没有 Service Worker 或 manifest，所以**没有前端离线壳**。后端进程不在时页面根本打不开；Android 后端在进程内，桌面端由托盘守护。

### 3.3 持久偏好：`localStorage` 与 `ui_prefs.json` 双写

首帧脚本（ui_page.py:12）：
1. 服务端注入 `window.__PREFS`。对其中每个 `jlu-*` 键，只要值与 `localStorage` 不同，就**用服务端的值覆盖 localStorage**。
2. 给 `Storage.prototype.setItem` 和 `removeItem` 打补丁：对 `localStorage` 的任何 `jlu-*` 写入，都用 `fetch('/api/prefs',{method:'POST',keepalive:true})` 同步 `{set:{k:v}}` 或 `{remove:[k]}`，错误静默忽略。
3. 设计目的（ui_prefs.py:1）：Android 和桌面端口会变化，WebView 的 localStorage 按 origin（含端口）隔离，换端口就丢；所以要落盘。

已知键：

| 键 | 值 | 写入处 | 服务端限制下是否安全 |
|---|---|---|---|
| `jlu-theme` | `light`/`dark`；跟随系统时删除该键 | 12（`__setTheme`） | 安全 |
| `jlu-grade-pinned` | `"true"`/`"false"` | 585 | 安全 |
| `jlu-grade-policy-v1` | `"1"` | 802 | 安全（另外 `settings.json.grade_help_seen` 也记了一份） |
| `jlu-room-view` | 值为 `table` 时用表格，其他（默认）用卡片 | 902 | 安全 |
| `jlu-room-favorites` | JSON 数组，最多 500 个双重编码的键 | 944-945 读，1006 写（`[...fav].slice(-500)`） | **超过 `MAX_VALUE=2048` 字符后服务端不再接受**，见 B3 |
| `jlu-update-auto` | `on`/`off` | 1202 | 安全 |
| `jlu-update-seen` | 版本号 | 1204 | 安全 |
| `superjlu.room.campus`（`RCKEY`） | `01`..`06` | 869 | **前缀不是 `jlu-`，不会同步**，端口一变就丢（B10） |

主题切换 `window.__setTheme(t)`（12）：
- 设置或移除 `<html data-theme>`；
- 更新两个 `<meta name=theme-color>`（`#tc-l`/`#tc-d`）的 `media` 和 `content`；
- 更新 `.thm button[aria-pressed]`；
- 写 `jlu-theme`；
- 调用 `__sjBars(t)`，进而调用 Android 的 `SuperJLU.setBars` 和 `setBarColors(bg, nav, dark)`；
- 同时监听 `matchMedia("(prefers-color-scheme: dark)")` 的变化。

### 3.4 离线策略（“教务会话失效”和“网络不通”是两种状态）

- **判定**：`cache_info.offline = 有任何缓存时间 && session_status.state != "ok"`（ui.py:478）。它只看本地状态文件，不探测网络。
- **展示**：`#offl` 徽章“⏏ 离线数据 · 更新于 …”。通知列表顶部也会插入同样的徽章（1099）。
- **会话过期**：
  - `/api/refresh` 会话过期时返回 401，但**仍附带 `snapshot` 和部分结果**，前端照常渲染（测试 `test_ux_session_ui.py:93`）。
  - 其他接口过期时返回 401 `{session_expired:true, site}`，前端只把状态标为过期，保留现有的 `D`。
- **网络失败**：返回 502 `{network_error:true, can_connect_vpn, ...cache_info}`，**不会把会话标为失效，也不会改动登录**（测试 `test_webvpn_route.py:202`）。
- **只读本地、可离线工作的接口**：`/api/data`、`/api/session`、`/api/sessions`、`/api/network/state`、`/api/oa/notices`、`/api/oa/channels`、`/api/prefs`、`/api/ics`、`/api/update?local=1`、成绩导入、模板、课表修改。
- **保活**：没有服务端定时任务。只有 Android 在前台时每 15 分钟调一次 `/api/session/keepalive`，必要时经 CAS 自动刷新会话（`refreshed_via_cas`）。桌面端没有保活。


## 4. 设计 token（主题、配色、字体、圆角、动效、断点）

### 4.1 颜色变量（ui_page.py:16-19）

| 变量 | 浅色（`:root`，16） | 深色（17 媒体查询 / 18 `[data-theme=dark]`） | 用途 |
|---|---|---|---|
| `--pri` | `#3b5bdb` | `#8ea2ff` | 主色：按钮、选中、链接 |
| `--pri-h` | `#3249c0` | `#a5b4ff` | 主按钮悬停 |
| `--pri2` | `#edf1ff` | `#1e2336` | 主色浅底：次按钮、选中底、`code` 底 |
| `--bg` | `#f6f7f9` | `#0e0f12` | 页面背景，同时是 theme-color 和 Android 状态栏色 |
| `--card` | `#fff` | `#17191e` | 卡片，同时是 Android 导航栏色 |
| `--card2` | `#fafbfc` | `#1c1f25` | 次级卡片 |
| `--txt` | `#16181d` | `#eceef2` | 正文 |
| `--sub` | `#6b7280` | `#9198a5` | 次要文字 |
| `--line` | `#e8eaee` | `#262a32` | 分隔线和边框 |
| `--ok` / `--ok2` | `#16a34a` / `#e9f7ee` | `#4ade80` / `#14261b` | 成功 |
| `--warn` / `--warn2` | `#c2710c` / `#fff4e5` | `#fbbf24` / `#2a2213` | 警告 |
| `--bad` / `--bad2` | `#dc2626` / `#fdeeee` | `#f87171` / `#2c1717` | 错误 |
| `--sh` | `0 1px 2px rgba(16,24,40,.04),0 1px 3px rgba(16,24,40,.06)` | `0 0 0 1px rgba(255,255,255,.03)` | 卡片阴影 |
| `--r` / `--r-sm` | `18px` / `12px` | 同 | 圆角 |
| `--room-color` | 由 JS 写入 | | 教室卡片分组色 |
| `--app-header-height` | 由 JS 写入（586） | | 吸顶偏移 |

- 深色模式的生效方式：`prefers-color-scheme:dark` 且 `:root` 没有 `data-theme`（17），或者 `:root[data-theme=dark]`（18）。`[data-theme=light]` 只设 `color-scheme:light`（19）。
- `<meta name=theme-color>`（9-10）：浅色 `#f6f7f9`，深色 `#0e0f12`。
- Android 系统栏（12 `__sjBars`，MainActivity）：状态栏用页面背景色，导航栏用卡片色。浅色为 `#f6f7f9` / `#ffffff`，深色为 `#0e0f12` / `#17191e`。

**写死的色板（没有 token 化，重写时建议收进 token）**
- 课表课程色 `COLORS`（JS 437）共 10 个，按课程名哈希取色：`#3b6fd4, #d4573b, #2e9e6a, #9b51e0, #d48a1e, #1f8fa8, #c2416f, #5b6bd6, #6b8e23, #b8572b`。
- 停课 `#8a9099`（500）。角标：“调”为 `#ffe08a` 底；“停”为白底加 `#b42318` 字；其他角标为 `rgba(255,255,255,.92)` 底加 `#333` 字（108-110）。
- 教室分组色 `[data-tone=1..9]`（201）：`#099a83, #9260dc, #df527e, #d58120, #189ebc, #b552bc, #629b30, #d46439, #6264d6`；默认 `#3b6ee8`。
- 其他零散值：`#fff` 出现 7 次，`#e0a106`、`#ddd`、`#140` 各 1 次。

### 4.2 字体与字号

- 正文（23）：
  - `font: 15px/1.6`；
  - 字体栈 `-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Source Han Sans SC", "Microsoft YaHei", system-ui, sans-serif`；
  - 开启 `-webkit-font-smoothing:antialiased`。
- 等宽（24）：`12.5px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`。
- 字号分布（统计 CSS 中的 `font-size`）：
  - 12px ×45、13px ×36、11px ×21、14px ×14、15px ×8、12.5px ×8、18px ×7、10px ×7、11.5px ×5、16px ×5；
  - 大号：`.big` 34px（学分）、`.gpa b` 26px、28px、24px、22px、21px。
  - **没有字号刻度 token**。
- 字重：600 ×23、650 ×13、700 ×8、450 ×5、550 ×4、680 ×3（h2 为 16px/680）、500 ×3、750 ×2（`.big`）、720。依赖可变字体的中间字重。

### 4.3 圆角、阴影、组件

- 圆角：
  - 胶囊 `999px` 用了 20 次：按钮、主题切换、chip、桌面导航胶囊；
  - `var(--r-sm)=12px` 11 次；`var(--r)=18px` 4 次（卡片）；
  - 10px ×6、6px ×6、8px ×5、99px ×4、50% ×4、11px ×2、16px ×2（登录弹窗）、14px（导航按钮）；
  - 移动端底部弹窗 `20px 20px 0 0`。
- `.btn`（32-35）：
  - 默认：胶囊，`padding:7px 14px`，14px/600，`--pri2` 底、`--pri` 字；
  - `.pri`：`--pri` 底白字，悬停为 `--pri-h`；
  - `.ghost`：`--card` 底加 `--line` 边框；
  - `:active` 时 `scale(.97)`，`:disabled` 时 `opacity:.55`。
- `.card`（41）：`--card` 底，圆角 `--r`，`padding:18px`，`margin-bottom:14px`，阴影 `--sh`，`1px --line` 边框。
- 导航（58-65）：
  - 移动端：底部通栏，背景 `color-mix(in srgb, var(--card) 90%, transparent)` 加 `backdrop-filter: blur(14px)`；
  - 宽度 ≥760px：居中悬浮胶囊，`bottom:18px`，阴影 `0 8px 30px rgba(16,24,40,.12)`；
  - 选中态：`--pri2` 底、`--pri` 字、字重 650。
- 登录弹窗（262-270）：圆角 16，宽 `min(92vw, 380px)`。
- 层级：`z-index` 只用了 4、5、6、100。

### 4.4 动效与无障碍

- `@keyframes`：
  - `sp`：旋转，用于加载圈；
  - `sk`：骨架屏背景平移；
  - `fi`：淡入加上移 4px；
  - `toast-in`：淡入加上移 8px。
- 过渡时长 0.1-0.4s，大多为 `.15s`。
- `@media(prefers-reduced-motion:reduce)`（257）关闭动画和过渡。
- ARIA 用法：`aria-pressed`（主题、登录方式、吸顶、筛选按钮）、`aria-sort`（成绩表头）、`role=radio / aria-checked`（校区）、`role=status / alert`、`aria-label`（课程块、成绩勾选）、`inert`（登录第一步完成后锁定账号密码区）。

### 4.5 断点

`max-width` 299 / 350 / 380 / 420 / 479 / 520 / 699 / 800 / 899 / 1099；`min-width` 521 / 640 / 760；另有 `hover:hover` 和 `pointer:coarse`。

主要切换点：
- 520 / 521：成绩吸顶条只在大于 520 时出现；
- 760：导航变成胶囊；
- 380：导航按钮压缩。

### 4.6 图标与品牌

- 导航图标是 Unicode 字符（▦ ◎ ◔ ⌂ ⏱ ✉ ☰），校园入口图标也是（▦ ₪ ✎ ✦ ⛨ ▤）。**没有图标字体或 SVG 图标集**。
- Logo：header 里内联 SVG（285）。另有 `/favicon.svg` 和 `/favicon.ico`，桌面托盘用 `assets/brand/superjlu.ico`（`desktop.ICON_REL`），Android 用同一标志（测试 `test_brand.py`）。


## 5. 与宿主的桥接点

### 5.1 Android（`android/app/src/main/java/cn/superjlu/app/MainActivity.java` 等）

**启动**（MainActivity.java:110-120）
1. 在后台线程中 `ensurePython()`（Chaquopy）。
2. 调用 `jlu_android.start(filesDir, versionName)`，它会：
   - 设置 `XDG_CONFIG_HOME=<filesDir>/config` 和 `SUPERJLU_APP_VERSION`；
   - 先尝试 `127.0.0.1:18765`，失败则用随机端口。
3. 调用 `jlu_android.auth_token()` 取令牌。
4. `openUi(url, token)`（238-245）用 `CookieManager.setCookie(url, "superjlu_t=<token>; Path=/; HttpOnly; SameSite=Strict")` 写入会话级 Cookie（没有 Max-Age），回调里加载 `url`；写入失败就加载 `url?t=<token>`。
5. 页面加载完（`onPageFinished`）后隐藏启动图 `R.id.splash`（105-107）。

**WebView 设置**（89-94）
- `setJavaScriptEnabled(true)`、`setDomStorageEnabled(true)`、`setAllowFileAccess(false)`。
- UA 末尾追加 `" SuperJLU-Android"`（92）。页面靠这个字符串判断宿主：
  - 加 `html.in-app` 类（ui_page.py:11）；
  - 链接不加 `target=_blank`（1173、1177）；
  - 显示浏览器偏好卡片（1165）；
  - 导出备份走分享（763）；
  - ICS 导出走原生（830）。

**JS Bridge**：`addJavascriptInterface(new PageBridge(), "SuperJLU")`（78），页面中为 `window.SuperJLU`。

| 方法（MainActivity.java 行） | 签名 | 作用 | 页面调用处（ui_page.py） |
|---|---|---|---|
| `appVersion`（329） | `() → String` | APK 的 versionName | 1196 `updVer` 兜底 |
| `setBars`（331） | `(theme: "light"/"dark"/"system")` | 设置状态栏和导航栏图标的明暗 | 12 `__sjBars` |
| `setBarColors`（338） | `(bg, nav, dark: boolean)` | 设置系统栏颜色和 `decorView` 背景 | 12 |
| `saveWidgetData`（350） | `(json)` | 写入 SharedPreferences `superjlu_widget.schedule_json`，刷新小组件和锁屏通知 | 704 `widgetPush`，每次 `renderAll` 都调用 |
| `lockNotifyEnabled`（354） | `() → boolean` | 读 `lock_notify` | 1166 |
| `setLockNotify`（358） | `(on)` | 开关锁屏“下一节课”常驻通知；API 33+ 时请求 `POST_NOTIFICATIONS` | 1166 |
| `requestBatteryExemption`（369） | `()` | 打开电池优化豁免 | 1166 |
| `openAutostartSettings`（373） | `()` | 打开厂商的自启动设置 | 1166 |
| `backgroundHint`（377） | `() → String` | 与厂商相关的后台提示文案 | 1166 |
| `canPinWidget`（381） | `() → boolean` | 是否支持 `requestPinAppWidget` | 1166 |
| `pinWidget`（383） | `(kind: 0/1/2)` | 请求把今日、本周或下一节小组件固定到桌面 | 1166 |
| `brandLabel`（390） | `() → String` | 品牌名称 | 页面未使用 |
| `shareIcs`（394） | `(body ≤ 2,000,000 字符)` | 交给 `presentIcs`；超长时 toast“导出失败” | 830 |

**小组件快照 `widgetExport(D)`**（697-703）
- 格式：`{v:1, first_monday:"YYYY-MM-DD", periods:{"1":["08:00","08:45"],…}, courses:[{name,location,teacher,weekday,start,end,weeks:[int]}], updated}`。
- 不含停课行，也不含成绩或账号信息。测试 `js_swipe_widget_test.js` 固定了输出。

**原生侧消费**（`WidgetUpdater.java`）
- 常量：
  - SharedPreferences `PREFS="superjlu_widget"`，键 `KEY_DATA="schedule_json"` 和 `KEY_NOTIFY="lock_notify"`；
  - 广播 `ACTION_TICK="cn.superjlu.app.WIDGET_TICK"`；
  - 通知渠道 `CHANNEL="next_class"`（“下一节课”，`IMPORTANCE_LOW`），`NOTIFY_ID=4201`（常驻）；
  - 小组件类型 `KIND_TODAY=0`、`KIND_WEEK=1`、`KIND_NEXT=2`，分别对应 `TodayWidget`、`WeekWidget`、`NextWidget`。
- 定时：用 `AlarmManager.setAndAllowWhileIdle(RTC)` 或 `setWindow(…, 10min)` 调度下一次刷新，不申请精确闹钟权限。
- `WidgetReceiver` 处理的广播：tick、开机、包替换、时间/日期/时区/语言变化。
- 清单中的权限：`INTERNET`、`ACCESS_NETWORK_STATE`、`RECEIVE_BOOT_COMPLETED`、`POST_NOTIFICATIONS`、`REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`；另有 `networkSecurityConfig`。

**URL 处理** `handle(Uri)`（485-494，`shouldOverrideUrlLoading`）
- `superjlu://browser-settings`：在 `BROWSER_SETTINGS_ENABLED` 为真时打开 `BrowserPicker.showSettings()`，即“默认浏览器”设置。浏览器偏好存在 `browser-preferences-v1`，模式有“每次询问”、“系统”和“应用内列表”。
- 主机为 `127.0.0.1` 或 `localhost`：留在 WebView 内，包括 `/api/sso/jump` 的 302，302 之后的外链由下一次 override 交给浏览器。
- 其他所有链接：交给 `BrowserPicker.open(u)`，打开外部浏览器或让用户选择。**这是页面唯一的自定义 URL scheme**。

**下载**（79-86）
- `DownloadListener` 只处理本机的 `/api/ics`：新开线程执行 `fetchAndShare`（248 起），带 `X-SuperJLU-Token` 头和 8s/20s 超时。
- 然后 `presentIcs` 经 `ExportProvider` 发出 `ACTION_SEND` 或 `ACTION_VIEW`，类型 `text/calendar`（308-315），1500ms 内防重。
- 其他下载（例如课表修改备份）被忽略，所以页面在 Android 上改用文本框加分享（763）。

**文件选择**：`TranscriptChromeClient.onShowFileChooser` 先用 `ACTION_OPEN_DOCUMENT`，失败再用 `GET_CONTENT`，类型 `*/*`，只接受 `content://`，用于成绩单和备份导入。这个 ChromeClient 同时让 `confirm()` 和 `alert()` 能工作。

**其他**
- 返回键：WebView 能后退就 `web.goBack()`（497-498）。
- 保活：`KEEPALIVE_MS=15min`（48）。只在前台运行，`onResume` 时也会触发一次。用 `HttpURLConnection` 发 `POST <base>api/session/keepalive`，带 `TOKEN_HEADER`（418-445；测试 `test_ui_token.py:206` 要求 `setRequestProperty(TOKEN_HEADER` 恰好出现 2 次）。
- 网络状态：Python 侧通过 Chaquopy 调用 Java `cn.superjlu.app.NetworkStatus.current()`，返回 `"transport|validated|captive"`（`netstatus.py`），用于 `/api/network/device` 和直连提示。
- 加密存储：`secure_store` 的 Android 后端通过 Chaquopy 调用 Java Keystore 包装类，密钥别名 `jlu-toolkit-storage`（1.10）。

### 5.2 Windows / 桌面（`jlu_toolkit/desktop.py`）

**入口**
- PyInstaller exe 的入口是 `packaging/superjlu_exe.py`，调用 `desktop.main()`。
- 源码运行时，`启动SuperJLU.cmd` 检查 `uv` 是否存在，然后执行 `uv run --extra captcha python start_local.py`（cmd:19）；`start_local.py` 调用 `desktop.start_server` 并打开浏览器。

**托盘** `run_tray(url, on_quit, opener)`（desktop.py:173-195）
- 使用 pystray，图标为 `resource_path("assets/brand/superjlu.ico")`（`ICON_REL`；打包后支持 `sys._MEIPASS`），由 Pillow 加载（`make_icon`）。
- 菜单两项：
  - “打开 SuperJLU”（`default=True`）：`_open` 调用 `main` 传入的 `open_ui(url)`，即 `webbrowser.open(launch_url(url, token))`；
  - “退出”：`on_quit()` 然后 `icon.stop()`。
- 悬停提示为 `"SuperJLU · <url>"`，不含令牌。
- 缺少 pystray、Pillow 或图标时返回 False，`main` 改为前台运行：在 stdout 打印带令牌的地址，然后等待 Ctrl+C（230-234）。

**单实例**（87-109、198-206）
- 优先读 `desktop.json` 中的端口，否则检查 8765。
- 用 `is_running` 识别：看 Server 头是否包含 `SuperJLU-UI` 或 `JLUToolkitUI`。
- 已有实例时只打开 `launch_url(url_for(old))`，此时会读取令牌文件。

**浏览器打开**：用 `webbrowser.open` 打开系统默认浏览器，失败只记日志（227-229）。

**端口绑定**：`_bind` 在 Windows 上设 `allow_reuse_address=False`（120），否则两个进程能绑同一端口，就无法检测“端口被占用”。

**日志**：写入 `config_dir()/desktop.log`；500 错误由 `logging.getLogger("superjlu.desktop")` 记录（ui.py:1629）。

### 5.3 通知

- **锁屏“下一节课”**：仅 Android。由前端 `saveWidgetData` 推送数据，原生侧发出 `next_class` 渠道的常驻通知；页面开关是 `#ax-notify`。
- **通知订阅提醒**：`oa_subscribe.notify(title, body)`（oa_subscribe.py）依次尝试：
  1. `plyer.notification`；
  2. `termux-notification`；
  3. Windows 的 PowerShell WinRT Toast；
  4. `notify-send`。
  
  **它只会在 CLI `jlu-toolkit oa watch [--interval 30] [--once]`（cli.py:198-207 定义参数，985 调用 `watch_once`）中被调用**。Web UI、Windows 托盘和 Android 都没有接入，桌面托盘也没有气泡通知。
- **应用内提示**：只有 toast（`#toast`）和导航上的小圆点（`.upd-dot`）。

### 5.4 微信小程序

`wechat/` 目录是独立实现，有自己的 `wechat/tests/*.test.js`（例如 `api.test.js`、`direct.test.js`）。它不经过 `ui.py` 和 `ui_page.py`，不在本报告范围内，没有阅读。重写时需要单独盘点。

### 5.5 浏览器与 SSO 跳转（宿主无关）

- `/api/sso/jump` 的作用：用应用内保存的 CAS TGT 为目标站点签发一次性的 `ST` 票据，然后 302 让**外部浏览器**完成登录。
- 设计原则（`sso.py` 文档）：只有 302 的 Location 里会带票据；状态文件只记录枚举值；不导出 Cookie。
- 目标站点：
  - `SSO_TARGETS`：`jwxt`、`ilearn`（经 `jwcidentity` 第三方登录）、`vpn`；
  - `BROWSER_TARGETS` 另加 `pay`（只是浏览器跳转，不签票）。
- 结果写入 `config_dir()/browser-handoff.json`，由 `/api/links` 的 `handoff` 字段带回前端。文案（`sso.MESSAGES`）：
  - `issued`：“已发起免登跳转”；
  - `missing`：“没有可用的统一认证会话，请返回「更多 → 登录」重新登录后重试。”；
  - `expired`：“统一认证会话已过期，…”；
  - `network`：“连接学校认证服务失败，…已保留应用内会话和本地数据。”；
  - `unconfirmed`：“学校没有返回有效的登录票据，尚未完成免登。可重试或在网站独立登录。”


## 6. 可疑 bug 与性能瓶颈

说明：
- “已确认”表示能从代码或 git 历史直接推出；“推断”表示有逻辑依据但没有实际运行验证。整个任务要求只读，所以**全部问题都没有运行复现**。
- 严重度：高 = 用户可见功能失效或数据丢失；中 = 特定条件下出错或有安全隐患；低 = 体验或代码卫生问题。

### 6.1 功能 bug

| # | 严重度 | 位置 | 问题 | 证据与理由 | 状态 |
|---|---|---|---|---|---|
| B1 | 高 | ui_page.py:499（课表格子生成）+ 752 `kbAddAt` + 777 | **双击或连点空白格添加课程完全失效**。格子 `<div class="cell">` 没有 `data-d` 和 `data-p`，`kbAddAt` 里 `+el.dataset.d` 得到 NaN，`kbBlankSeed(NaN,…)` 返回 null，于是静默不响应。触摸连点的判定键 `el.dataset.d+"\|"+el.dataset.p` 恒为 `"undefined\|undefined"`，所有格子共用一个键。界面上却一直提示“双击添加课程”（`.cell.hint::after`）和“双击空白格添加这一节”（297）。 | git 历史：提交 `c3472ff`（2026-10-22，“双击空白格添加课程”）加入了 `data-d="${d}" data-p="${p}" title="双击添加课程"`；合并提交 `02bfb6a`（2026-10-28，“merge: 将 main（含 v1.2.4–v1.2.7）并入 feat/jwxt-meta”）的 `^1` 没有这些属性、`^2` 有，合并结果没有，回归由此引入，直到 HEAD 都存在。测试只覆盖纯函数 `kbBlankSeed`（`js_schedule_edit_test.js:17-24`）和文案（`test_android_ui_polish.py:19`），没有测 DOM 接线。 | 已确认 |
| B2 | 高 | ui.py:1318-1332（只有 CRUD）；oa_subscribe.py:152 `record_matches`、210 `watch_once`；cli.py:985 | **关键词订阅在 App 里永远不会命中**。唯一写入 `oa_matches.json` 的是 `record_matches`，它只被 `watch_once` 调用，而 `watch_once` 只被 CLI `oa watch` 调用。`/api/oa/refresh` 和 `/api/oa/notices` 都不做匹配。页面文案（722）却写“添加订阅后，打开通知页或点「更新」时会检查是否有新消息。”Android 和 Windows 宿主也都没有调度 watch。 | 全仓 grep `record_matches\|watch_once` 只有上述调用 | 已确认 |
| B3 | 高 | ui_page.py:12（首帧覆盖逻辑）+ 944-945 / 1006 `jlu-room-favorites`（读/写）+ ui_prefs.py:29、53 `MAX_VALUE=2048` | **空教室收藏超过约 33-40 个后会丢失**。收藏键要经过两层 JSON 编码，每个约 50-60 字符；按真实楼名估算，33 到 40 个就会超过 2048 字符。超过后 `ui_prefs.update` 静默忽略这次 set，服务端保留旧值；下次打开页面时首帧脚本发现 `localStorage` 与 `__PREFS` 不同，**用服务端的旧值覆盖本地**。结果是此后新增或删除的收藏在重开 App 后都会回退。 | 逻辑链完整；阈值是用代码键格式加示例楼名算出来的 | 已确认（逻辑），未运行 |
| B4 | 中 | ui.py:1346-1462 `do_GET`、1334-1344 `do_DELETE`；1318-1332 `_oa_sub` | **GET 和 DELETE 没有兜底异常处理**（POST 有，在 1612-1630）。`/api/data`（CSV 或 JSON 损坏、`UnicodeDecodeError`、`PermissionError`）、`/api/links`、`/api/ics` 等一旦抛错，`BaseHTTPRequestHandler` 只打印 traceback 然后断开连接，前端收到的是 `TypeError: Failed to fetch`；如果发生在启动阶段，页面显示“加载失败”。另外 `_oa_sub` 用 `startswith("/api/oa/subscriptions")` 判断，`/api/oa/subscriptionsX` 能通过这一步，但 `oa_subscribe.api` 会返回 `None`，接着 `code, obj = None` 抛 `TypeError`。POST 时 `_oa_sub` 在 try 之外调用（1469），同样没有兜底。 | 代码结构 | 已确认（结构） |
| B5 | 中 | ui_page.py:827 `#clrfm`、829 `#savefm` | 在“文件预览”（导入成绩）模式下保存或恢复开学日期，会**悄悄切回教务成绩**。这两个处理直接执行 `D=await api(...)` 再 `await load()`；`load()` 请求 `/api/data` 时不带 `grade_source`，也没有经过 `gradeRefreshSnapshot`，而其他写入路径（756、726、678）都用它保留导入视图。`#clrfm` 还缺少 try/catch，失败时产生未处理的 Promise rejection，没有任何提示。 | 代码对比 | 已确认 |
| B6 | 中 | ui_page.py:1124-1128 `#oa-man-save` | 在“＋管理学院”里保存后，**用户之前用 ‹ › 调好的频道顺序被重置**。代码算出了 `order` 变量却没有使用，实际提交的是 `order:newOrder=[...enabled]`：校内 OA 在前，学院按目录顺序排在后面。 | 未使用的变量 | 已确认 |
| B7 | 中 | ui.py:375-382 `save_settings` | `first_monday==""` 时提前 return，同一请求体里的 `apply_adjustments` 和 `grade_help_seen` 被丢弃。现有 UI 不会组合发送，属于潜在问题，但重写时接口语义要修正。 | 代码 | 已确认 |
| B8 | 中 | ui.py:145-150 `Store._write_json`；jwxt.py:1534-1565 CSV 导出 | `settings.json`、`schemes.json`、`scheme_rules.json`、`schedule_overlay.json`、`imported_grades.json` 以及三个 CSV 都是直接覆盖写，不是原子写。进程在写入中途被杀（例如 Android 后台回收、托盘退出）时会留下损坏文件；`_json` 读到 `JSONDecodeError` 就返回默认值，**之后下一次写入会把用户的课表修改或模板永久清空**。对比：`ui_prefs.json` 和 `ui_token` 都是 tmp 加 `os.replace` 的原子写。 | 代码 | 推断 |
| B9 | 低 | ui_page.py:503 + 710 | `renderGrid` 在没有课程时每次都往网格后面插入 `<p id="noc">`，只有 `renderAll` 会删除它。上一周和下一周（751）、本周（765）、`kbPost`（526）、`#kb-next-go`（744）这些路径只调用 `renderGrid`，会叠出多段“还没有课表数据”，还造成重复 id。 | 代码 | 已确认 |
| B10 | 低 | ui_page.py:866 `RCKEY="superjlu.room.campus"` | 键名前缀不是 `jlu-`，所以不会同步到 `ui_prefs.json`。Android 端口回落到随机端口时、桌面端 8765 被占用改用随机端口时，origin 变化，上次选择的校区就会丢失（ui_prefs 正是为了解决这个问题，见 ui_prefs.py:1）。 | 代码 | 已确认 |
| B11 | 低 | ui_page.py:441 `api()` | `await r.json()` 没有 try。遇到 403 `forbidden`（Host 不对，例如用局域网 IP 或别名访问）、404 `not found` 或纯文本响应时，会抛 `SyntaxError: Unexpected token…`，原文直接作为错误显示。 | 代码 | 已确认 |
| B12 | 低 | ui_page.py:380 vs 1185 | “验证教务”按钮第一次点击后，文字永久变成“验证应用内教务会话”。 | 代码 | 已确认 |
| B13 | 低 | ui_page.py:638 `cd()` | 考试一开始就显示“✓ 已结束”，因为用的是 `start` 而不是 `end`；服务端 `exams.upcoming` 用的是 `end`。倒计时也只在 `renderAll` 时更新，60 秒定时器不刷新它。 | 代码 | 已确认 |
| B14 | 低 | ui.py:1464-1610 | POST 路由用 `self.path == "/api/…"` 匹配，查询串没有剥离；GET 剥离了。带 `?x` 的 POST 会 404。 | 代码 | 已确认 |
| B15 | 低 | ui.py:756-765 `_cached`、536-548 | 空教室元数据永久缓存，没有 TTL，也没有清除入口；学校改了楼名或类型后无法更新。缓存文件损坏时 `json.loads` 抛 `JSONDecodeError`（它是 ValueError 的子类），返回 400，并显示“Expecting value: line 1…”这种技术性文案，因为它绕过了 `showRoomFailure` 的正则过滤。 | 代码 | 已确认（逻辑） |
| B16 | 低 | ui_page.py:337（节次输入 1-14）vs 905（全天视图 1-12）vs 839（`DEF_PERIODS` 只有 11 节）vs ui.py:614-631（服务端 1-12） | 节次范围不统一。选第 13、14 节时，`roomCachedResult` 直接返回 null（1033），并且没有默认时间可以换算。 | 代码 | 已确认 |
| B17 | 低 | ui_page.py:674-677 | 学业重算任务的 `progress` 字段从不显示，长任务（最多 120 秒）只有一行文字。 | 代码 | 已确认 |
| B18 | 低 | web_login.py:106/126/164/172 | `cancel()` 和 `start`、`send_code`、`verify` 共用 `self._lock`，这把锁在网络请求和验证码 OCR 期间一直持有。用户在“发送中…”时点取消，取消请求会一直阻塞到前一个请求结束。 | 代码 | 已确认（结构） |
| B19 | 低 | ui.py:1180-1183 | `login`、`vpn_login`、`academic_job` 是每个服务进程的单例，同一时间只支持一个登录流程。两个标签页同时登录时会互相覆盖步骤（例如 A 的 `send_code` 用的是 B 的 `start` 状态）。 | 代码 | 推断 |
| B20 | 低 | ui.py:486-514 | `/api/refresh`（`sync_all` 写 CSV 时不持锁）和 `/api/grades/refresh`（持 `store.lock` 写）可以并发执行，两者都会写 `grades.csv`，服务端没有互斥。前端的 `bootRefreshing` 和 `gradeSyncing` 是两个独立的标志，挡不住这种情况。 | 代码 | 推断 |

### 6.2 安全相关（本机威胁模型：其他本地程序或同机 App）

| # | 严重度 | 位置 | 问题 |
|---|---|---|---|
| S1 | 中 | ui.py:1283 Cookie 没有绑定端口 | Cookie 的作用域是主机，不区分端口。`superjlu_t` 会随浏览器发往**任何** `127.0.0.1:*` 服务。用户只要在同一浏览器里打开过别的本地服务（开发服务器、其他工具），对方就能在请求头里拿到令牌。令牌是持久的（`ui_token` 文件，有效期一年），拿到后就能访问全部 API，包括成绩、登录和 SSO 票据。 |
| S2 | 中 | desktop.py:87-109、205；ui.py:108-110 | 判断“已有实例”只看 `Server` 响应头。本地恶意程序可以抢先监听 8765 并伪造 `Server: SuperJLU-UI`，SuperJLU 第二次启动时就会把 `/?t=<持久令牌>` 发给它。另外，`?t=` 这个 URL 会进入浏览器历史；在没有托盘时，`serve()` 和 `desktop.main` 会把带令牌的地址打印到 stdout（ui.py:1656，desktop.py:233）。 |
| S3 | 低 | ui.py:98-104 | 令牌文件先写 tmp、再 chmod 0600，中间有一个短暂的、权限为默认 umask 的窗口。 |
| S4 | 低 | ui.py:116-120 `_token_ok` | 只取第一个名为 `superjlu_t` 的 Cookie。另一个本地端口如果种了同名 Cookie，取决于浏览器的排序，可能导致认证失败（DoS）。 |
| S5 | 信息 | ui_page.py:1146 | 通知正文直接 `innerHTML = i.html`，CSP 是 `script-src 'unsafe-inline'`，所以内联事件处理器会执行。安全性完全取决于服务端 `article.clean_html` 的白名单重建（article.py:15-80，丢弃所有非白名单属性）。按目前的实现风险低；重写时如果换了清洗库，必须保持“白名单重建”的语义。 |

### 6.3 性能瓶颈

| # | 位置 | 问题 |
|---|---|---|
| P1 | ui.py:409-446 `snapshot` | **每次 `/api/data`、以及大多数 POST 的返回都要构建完整快照**，内容包括：<br>• 解析 3 个 CSV，其中成绩 CSV 要解析 2 次（`self.grades()` 和 `grade_records` 里各一次）；<br>• `timetable.view`：解析课表 CSV、合并调课、叠加 overlay；<br>• 调课关闭时，`adjustments_info` 再读一次课表 CSV 并重算调课（ui.py:190-191）；<br>• `settings()` 读 3 次、`calendar()` 读 3 次、`current_term()` 读多次；<br>• **4 次 AES-GCM 解密，每次都去钥匙串或 Keystore 取一次密钥**：`plan_courses.json` 2 次、`official_gpa.json`、`completion.json`。前提是对应的 `.enc` 文件存在：`SecretFile.load` 在 `enc_path.is_file()` 为真时，每次都调用 `_get_key(create=False)`（secure_store.py:281-285），没有缓存；文件不存在或是明文时不取密钥；<br>• `jwxt.session_status()` 和 `needs_bootstrap` 的文件检查。<br>macOS 钥匙串和 Android Keystore 的 unwrap 都是毫秒到几十毫秒级的跨进程或 JNI 调用。连保存模板、切换调课开关这样的小操作也要付这整套代价。 |
| P2 | ui_page.py:705-712 `renderAll` | 每次写操作之后都全量 innerHTML 重建所有标签页的 DOM，包括不可见的标签；成绩表、学业树、考试、课表全部重画。 |
| P3 | ui_page.py:704 `widgetPush` | 每次 `renderAll` 都把课表 JSON 推给 Android，触发 SharedPreferences 写入、3 种小组件重绘、通知更新和 Alarm 重新调度，即使课表没有变化。 |
| P4 | ui.py:814-839 `notice_img` | 图片代理同步占用请求线程。OA 图片没有大小上限（只有学院图片有 5MB 上限，与 docstring 不符）。内存缓存最多 49 张，超过 48 张时整表清空，没有字节上限。图片多的通知会并发打开很多线程（`ThreadingHTTPServer` 不限制线程数）。 |
| P5 | ui.py:1308 `_json` | `json.dumps(ensure_ascii=False)` 一次性序列化完整快照，HTTP/1.0 不复用连接。在本机影响小，但完整快照的体积会随成绩条数、培养方案大小线性增长。 |
| P6 | ui_page.py:1238 | 页面整个生命周期内，每秒运行一个 `setInterval` 检查登录弹窗是否打开；另外每 60 秒一个“下一节课”定时器（748）。开销很小，但原生实现时应改成事件驱动。 |
| P7 | ui_page.py:1187-1188 | 在“更多”页时，`focus` 和 `visibilitychange` 都会**强制** `loadLinks()`，绕过 30 秒节流。Android 前后台切换时会同时触发，`LINKS_PENDING` 能去重这一对，但每次切回前台都至少有一次 `/api/links` 加 `/api/sessions` 请求。 |

### 6.4 死代码与冗余（重写时不必迁移）

| 位置 | 名称 | 说明 |
|---|---|---|
| ui_page.py:436、440 | `LEVEL`、`point()` | 等级制换算表，其中`不及格:0`，与说明里的 55 不一致；已被服务端 `grade_calculator` 取代 |
| ui_page.py:890 | `roomColorLayout` | 未使用 |
| ui_page.py:922 | `roomDayMatches` | 未使用 |
| ui_page.py:1156 | `stBadge` | 未使用 |
| ui_page.py:1174-1176 | `serviceActions`、`serviceHelp`、`serviceResult` | 页面不调用，但 `js_campus_services_test.js` 抽取并测试了它们 |
| ui.py:1505 | `/api/rooms/day-period` | 页面不调用 |
| ui.py:1513 | `/api/network/direct` | 页面不调用 |
| ui.py:1523 | `/api/rooms/campuses` | 只有 `ui_check` 调用 |
| ui.py:1436 | GET `/api/login/accounts` | 页面用 `/api/login` |
| ui.py:1398 | GET `/api/oa/prefs` | 页面不调用 |
| ui.py:1365 | GET `/api/prefs` | 页面不调用 |
| ui_page.py:1209 | `renderAll` 外面再包一层 | 冗余，`renderSession` 在 705 已经调用过 |
| ui_page.py:865 vs ui.py:531-533 | `CAMPUSES` | 前后端各维护一份（测试 `test_rooms.py:170` 要求两者一致） |
| ui_page.py:802 | `jlu-grade-policy-v1` 与 `settings.grade_help_seen` | 同一事实记录两处 |


## 7. 文案字符串清单（迁移用）

**抽取方法**
- 对 `ui_page.py` 全文（1-1249 行）用脚本抽取所有含汉字的文本片段，包括：
  - `<title>`（13）；
  - CSS 的 `content:"…"`（如 99 行“双击添加课程”、109-110 行角标“改 自 调 停”）；
  - header 的副标题（285 行，只去掉了 Logo SVG 的长 `d=` 路径）。
- 在 `<` `>` 引号 反引号 `{}` 处切分，去掉以 `/*` 或 `//` 开头的注释片段，按首次出现去重。第 1 行模块 docstring 也会被抽到。
- 对 `ui.py`、`overlay.py`、`desktop.py` 抽取含汉字的字符串字面量。

**格式**：`行号 文案`，条目之间用 ` ¦ ` 分隔。模板插值处被切断，例如“已同步当前账号的 ¦ 门教务课程。”，中间原本是 `${count}`。重复的文案只在第一次出现时列出。CSS 的 `content:"…"` 文案（如“双击添加课程”）归在“通用”组。

**建议**：重写时抽成 i18n 资源，键名按“标签页.组件.用途”组织。服务端错误文案（7.10）目前直接透传给 UI，应改成“错误码 + 前端文案”。

### 7.1 通用 / 外壳 / 主题 / 启动（head、header、导航、toast、离线、会话条、刷新）（61 条）

1 单页应用（内联 CSS/JS，无外部依赖）。 ¦ 13 SuperJLU · 吉大人的一站式服务 ¦ 99 双击添加课程 ¦ 109 改 ¦ 109 自 ¦ 109 调 ¦ 110 停 ¦ 285 吉大人的一站式服务 ¦ 286 外观 ¦ 286 跟随系统 ¦ 286 浅色 ¦ 286 深色 ¦ 287 正在刷新 ¦ 287 强制重新获取全部数据，包括学业和培养方案；不会请求教务重算 ¦ 287 强制刷新 ¦ 290 正在读取本地数据… ¦ 407 课表 ¦ 407 成绩 ¦ 407 学业 ¦ 407 教室 ¦ 407 考试 ¦ 407 更多 ¦ 436 优秀 ¦ 436 良好 ¦ 436 中等 ¦ 436 通过 ¦ 436 不通过 ¦ 441 最近请求失败： ¦ 441 登录会话已过期，请在「更多 → 登录」中重新登录 ¦ 694 未知时间 ¦ 695 登录失效或网络不通，显示的是本机缓存 ¦ 695 ⏏ 离线数据 · 更新于 ¦ 706 更新于 ¦ 711 第 1 周周一： ¦ 711 手动覆盖 ¦ 711 来自教务校历 ¦ 711 · 共 ¦ 711 · 今天第 ¦ 711 尚未读取校历：点右上角“刷新”自动获取开学日期。 ¦ 713 缓存 ¦ 713 · 成绩 ¦ 713 · 考试 ¦ 713 · 校历 ¦ 713 · 学业总览 ¦ 713 · 培养方案明细 ¦ 726 刷新中… ¦ 726 已刷新： ¦ 726 刷新失败 ¦ 726 刷新失败： ¦ 726 （已显示部分： ¦ 727 正在同步教务数据… ¦ 727 首次同步教务数据中… ¦ 727 自动同步失败： ¦ 729 ⟳ 同步中… ¦ 729 正在使用已保存的登录会话同步教务成绩… ¦ 729 已同步当前账号的 ¦ 729 门教务课程。 ¦ 729 教务成绩已同步 ¦ 729 同步失败，保留本机成绩缓存： ¦ 729 同步失败： ¦ 1210 加载失败

### 7.2 课表（含课表修改、调课说明、下一节课）（115 条）

295 第 1 周 ¦ 295 本周 ¦ 297 ＋ 添加课程 ¦ 297 点一节课可以修改或隐藏，双击空白格添加这一节 ¦ 477 本学期没有更多课程 ¦ 478 周 ¦ 478 一二三四五六日 ¦ 479 第 ¦ 479 节 ¦ 481 正在上 ¦ 481 未命名课程 ¦ 481 · 还剩 ¦ 481 分钟 ¦ 485 今天 ¦ 486 明天 ¦ 488 下一节 ¦ 494 一 ¦ 494 二 ¦ 494 三 ¦ 494 四 ¦ 494 五 ¦ 494 六 ¦ 494 日 ¦ 503 还没有课表数据，点右上角「刷新」同步 ¦ 507 课程名 ¦ 507 教师 ¦ 507 开始节 ¦ 507 结束节 ¦ 513 周（ ¦ 513 单 ¦ 513 双 ¦ 513 周） ¦ 516 添加了「 ¦ 516 所有周 ¦ 516 不上 ¦ 516 改为 ¦ 517 教务更新了这门课 ¦ 517 这条修改暂未生效 ¦ 517 这条修改已损坏 ¦ 518 删掉这条修改 ¦ 518 保留为自定义课 ¦ 520 教务 ¦ 520 停课 ¦ 520 你自己添加的课 ¦ 520 你改过的课（教务原来是 ¦ 520 教务课表 ¦ 527 本周停课 ¦ 527 这节课第 ¦ 527 周不上，其他周照常。关闭「更多 → 学期」里的「自动应用调课/停课」可按原始安排显示。 ¦ 527 关闭 ¦ 528 修改 ¦ 528 本周不上 ¦ 528 删除这门课 ¦ 530 周的「 ¦ 530 」已标记为不上 ¦ 531 撤销你对这门课的修改，恢复教务原样？ ¦ 531 删除你添加的「 ¦ 531 在你的课表里隐藏「 ¦ 531 」的所有周？刷新课表也不会再出现，可以在「更多 → 我的课表修改」里恢复。 ¦ 532 已恢复教务原样 ¦ 532 已删除 ¦ 536 上课周 ¦ 536 全选 ¦ 536 单周 ¦ 536 双周 ¦ 536 清空 ¦ 536 修改范围 ¦ 536 只改本周（第 ¦ 537 添加课程 ¦ 537 修改「 ¦ 537 已按空白格填好： ¦ 537 。填写课程名即可保存，星期、节次和周次还能改。 ¦ 537 待定 ¦ 537 从 ¦ 537 到 ¦ 537 保存 ¦ 540 请填写课程名 ¦ 540 结束节不能早于开始节 ¦ 541 请至少选择一周 ¦ 542 已保存，刷新课表也不会覆盖 ¦ 544 已关闭：课表按教务原始安排显示。 ¦ 544 本学期有 ¦ 544 处调课/停课已经显示在课表上：带「调」字的是调过来的课，灰色带「停」字的是停掉的课，点开能看到原来的安排。 ¦ 544 本学期的调课已经包含在课表里了。 ¦ 544 刷新课表时会一起读取调课、停课；读不到也不影响课表和登录。 ¦ 547 有 ¦ 547 条课表修改需要你看一下 ¦ 549 本学期你改了 ¦ 549 处课表，刷新课表不会覆盖这些修改。 ¦ 549 你还没有修改过课表。在课表里点一节课就能修改或隐藏，也可以点「＋ 添加课程」，或双击空白格按这一节添加。 ¦ 549 其他学期还有 ¦ 549 处修改，已经保存，不会显示在本学期课表里。 ¦ 550 撤销 ¦ 552 好的，不再提醒 ¦ 552 已保留为自定义课 ¦ 552 已删掉这条修改 ¦ 554 这不是课表修改备份 ¦ 554 备份已导入 ¦ 738 登录后同步课表 ¦ 738 还没有课表 ¦ 738 点右上角刷新 ¦ 739 刷新后显示下一节课 ¦ 741 重新登录 ¦ 747 登录已过期 ¦ 756 已开启，调课会显示在课表上 ¦ 756 已关闭，课表按教务原始安排显示 ¦ 758 把本学期课表恢复成教务原样？你的修改会先收起来，马上可以「撤销恢复」。 ¦ 759 已撤销，你的修改回来了 ¦ 761 无法读取这个文件 ¦ 762 请先粘贴备份内容 ¦ 763 读取备份失败 ¦ 763 SuperJLU 课表修改备份 ¦ 764 已复制，可以粘贴到聊天或备忘录里保存 ¦ 764 复制失败，请长按文字手动复制 ¦ 767 2.5 倍竖直分量，且速度够快（≥0.3px/ms，≤900ms）。返回 1=下一周，-1=上一周，0=不切换。

### 7.3 成绩（含成绩说明 / 另存模板弹窗、导入）（195 条）

301 成绩与绩点 ¦ 301 教务成绩 ¦ 301 成绩统计吸顶 ¦ 301 取消吸顶 ¦ 301 已吸顶 ¦ 301 成绩帮助 ¦ 302 加权成绩 ¦ 302 加权绩点 ¦ 302 计入学分 ¦ 302 已选 0 门，共 0 门课程 ¦ 302 已选 / 全部课程；通过类和零学分课程不参与加权 ¦ 302 计入课程 ¦ 304 桌面实时成绩统计 ¦ 305 实时成绩统计 ¦ 308 计算模板 ¦ 308 另存为自定义模板 ¦ 308 恢复模板选择 ¦ 308 删除 ¦ 309 未保存 ¦ 309 查看规则与课程调整 ¦ 310 搜索课程名称、性质或学期 ¦ 310 搜索课程 ¦ 310 学期筛选 ¦ 310 全部学期 ¦ 310 ⟳ 同步教务成绩 ¦ 310 返回教务成绩 ¦ 311 默认显示当前登录账号的教务成绩。 ¦ 312 成绩数据核对 ¦ 313 ⚲ 高级筛选 ¦ 314 学期（可多选） ¦ 315 课程性质（可多选） ¦ 316 成绩范围 ¦ 316 最低 ¦ 316 最低成绩 ¦ 316 最高 ¦ 316 最高成绩 ¦ 317 绩点范围 ¦ 317 最低绩点 ¦ 317 最高绩点 ¦ 318 学分范围 ¦ 318 最低学分 ¦ 318 最高学分 ¦ 319 计入状态 ¦ 319 全部 ¦ 319 已计入 ¦ 319 已排除 ¦ 320 成绩状态 ¦ 320 及格 ¦ 320 不及格 ¦ 320 成绩无法换算 ¦ 320 缺失绩点 ¦ 320 未标注性质 ¦ 321 重置筛选 ¦ 322 批量调整全部课程，不受列表筛选影响 ¦ 322 计入全部课程，不受列表筛选影响 ¦ 322 全部计入 ¦ 322 排除全部课程，不受列表筛选影响 ¦ 322 全部排除 ¦ 322 追加计入所有有学分的必修课程 ¦ 322 计入必修 ¦ 324 其他方式 · 文件导入（可选） ¦ 324 无需登录即可导入 Excel / CSV 成绩单并在本地计算；重新打开页面会回到当前账号的教务成绩。 ¦ 324 导入成绩单 ¦ 324 查看已导入成绩 ¦ 326 成绩列表 ¦ 326 计入 ¦ 326 课程 ¦ 326 性质 ↕ ¦ 326 学分 ↕ ¦ 326 成绩 ↕ ¦ 326 绩点 ↕ ¦ 326 学期 ↕ ¦ 327 筛选只改变列表显示；上方结果始终统计所有已勾选课程。 ¦ 422 成绩帮助（适用于吉林大学） ¦ 422 关闭成绩帮助 ¦ 423 不同学院保研政策和奖学金政策不同。请先核对本学院当年规则，调整计入课程，再点击「另存为自定义模板」。内置模板仅供起步参考，不代表官方统计。 ¦ 424 内置模板 ¦ 424 保研加权： ¦ 424 排除选修、 ¦ 424 限选 ¦ 424 、通用学术英语、体育、军事理论、军事训练。 ¦ 424 奖学金加权： ¦ 424 只计必修，排除英语、体育、军事训练；军事理论计入。 ¦ 424 所有课程： ¦ 424 计入全部有学分课程。 ¦ 425 计算与导入 ¦ 425 成绩、绩点分别按学分加权。等级成绩：优秀 95、良好 85、中等 75、及格 65、不及格 55。教务课程优先用单科绩点，缺失时按原程序规则估算并标注；导入成绩单缺少绩点时显示「—」。无法识别的成绩会标注，计入时按 0 分处理，请核对后再使用结果。 ¦ 426 支持 Excel / CSV（最多 5 MB），中英文表头、标题行和多工作表。导入数据只保存在本机，独立于教务数据，可随时返回教务成绩。自定义模板保留基础规则及手动选择，新增课程按基础规则计入。 ¦ 427 核对与恢复模板 ¦ 427 「需要核对的数据」可筛选无法换算的成绩、缺失绩点或未标注性质的课程，点击已选条件可取消筛选，不改变计入状态。手动调整后，成绩和绩点下方显示相对当前模板已保存选择的差值；任一结果缺失时显示「—」。点击「恢复模板选择」撤销当前模板下的临时调整，自定义模板原有的增减课程会保留。 ¦ 428 筛选与批量操作 ¦ 428 搜索、高级筛选和排序只控制显示。「全部计入」「全部排除」作用于整份成绩单，不受当前筛选影响；「计入必修」追加计入所有有学分的必修课程。点击列标题切换降序、升序和默认顺序。 ¦ 429 学院官网与政策查询 ¦ 429 正在读取学院官网… ¦ 429 到学院官网搜索以下关键词寻找方案，点击可复制： ¦ 429 免试 ¦ 429 推荐优秀应届本科毕业生免试攻读研究生 ¦ 429 推免 ¦ 429 我知道了 ¦ 430 保存基础规则与当前的手动计入 / 排除。新增课程按基础规则选择。 ¦ 430 模板名称 ¦ 430 例如：软件学院保研 ¦ 430 保存模板 ¦ 555 保研加权（不含限选课程） ¦ 555 奖学金加权 ¦ 555 所有课程 ¦ 565 保研加权 ¦ 565 所有课程加权 ¦ 566 基于 ¦ 566 的自定义模板。 不同学院政策不同，请核对当年规则。 ¦ 566 计入所有有学分课程。 ¦ 566 不同学院政策不同，请核对当年规则，调整后另存为自定义模板。 ¦ 567 正在预览文件： ¦ 567 成绩单 ¦ 567 。无需登录即可计算，教务成绩已保留。 ¦ 567 登录会话已过期 ¦ 567 尚未登录 ¦ 567 ，无法同步教务成绩；仍可导入成绩单并在本地计算。 ¦ 567 默认显示当前账号的教务成绩；登录后会自动同步，也可导入成绩单在本地计算。 ¦ 569 未标注 ¦ 584 开启吸顶 ¦ 584 吸顶 ¦ 592 需要核对的数据 ¦ 592 筛选查看，不改变课程计入状态 ¦ 592 门 ¦ 592 已选 ¦ 592 门成绩无法换算，当前按 0 分计入加权成绩，请先核对。 ¦ 592 无法换算的课程勾选后会按 0 分计入加权成绩，请先核对。 ¦ 592 门缺少绩点，加权绩点暂显示 —。 ¦ 592 部分课程未标注性质，请核对内置模板的计入范围。 ¦ 596 较模板 ¦ 596 与当前模板「 ¦ 596 」的已保存选择对比 ¦ 596 ；当前或模板结果缺失，无法比较 ¦ 598 已恢复「 ¦ 598 」的课程选择 ¦ 601 的自定义模板 ¦ 603 的自定义模板。 ¦ 603 部分课程未标注性质，请手动核对计入范围。 ¦ 609 未标注学期 ¦ 610 展开其余 ¦ 610 门课程 ¦ 610 等 ¦ 610 门课 ¦ 611 当前选择基于 ¦ 611 （旧模板未记录基础规则，以所有课程对照） ¦ 611 增加了 ¦ 611 减少了 ¦ 611 与基础模板一致，暂无课程增减。 ¦ 613 自定义模板 ¦ 618 暂无选项 ¦ 620 还没有成绩数据，请先导入成绩单或从教务刷新 ¦ 626 门，共 ¦ 627 成绩与绩点按学分加权 · ¦ 627 使用成绩单提供的绩点；缺失时显示 — ¦ 627 优先使用教务单科绩点；标有「估算」的课程按原程序规则换算；通过类不参与加权 ¦ 627 门成绩无法换算，已按 0 分计入，请核对 ¦ 627 门使用估算绩点 ¦ 629 文件预览 ¦ 629 当前账号 · 教务成绩 ¦ 631 ● 有未保存的修改，另存模板后可重复使用 ¦ 631 显示 ¦ 633 项条件 ¦ 635 通过类 · 不参与加权 ¦ 635 成绩无法换算 · 计入时按 0 分 ¦ 635 估算 ¦ 635 没有符合筛选条件的课程，请调整或重置筛选 ¦ 635 还没有成绩数据，导入成绩单或从教务刷新后即可计算 ¦ 636 导入说明 · ¦ 636 项 ¦ 782 当前选择尚未保存，切换模板会放弃这些修改。继续？ ¦ 788 请使用其他模板名称 ¦ 788 已存在同名模板，覆盖它？ ¦ 788 已保存自定义模板： ¦ 789 删除自定义模板「 ¦ 789 已删除模板 ¦ 797 官网入口暂不可用，请到学院官网查询当年政策。 ¦ 803 已复制到剪贴板 ¦ 803 已复制到剪贴板： ¦ 803 复制失败，请手动复制关键词 ¦ 807 正在导入，请稍候 ¦ 808 页面正在读取本地数据，请稍后重试 ¦ 809 请选择 .xlsx、.xls 或 .csv 成绩单 ¦ 810 成绩单超过 5 MB ¦ 811 将切换至新导入的成绩单，当前课程选择请先保存为模板。继续？ ¦ 812 导入中… ¦ 813 无法读取成绩单 ¦ 813 已导入 ¦ 813 门课程，无需登录即可在本地计算 ¦ 814 导入失败： ¦ 821 请切换到「成绩」页后导入成绩单 ¦ 821 请每次只导入一份成绩单 ¦ 825 当前课程选择尚未保存，切换前请先保存为模板。继续？ ¦ 825 正在预览导入文件 ¦ 825 已返回当前账号的教务成绩

### 7.4 学业（76 条）

431 让教务重新计算？ ¦ 431 教务会重新统计你已修过的课程和学分。完成后，SuperJLU 会自动更新这里的数据。 ¦ 431 如果你刚在教务网站上计算过，只需点「从教务更新」，不用再次计算。 ¦ 431 暂不计算 ¦ 431 确认重新计算 ¦ 644 教务官方统计 ¦ 644 吉大教务暂未提供「学分绩点统计」接口；成绩里若含教务单科绩点，会显示其学分加权结果。 ¦ 645 只读 ¦ 645 按教务单科绩点计算 ¦ 645 来自教务「学分绩点统计」 ¦ 647 教务官方 GPA ¦ 652 培养方案课程 ¦ 652 门 · 已修 ¦ 652 已修 ¦ 652 · 在修 ¦ 652 在修 ¦ 652 · 未修 ¦ 652 未修 ¦ 652 未通过 ¦ 652 状态 ¦ 652 修读学期 ¦ 652 课程性质/类别 ¦ 655 课程号 ¦ 655 学分 ¦ 655 学时 ¦ 655 性质 ¦ 655 考试类型 ¦ 655 开课单位 ¦ 656 无符合筛选的课程 ¦ 657 未归入课组的课程 ¦ 657 全部课程 ¦ 663 (按课程) ¦ 663 差 ¦ 664 本学期已选（培养方案里没有列出，课组以教务为准） ¦ 664 替代/认定课程 ¦ 664 课组号不在方案课组树中 ¦ 664 无课组号 ¦ 665 未归组课程 ¦ 670 学业总览 ¦ 670 培养方案明细 ¦ 670 登录已过期，请到「更多 → 账号」重新登录后再刷新。 ¦ 670 登录已过期，这次没有更新。 ¦ 670 教务暂时没有返回数据 ¦ 671 培养方案明细： ¦ 671 培养方案明细没有刷新成功 ¦ 671 学业完成没有刷新成功 ¦ 671 部分内容可能是上次保存的数据。 ¦ 671 重试 ¦ 673 暂无记录 ¦ 674 学业数据 ¦ 674 从教务更新 ¦ 674 重新计算 ¦ 674 更新到本机 ¦ 674 教务计算于 ¦ 674 教务已有新的计算结果，点「从教务更新」即可查看。 ¦ 674 在教务网站计算过了？点「从教务更新」。课程仍不完整时，可让教务「重新计算」。 ¦ 674 学业数据已更新 ¦ 675 暂时连不上程序，尚未确认计算结果。请稍后再打开学业页查看，不要重复提交。 ¦ 677 已请求教务重新计算，请稍候… ¦ 678 正在从教务更新学业数据… ¦ 678 已从教务更新学业数据。 ¦ 678 更新没有完成，已保留原有数据。请检查网络或重新登录后再试。 ¦ 683 还没有学业完成数据，点右上角“刷新” ¦ 685 培养方案 ¦ 685 ✓ 已满足毕业学分 ¦ 685 还差 ¦ 685 已选（含在修） ¦ 685 学分 · ¦ 687 课组树 ¦ 687 个课组 · 课程已归组 ¦ 689 各类课程 ¦ 689 类未完成 ¦ 689 全部完成 ¦ 689 按成绩推算 ¦ 689 已完成 ¦ 690 暂时没有课组明细，只显示总学分。点右上角「刷新」重新同步培养方案；如仍不显示，说明教务没有返回你所在专业的课组数据。

### 7.5 空教室（133 条）

330 空教室 ¦ 331 校区 ¦ 331 学校校区 ¦ 332 时间 ¦ 334 日期 ¦ 335 星期 ¦ 335 周一 ¦ 335 周二 ¦ 335 周三 ¦ 335 周四 ¦ 335 周五 ¦ 335 周六 ¦ 335 周日 ¦ 336 周次 ¦ 336 如 6 或 6-8 ¦ 337 节次 ¦ 337 起始节次 ¦ 337 结束节次 ¦ 338 自习时间 ¦ 338 开始时间 ¦ 338 结束时间 ¦ 340 快捷 ¦ 340 上午 ¦ 340 下午 ¦ 340 晚上 ¦ 342 地点 ¦ 344 教学楼 ¦ 345 教室类型 ¦ 347 隐藏实验室、机房、语音室等专用教室 ¦ 347 屏蔽特殊教室（实验室、机房等） ¦ 349 座位数与更多条件 ¦ 351 上课座位数 ¦ 351 不限 ¦ 351 上课座位数下限 ¦ 351 上课座位数上限 ¦ 352 考试座位数 ¦ 352 考试座位数下限 ¦ 352 考试座位数上限 ¦ 354 加载中… ¦ 355 查询空教室 ¦ 357 需要已保存会话；结果实时来自教务，自动翻页取全。 ¦ 358 查询未成功 ¦ 358 检查登录方式 ¦ 359 空教室查询结果 ¦ 421 关闭教室详情 ¦ 421 所选时段空闲 · 以本次教务查询结果为准 ¦ 421 教室资料 ¦ 838 DEF_PERIODS 必须在顶部 IIFE 调用 periodsToStudy() 之前初始化，否则 const TDZ 会让整页脚本中断，#boot 永远不消失。 */ ¦ 845 用户手动改过日期或节次后不再覆盖。 */ ¦ 848 已按现在的时间选好 ¦ 848 节，可以直接查询，也可以自己改。 ¦ 858 最后改的是日期就按日期查；改的是周次/星期就按周次查（支持 6-8 这样的多周）。 */ ¦ 865 前卫校区 ¦ 865 南岭校区 ¦ 865 新民校区 ¦ 865 朝阳校区 ¦ 865 南湖校区 ¦ 865 和平校区 ¦ 870 esc(c.name.replace(/校区$/, ¦ 873 元数据中没有其它检索字段 ¦ 875 教室名称 ¦ 878 未命名教室 ¦ 879 ).trim(),shortCampus=campus.replace(/(?:校区|校园)$/u, ¦ 884 前卫- ¦ 886 const inferred=/^.+?(?:教学楼|综合楼|实验楼|楼)(?=[\s\-—–_·]*[A-Za-z0-9]|[\s\-—–_·]+[^\s\-—–_·])/u.exec(name);if(inferred)strip(inferred[0]); ¦ 889 );if(/阶梯|阶教/.test(kind))return true;if(/普通|平面/.test(kind))return false;return /阶梯|阶教/.test(String(room.name|| ¦ 901 周 周 ¦ 901 · 第 ¦ 920 时间未提供 ¦ 931 所选时段空闲 ¦ 931 跨周结果不推断单日后续状态 ¦ 932 今日无后续 ¦ 932 所选时段后，今日已无第 1–12 节以内的后续节次 ¦ 934 下节空闲 ¦ 934 节空闲；全天信息可点开查看 ¦ 934 下节无空闲 ¦ 934 节未查到空闲记录，不等同于确认正在上课 ¦ 934 后续待查 ¦ 934 节尚未获取，点开卡片可查看并重试 ¦ 941 const tiered=roomIsTiered(r),known=/普通|平面/.test(String(r.kind|| ¦ 955 全天 12 节分别显示：绿色为空闲，灰色为无空闲记录，虚线为尚未确认。 ¦ 956 教室全名 ¦ 956 查询日期 ¦ 956 查询节次 ¦ 956 空闲日期 ¦ 956 空闲节次 ¦ 956 空闲时间 ¦ 957 未提供 ¦ 964 正在确认各节状态 · ¦ 964 /12 节已确认 ¦ 964 全天 12 节状态已确认 ¦ 964 /12 节已确认，剩余节次尚未获取 ¦ 964 重试未获取节次 ¦ 964 / 4 节空闲 ¦ 964 节未确认 ¦ 964 空闲 ¦ 964 无空闲记录 ¦ 964 确认中… ¦ 964 未获取 ¦ 978 当日已确认空闲 ¦ 978 ，查看具体节次 ¦ 982 取消收藏 ¦ 982 收藏 ¦ 982 座 ¦ 982 座位未提供 ¦ 989 查询结果展示方式 ¦ 989 表格 ¦ 989 卡片 ¦ 990 排序 ¦ 990 改为降序 ¦ 990 改为升序 ¦ 990 升序 ↑ ¦ 990 降序 ↓ ¦ 991 只看收藏 ¦ 992 阶梯教室 ¦ 992 普通教室 ¦ 992 /普通|平面/.test(r.kind|| ¦ 992 普通及其他教室 ¦ 992 间 ¦ 994 间空教室 ¦ 994 · 已屏蔽特殊教室 ¦ 995 没有符合条件的空教室 ¦ 995 没有收藏的教室 ¦ 995 所选时段空闲 · 外部状态仅指下一节；全天仪表盘点开查看。 ¦ 995 所选多周均空闲 · 点开查看教室资料。 ¦ 1041 全天空闲记录未获取完整 ¦ 1043 部分节次未获取 ¦ 1063 部分节次未获取，未确认的节次已单独标出，可重试。 ¦ 1073 查询未成功，请稍后重试。 ¦ 1073 |尝试：|cxkxjs|Traceback/i.test(original)||original.length ¦ 1073 空教室查询失败，请检查网络或在「更多 → 登录」切换登录方式后重试。 ¦ 1073 已保留上次查询结果。 ¦ 1078 查询中…

### 7.6 考试（7 条）

360 考试倒计时 ¦ 638 已结束 ¦ 638 天 ¦ 638 小时 ¦ 639 时间待定 ¦ 641 · 座位 ¦ 642 暂无考试安排数据（刷新后若教务已发布会显示在这里）

### 7.7 通知（含订阅）（74 条）

364 选你的学院 ¦ 365 选一个学院后，顶部会自动加上它的通知入口；以后还能随时增减。也可以先跳过，只看校内通知。 ¦ 367 先跳过 ¦ 367 开始使用 ¦ 369 通知 ¦ 369 从学校拉取最新通知 ¦ 369 ⟳ 更新 ¦ 372 搜索标题或发文单位（本地筛选） ¦ 372 全部单位 ¦ 373 学校 OA 可经校园网或学校 VPN 访问；校外可登录 ¦ 373 学校 WebVPN ↗ ¦ 373 查看原站。登录时选择「校外 WebVPN」后，OA 通知同步也会经应用内 WebVPN；校园网直连模式下走直连。学院官网通知可直接访问，独立更新；数据只读并保存在本机。 ¦ 374 正在读取通知… ¦ 375 关键词订阅 ¦ 375 读取中… ¦ 718 当前版本还没有订阅功能，请更新 SuperJLU 后再试。 ¦ 718 读取订阅失败： ¦ 720 按关键词（标题匹配）和发文单位订阅，只在本机保存。 ¦ 720 关键词，逗号分隔，如 讲座,补考 ¦ 720 发文单位（可选，逗号分隔） ¦ 720 添加 ¦ 721 单位： ¦ 721 全部栏目 ¦ 721 还没有订阅规则。 ¦ 722 最近命中 ¦ 722 置顶 ¦ 722 命中「 ¦ 722 暂无命中。添加订阅后，打开通知页或点「更新」时会检查是否有新消息。 ¦ 723 请填写关键词 ¦ 723 已添加订阅 ¦ 723 当前版本还没有订阅功能，请更新 ¦ 724 确认删除 ¦ 1099 读取通知失败 ¦ 1099 学校 OA 可经校园网或学校 VPN 访问；当前通道为校外 WebVPN 时同步也会走应用内 WebVPN。学院通知可独立更新。 ¦ 1103 学院官网暂未连通 ¦ 1104 条 ¦ 1104 · 更新于 ¦ 1104 官网入口 ¦ 1105 打开学院官网查看通知 ¦ 1105 该学院暂不支持自动抓取列表。 ¦ 1105 打开官网 ↗ ¦ 1105 暂无可用链接 ¦ 1106 还没有消息 ¦ 1106 点右上角「更新」从学院官网拉取最新通知。 ¦ 1106 还没有通知 ¦ 1106 点右上角「更新」从校内通知拉取最新通知。 ¦ 1107 没有符合条件的通知 ¦ 1107 换个关键词或单位试试。 ¦ 1108 未知单位 ¦ 1112 前移 ¦ 1112 后移 ¦ 1118 读取学院目录失败： ¦ 1120 · 官网 ¦ 1121 勾选学院以加入顶部快捷栏；可抓取的学院会加入通知栏目，其余以官网入口显示。 ¦ 1121 收起 ¦ 1129 已更新信息源 ¦ 1131 正在加载学院列表… ¦ 1134 暂无学院目录 ¦ 1137 已跳过，可随时点 ＋ 添加学院 ¦ 1137 已保存你的学院 ¦ 1138 校内通知 ¦ 1142 正在读取… ¦ 1143 ‹ 返回 ¦ 1143 读取失败 ¦ 1145 打开原文 ↗ ¦ 1145 在 OA 中打开 ↗ ¦ 1146 暂时没有正文 ¦ 1146 i.detail_error&&/打开原文/.test(i.detail_error)? ¦ 1146 可点上方打开原文查看。 ¦ 1147 附件 ¦ 1150 更新中… ¦ 1150 请打开学院官网查看 ¦ 1150 学院官网暂未连通，已保留本地通知 ¦ 1150 已更新通知

### 7.8 更多（校园服务、账号、连接检测、设置、备份、日历、Android 卡片、关于）（120 条）

380 校园服务 ¦ 380 刷新 ¦ 380 验证教务 ¦ 381 账号 ¦ 382 登录后同步课表、成绩和考试。 ¦ 382 连接方式 ¦ 382 校园网直连 ¦ 382 校外 WebVPN ¦ 383 连着校园网时选这个。 ¦ 384 登录并同步 ¦ 384 当前： ¦ 385 目前仅支持本科生教务，研究生暂不支持。 ¦ 386 连接检测 ¦ 386 看看现在能不能连上学校网站。 ¦ 386 检测连接 ¦ 388 设置 ¦ 390 学期与调课 ¦ 390 手动设置开学日期 ¦ 390 保存覆盖 ¦ 390 恢复教务校历 ¦ 390 自动应用调课/停课 ¦ 391 我的课表修改 ¦ 392 导出备份 ¦ 392 导入备份 ¦ 392 恢复教务原样 ¦ 392 撤销恢复 ¦ 393 把下面的内容复制下来保存好（比如发给自己），换手机后用「粘贴备份内容」恢复。 ¦ 393 复制 ¦ 394 粘贴备份内容 ¦ 394 把之前复制的备份内容粘贴到这里 ¦ 394 导入 ¦ 395 导出到手机日历 ¦ 395 课前 15 分钟提醒 ¦ 395 导出 ¦ 399 关于 ¦ 400 版本 v ¦ 400 前往下载 ¦ 400 检查更新 ¦ 401 详细原因 ¦ 402 自动检查新版本 ¦ 403 数据与隐私：所有数据只保存在本机，不会上传到任何服务器。 ¦ 827 已恢复为教务校历 ¦ 829 已保存 ¦ 830 请先刷新以读取校历 ¦ 830 导出中… ¦ 830 导出失败 ¦ 830 吉大课表 ¦ 830 没有可以打开课表的应用 ¦ 830 导出 iCal (.ics) ¦ 1153 已登录 ¦ 1153 已过期 ¦ 1153 未登录 ¦ 1153 未知 ¦ 1156 VPN 登录状态已保存 ¦ 1156 登录状态已保存 ¦ 1156 需在浏览器登录 ¦ 1156 网站独立登录 ¦ 1158 在家、用流量或热点时选这个。 ¦ 1158 切换方式并登录 ¦ 1158 重新登录 / 切换账号 ¦ 1161 最近成功连接： ¦ 1161 直连 ¦ 1168 手机网络 ¦ 1168 校外提示 ¦ 1168 检测不验证登录状态，也不会切换「校园网直连／校外 WebVPN」。学校 OA 直连未通不影响学院通知。 ¦ 1168 检测不验证登录状态。学校 OA 未连通不会影响学院通知。若教务直连失败而 WebVPN 门户可达，可到「更多 → 登录」改选「校外 WebVPN」。 ¦ 1169 正在检测实际 HTTPS 入口，不读取账号或改变登录状态… ¦ 1169 检测于 ¦ 1169 服务 ¦ 1169 连接 ¦ 1169 说明 ¦ 1169 可达 ¦ 1169 未连通 ¦ 1169 系统 HTTPS ¦ 1169 技术信息（反馈问题时可附上） ¦ 1174 打开 VPN 网页 ↗ ¦ 1174 直接打开 ↗ ¦ 1174 打开 ↗ ¦ 1174 经 WebVPN 打开 ↗ ¦ 1175 浏览器 VPN 登录说明 ¦ 1176 上次 ¦ 1176 免登 ¦ 1176 结果待确认 ¦ 1178 经 WebVPN ¦ 1179 校外可点「经 WebVPN」 ¦ 1179 校外需先连校园 VPN ¦ 1179 VPN 已登录 ¦ 1179 应用内： ¦ 1179 上次免登： ¦ 1179 有浏览器 VPN 登录说明 ¦ 1180 免登未成功 ¦ 1181 没有可显示的入口。 ¦ 1183 读取失败： ¦ 1183 ；保留原显示，可点击刷新重试。 ¦ 1185 验证中… ¦ 1185 应用内教务会话验证通过；外部浏览器登录仍需在打开网站后确认。 ¦ 1185 未能验证应用内会话 ¦ 1185 验证应用内教务会话 ¦ 1194 当前已是最新版本哦！ ¦ 1194 暂时连不上 GitHub，稍后再试 ¦ 1194 页面没拿到版本信息，请稍后重试 ¦ 1199 有新版本 v ¦ 1199 ，可随时下载，不更新也能照常使用。 ¦ 1199 已是最新版本 ¦ 1203 正在检查… ¦ 1244 # Android 原生设置保存应用内默认；桌面端保持 hidden，由 loadNetworkState 按 UA 显示。 ¦ 1246 小组件与后台 ¦ 1246 长按桌面 → 小组件 → SuperJLU ¦ 1246 添加今日 ¦ 1246 添加本周 ¦ 1246 添加下一节 ¦ 1246 锁屏显示下一节课 ¦ 1246 允许后台运行 ¦ 1246 自启动设置 ¦ 1246 桌面列表里找不到小组件时，用上方「添加」按钮。 ¦ 1246 锁屏显示是一条常驻通知，不是锁屏小组件。 ¦ 1246 最近任务里给本应用加锁需手动操作。 ¦ 1247 外部浏览器 ¦ 1247 跟随系统默认浏览器，或指定一个应用。仅影响本应用。 ¦ 1247 设置默认浏览器

### 7.9 登录弹窗与流程（44 条）

409 登录统一身份认证 ¦ 409 ✓ SuperJLU 已登录，如需切换账号可直接修改 ¦ 409 账号是邮箱前缀（不是学号）。登录状态加密保存在本机，下次打开不用重登。 ¦ 410 邮箱前缀 ¦ 411 密码 ¦ 412 记住我（会话失效时免输密码） ¦ 413 ✓ 账号密码已通过 ¦ 413 微信验证码会发到「智慧吉大」的「统一身份认证」消息；若未收到可点「重新发送」。 ¦ 414 微信验证码（到「智慧吉大」查看「统一身份认证」消息） ¦ 414 重新发送 ¦ 417 通过应用内 WebVPN 继续 ¦ 418 取消 ¦ 418 登录 ¦ 1214 统一认证已通过，教务直连不可达。请点下方「通过应用内 WebVPN 继续」，无需重发验证码；校外请改用「校外 WebVPN」登录。 ¦ 1214 连不上教务或统一认证时，请先在浏览器打开 ¦ 1214 校园 VPN ¦ 1214 登录，连上后再点「登录」重试。本工具不会代填 VPN 账号。 ¦ 1214 连不上教务或统一认证时，请先到「更多 → 校园服务」打开校园 VPN 并登录，连上后再点「登录」重试。本工具不会代填 VPN 账号。 ¦ 1216 重新发送（ ¦ 1216 验证码未收到？倒计时结束后可重发。 ¦ 1216 未收到或已过期时可重新发送。 ¦ 1217 发送微信验证码 ¦ 1217 完成登录 ¦ 1219 删除该账号及其保存的密码 ¦ 1219 删除账号 ¦ 1219 删除已保存的账号 ¦ 1219 （连同密码）？ ¦ 1219 删除失败 ¦ 1219 ＋ 其他账号 ¦ 1222 ✓ 已登录 ¦ 1222 登录已过期，请重新登录。 ¦ 1223 校外登录 · WebVPN 与教务 ¦ 1223 校园网登录 · 直连教务 ¦ 1224 和 SuperJLU 后台的连接中断了（教务响应慢或被安全软件拦截），请再点一次重试 ¦ 1224 SuperJLU 后台已经退出，请从托盘或开始菜单重新打开 SuperJLU 后再登录 ¦ 1225 WebVPN 已连接，但教务尚未验证，请重试登录或同步。 ¦ 1225 登录成功，正在刷新各页面… ¦ 1225 登录成功，刷新失败： ¦ 1226 微信验证码已发送 ¦ 1226 发送失败，请重试 ¦ 1228 发送中… ¦ 1230 验证码不正确 ¦ 1231 ;if(e.canConnectVpn||p.vpn_hint||p.network||/无法连接|连接超时|网络连接|NetworkError|校外|VPN/i.test(e.message|| ¦ 1231 if(/重新输入账号密码|已失效/.test(e.message))LG.step=

### 7.10 服务端 `ui.py` 字符串（错误、提示、页面片段；含少量 docstring）

5 方案名 ¦ 5 学期|课程 ¦ 33 空教室查询 ¦ 33 校区加载 ¦ 34 全天空闲加载 ¦ 36 教学楼加载 ¦ 36 教室类型加载 ¦ 37 查询条件加载 ¦ 37 成绩同步 ¦ 38 教务同步 ¦ 38 会话检查 ¦ 48 安全连接验证失败，请检查设备时间和网络后重试。 ¦ 50 请在「更多 → 登录」选择当前网络对应的方式，登录后重试。 ¦ 51 {action}失败，请检查网络或在「更多 → 登录」切换登录方式后重试。 ¦ 88 读取（缺失或损坏时生成）本地接口令牌，文件权限 0600。 ¦ 109 打开界面用的地址：服务端校验 ?t= 后种 Cookie，再 302 回不带令牌的 /。 ¦ 157 教务原课表（schedule.csv，刷新整份覆盖；不含调课）。 ¦ 170 教务课表 + 调停课（设置开着时）；个人修改叠加在它之上。 ¦ 213 同学看到的课表 = 教务 + 调停课 + 个人修改（日历导出等都用这个；不含灰显的停课）。 ¦ 245 没有可以撤销的恢复操作 ¦ 251 未知的课表修改操作 ¦ 288 未标注 ¦ 294 通过 ¦ 303 必修 ¦ 310 无效的成绩单 ¦ 314 成绩单编码无效 ¦ 316 成绩单超过 5 MB ¦ 334 手动覆盖优先，否则用教务校历。 ¦ 341 方案名不能为空 ¦ 343 请使用其他模板名称 ¦ 345 未知的基础模板 ¦ 347 无效的课程选择 ¦ 386 第一周起始日必须是星期一 ¦ 460 本地还缺课表/成绩/考试/校历/学业任一缓存时，登录后应自动全量刷新。 ¦ 471 {offline, cached_at, needs_bootstrap}：教务会话不可用但本地有缓存时 offline=True。只读本地。 ¦ 487 用已保存会话拉取全部数据；不做交互登录。 ¦ 526 没有已保存的会话，请在「更多 → 登录」中登录 ¦ 531 前卫校区 ¦ 531 南岭校区 ¦ 532 新民校区 ¦ 532 朝阳校区 ¦ 533 南湖校区 ¦ 533 和平校区 ¦ 559 请选择校区 ¦ 564 按周次查询需要周次，如 6 或 6-8 ¦ 567 按周次查询需要星期 1-7 ¦ 576 extra 应为 {字段: 值} ¦ 610 全天概览需要单个日期和第 1–12 节中的单节查询 ¦ 624 每批需指定 1–4 个不重复的两节时段（1–2 至 11–12） ¦ 630 每批需指定 1–4 个不重复的节次（第 1–12 节） ¦ 671 全天概览需要单个日期 ¦ 674 请先查询空教室，再加载全天空闲 ¦ 677 全天空闲正在加载，请稍后重试 ¦ 706 请重新查询空教室以更新查询配置 ¦ 781 「更多条件」：元数据里额外的检索字段（名称+标题）。 ¦ 791 只保留指向 oa.jlu.edu.cn 的链接（相对路径补全），其它一律丢弃。 ¦ 820 不支持的图片地址 ¦ 835 不是图片 ¦ 860 附件 ¦ 871 栏目名：内置 179577 校内通知 + data/oa_channels.json（--probe 发现）+ 缓存里记下的栏目 + 学院。 ¦ 884 医院|动科|动物 ¦ 896 按用户偏好返回快捷栏信息源；未引导时仍返回全部已知栏目（兼容旧客户端/测试）。 ¦ 933 GET /api/oa/notices?category=&keyword=&limit= —— 只读 data/oa_notices.json，不访问 OA。 ¦ 942 limit 应为整数 ¦ 951 该学院官网暂不支持自动抓取列表，请打开官网查看通知公告。 ¦ 979 正文读取失败只写本地日志（不进界面）；单文件约 64KB 封顶。 ¦ 1005 GET /api/oa/notice?id= —— 单条；OA 条目若本地无正文则联网拉取并写入缓存。 ¦ 1037 这篇通知没有正文，可点上方打开原文查看。 ¦ 1041 登录状态已失效，请重新登录后再查看正文。 ¦ 1045 通知正文暂时打不开，请稍后再试。 ¦ 1049 通知正文读取出错，请稍后再试。 ¦ 1067 暂时读不到正文，可点上方打开原文查看。 ¦ 1073 POST /api/oa/refresh —— 拉取若干页列表写回本地缓存（见 oa.REFRESH_*）。 ¦ 1090 校园 WebVPN 入口（campus_links 里的 vpn，找不到则用默认）。 ¦ 1114 露娜 #18 的 campus.vpn_url（WebVPN 主机 AES-CFB 加密）；还没合进来时返回 None。 ¦ 1144 覆盖文件无效，已忽略：{e} ¦ 1227 <h2>{escape(title)}</h2>{content}<p><a href="/#sz">返回校园服务</a></p> ¦ 1239 浏览器 VPN 登录说明 ¦ 1239 <p class="sub">应用内与外部浏览器的登录会话独立。首次使用或浏览器登录过期时，请先完成第 1 步；已在该浏览器登录 WebVPN 可直接继续。</p> ¦ 1240 <div class="handoff-step"><h3>1. 在浏览器连接 WebVPN</h3> ¦ 1241 <p>尝试使用统一认证免登打开学校 VPN。看到 VPN 门户后，回到本页继续；若仍要求认证，请先完成学校页面上的登录。</p> ¦ 1242 <a class="btn pri" href="{escape(jump_link("vpn"))}"{target} rel="noopener noreferrer">连接浏览器 WebVPN ↗</a></div> ¦ 1243 <div class="handoff-step"><h3>2. 进入目标服务</h3> ¦ 1244 <p>请使用与第 1 步相同的浏览器。校园网缴费仍需网站账号登录。</p> ¦ 1245 <a class="btn pri" href="{escape(jump_link(sid, "webvpn", "target"))}"{target} rel="noopener noreferrer">继续打开服务 ↗</a></div> ¦ 1259 暂未完成免登 ¦ 1260 <p class="sub">未将浏览器标记为已登录。应用内现有会话和本地数据保留。</p> ¦ 1261 <div class="row"><a class="btn pri" href="{escape(jump_link(sid, route, stage))}">重试免登</a> ¦ 1262 <a class="btn ghost" href="{escape(fallback)}" rel="noreferrer">在网站独立登录 ↗</a></div> ¦ 1272 Host 校验 + 本地令牌；返回 True 表示已经回应（拒绝，或种 Cookie 后跳转）。 ¦ 1294 未授权的本地请求：请从 SuperJLU 重新打开界面 ¦ 1315 请求过大 ¦ 1357 <script>/* 首帧前应用主题 ¦ 1411 本地没有这条通知 ¦ 1458 缺少开学日期：请先刷新（自动读取校历）或在设置里手动填写 ¦ 1480 仅支持验证应用内教务或 WebVPN；外部浏览器登录结果无法由应用确认 ¦ 1562 学校 OA 经应用内 WebVPN 暂不可用；也可在浏览器打开学校 WebVPN 查看原站。 ¦ 1563 学院通知可独立更新。{e} ¦ 1565 学校 OA 直连暂不可用；校外可在「更多 → 登录」选择「校外 WebVPN」后重试， ¦ 1566 或在浏览器打开学校 WebVPN 查看原站。学院通知可独立更新。{e} ¦ 1583 教务正在重新计算，请完成后再更新 ¦ 1629 POST %s 失败 ¦ 1630 出了点问题，请稍后再试；如果一直这样，请重新打开 SuperJLU ¦ 1647 体育 ¦ 1647 军事 ¦ 1647 创新 ¦ 1648 保研 ¦ 1656 SuperJLU 界面已启动：{url}\n数据目录：{store.root}\n按 Ctrl+C 退出。

### 7.11 `overlay.py`（课表修改校验、问题提示）

17 高等数学|1|1-2 ¦ 19 逸夫楼301 ¦ 49 校验并规范化用户提交的课程；不合法抛 ValueError（给界面显示中文原因）。 ¦ 52 课程名不能为空 ¦ 56 请选择星期和节次 ¦ 58 星期或节次超出范围 ¦ 61 请至少选择一周 ¦ 63 待定 ¦ 97 教务课表里已找不到这门课（可能调课或取消了），这条修改暂未生效 ¦ 103 你修改之后教务又更新了这门课，请核对一下 ¦ 113 这条修改的数据已损坏，已跳过 ¦ 125 只按周修改时，只关心那几周还在、教室教师没变；整门修改才比较全部周次。 ¦ 143 有教学班 ID 时按「教学班 + 星期 + 节次」认课（同名课不会认错，改名也认得出）；否则按课程名。 ¦ 176 这不是 SuperJLU 课表修改备份文件 ¦ 207 导入备份：备份里有的学期整体替换，其它学期保留。 ¦ 220 把界面提交的动作变成一条 op；目标必须是当前教务课表里的课。 ¦ 227 找不到要修改的课程，请刷新后重试 ¦ 240 没有要修改的内容 ¦ 250 改一条已有修改：自定义课换内容 / 已修改的课换改法。 ¦ 261 这条修改不能这样改 ¦ 267 同学点「我知道了」：教务有变动 → 以现在的教务为准不再提示；找不到 → 先不提示（课回来了照常生效）。 ¦ 283 「未生效」的修改保留为自定义课（用 base + set 还原出那门课）；隐藏类的修改直接去掉。

### 7.12 `desktop.py`（托盘、日志）

136 端口 %s 被占用，改用空闲端口 ¦ 149 PyInstaller 打包后为 sys._MEIPASS/<rel>，开发时为仓库根目录/<rel>。 ¦ 160 托盘图标：只用官方 assets/brand/superjlu.ico；缺失时返回 None（不画替代图标）。需要 Pillow。 ¦ 174 显示托盘图标并阻塞直到「退出」；没有 pystray/Pillow 时返回 False。 ¦ 181 缺少 %s，不显示托盘 ¦ 192 打开 SuperJLU ¦ 193 退出 ¦ 204 已有实例在端口 %s，打开浏览器 ¦ 210 SuperJLU 已启动：%s ¦ 223 已退出 ¦ 229 打开浏览器失败 ¦ 231 无托盘（缺少 pystray/Pillow 或图标），前台运行；Ctrl+C 退出 ¦ 233 {APP_NAME} 已启动：{ui.launch_url(url, token)}  （Ctrl+C 退出） ¦ 238 启动器异常

### 7.13 其他模块中经 UI 透传给用户的关键文案（摘录，非穷举）

**`sso.MESSAGES`**（sso.py）
- issued：已发起免登跳转
- missing：没有可用的统一认证会话，请返回「更多 → 登录」重新登录后重试。
- expired：统一认证会话已过期，请返回「更多 → 登录」重新登录后重试。
- network：连接学校认证服务失败，请检查网络后重试；已保留应用内会话和本地数据。
- unconfirmed：学校没有返回有效的登录票据，尚未完成免登。可重试或在网站独立登录。

**`web_login`**
- 请填写统一身份认证账号（邮箱前缀）和密码
- 用户名或密码错误（账号用邮箱前缀，不是学号）
- 发送太频繁，请稍后再试
- 二次认证会话已失效，请重新输入账号密码
- 微信验证码不正确或已过期

**通知正文（`oa_notice_api`）**
- 这篇通知没有正文，可点上方打开原文查看。
- 登录状态已失效，请重新登录后再查看正文。
- 通知正文暂时打不开，请稍后再试。
- 通知正文读取出错，请稍后再试。
- 暂时读不到正文，可点上方打开原文查看。

**Android**：toast“导出失败”；通知渠道名“下一节课”。


## 8. 测试清单（可作为重写的验收用例）

### 8.1 测试机制

- **隔离**（`tests/conftest.py`）：
  - autouse fixture 把 `XDG_CONFIG_HOME` 指向临时目录，不碰真实的 `~/.config/jlu-toolkit`；
  - 另一个 autouse fixture 把 `ui._token_ok` 替换成恒为 True，绕过令牌校验。只有标了 `@pytest.mark.real_ui_auth` 的测试（`test_ui_token.py`）才真正验证令牌。
- **JS 测试**：共 11 个 `tests/js_*.js`（`grep -rn "js_[a-z_]+\.js" tests/test_*.py` 加 `.github/workflows/tests.yml` 核对），分两种跑法：
  - 由 pytest 用 `subprocess.run([node, …])` 驱动（6 个）：
    - `test_plan.py:146` 跑 `js_tree_test.js`；
    - `test_academic_ui.py:12` 跑 `js_academic_test.js`；
    - `test_overlay.py:240` 跑 `js_schedule_edit_test.js`；
    - `test_campus_service_ui.py:12` 跑 `js_campus_services_test.js`；
    - `test_room_grade_ui.py:14` 跑 `js_room_grade_ui_test.js`；
    - `test_android_widgets.py:12` 跑 `js_swipe_widget_test.js`；
    - 没有 node 时 `pytest.skip`。
  - **只在 CI 中运行**（`.github/workflows/tests.yml:34-44` 直接执行 `node tests/…`）：`js_grade_test.js`、`js_grade_import_test.js`、`js_network_test.js`、`js_boot_periods_tdz_test.js`、`js_update_card_test.js`（`js_schedule_edit_test.js` 在 CI 中也会单独跑一次）。CI 还会执行 `node --check page*.js` 做语法检查（:45-49）。
  - `test_prefs_persist.py:97` 和 `test_room_auto_slot.py:40` 是另一类：先生成临时 JS 文件，再用 node 执行，不对应上面的 `js_*.js`。
- **从 `ui_page.py` 抽取生产代码的三种方式**（这些测试与文件布局强耦合，重写后要改写成行为测试）：
  1. 行首前缀匹配：`src.findIndex(l=>l.startsWith("function xxx("))`，再带上后续以空白开头的续行。函数必须写在行首，并且一个函数占一行加若干缩进续行。
  2. 注释标记切片：
     - `// Grade calculation helpers:` 到 `// Grade rendering`；
     - `// Room presentation helpers:` 到 `// Room presentation rendering.`；
     - `let gradeImporting=false;` 到 `async function switchGradeSource`。
  3. 整页编译：用 `new vm.Script` 编译所有 `<script>`，只检查语法（`js_boot_periods_tdz_test.js` 还检查 TDZ 顺序）；CI 另有 `node --check`。

### 8.2 JS 测试（文件 / 行数 / 断言数 / 锁定的行为）

| 文件 | 行 | 断言 | 锁定的行为 |
|---|---|---|---|
| `js_academic_test.js` | 31 | 24 | `academicTime` 的格式化；`academicCard` 文案；确认弹窗；轮询流程 |
| `js_boot_periods_tdz_test.js` | 45 | 11 | `const DEF_PERIODS` 和 `let _rTouched` 必须出现在 `roomAutoSlot();` 调用之前（v1.0.9 曾因 TDZ 导致首屏卡死）；`setRoomMode` 已删除；`roomQueryMode`、`rdToWeek`、`weekToRd` 存在 |
| `js_campus_services_test.js` | 65 | 31 | `serviceLink`、`serviceActions`、`serviceHelp`、`serviceResult`、`servicePrimary` 等；`loadLinks` 的去重和错误处理 |
| `js_grade_import_test.js` | 117 | 39 | 导入流程的各种提示（扩展名、5MB、失败保留旧数据） |
| `js_grade_test.js` | 123 | 55 | `gradeTotals`：例如 count 2、学分 6、成绩 80、绩点 17.2/6、估算 1；选择计数；模板增减 |
| `js_network_test.js` | 118 | 40 | `lgDone` 按目标刷新的次数；`renderNetworkState` 的按钮状态 |
| `js_room_grade_ui_test.js` | 281 | 135 | `roomCardName`（例如“前卫-敬信教学楼-C区307”简化为“C区307”）、教室视图、全天状态、成绩 UI 联动 |
| `js_schedule_edit_test.js` | 128 | 114 | `kbSlot`、`kbOcc`、`kbBlankSeed`（17-24 行）、`kbWeeks`、`kbPreset`、`kbTarget`、`kbOpText`、`kbIssueActions`、`kbCls`、请求构造器、`renderKbExtras`、`kbActionClick`、`kbImportText`、`kbPost`、`nextClass`、`nextClassLabel`、`adjInfoText`、`renderAdjToggle`。**没有覆盖 `renderGrid` 的 `data-d/data-p` 和 `kbAddAt`**（B1 因此漏测） |
| `js_swipe_widget_test.js` | 28 | 14 | `kbSwipe` 的阈值；`widgetExport` 的精确输出 |
| `js_tree_test.js` | 28 | 0（输出由 `test_plan.py` 断言） | `treeNode`、`fixEarned`、`courseRows` 渲染单层和嵌套课组 |
| `js_update_card_test.js` | 41 | 14 | 检查更新时不清掉 `#upd-v`；文案“当前已是最新版本哦！” |

### 8.3 Python 测试中与 UI/HTTP 相关的文件（用例数；锁定的要点）

**鉴权、宿主、偏好**
- `test_ui_token.py`（14）：
  - 令牌持久保存、格式合法、0600、损坏后重新生成；
  - 10 个接口不带令牌返回 401 `auth_required`，并且不会触发登录或删除账号；
  - 错误令牌被拒；
  - 攻击链测试：不带令牌拿不到 SSO 票据；
  - 锁定页没有 `<script>`；
  - `?t=` 换 Cookie：302 到 `/`，Cookie 带 `HttpOnly`、`SameSite=Strict`、`Path=/`；
  - 请求头令牌可用，favicon 公开；
  - 学业重算必须 `confirmed:true`（布尔）；
  - 手动“从教务更新”只调用 `completion` 和 `curriculum`；
  - 带令牌但 Host 不对仍返回 403；
  - 桌面端靠 401 也能识别已有实例；
  - `ui_check` 会带令牌；
  - Android 启动会暴露令牌；
  - `MainActivity` 用 Cookie 和请求头带令牌（`setRequestProperty(TOKEN_HEADER` 恰好 2 处）。
- `test_desktop.py`（11）：空闲端口与状态文件；只把 SuperJLU 识别为已有实例；启动、打开浏览器、退出；第二次启动打开旧实例；状态过期则新启动；没有托盘时前台运行；浏览器打开失败不崩溃；图标只用品牌 ico；优先 8765，被占用时回落；8765 上已有实例但没有状态文件。
- `test_prefs_persist.py`（6）：
  - 偏好在新服务进程中仍然存在；
  - POST 必须是 JSON Content-Type；
  - 白名单和长度限制；
  - 注入时转义；
  - 主题脚本优先读 `__PREFS`；
  - 用 node 跑主题脚本的行为。
- `test_ui_flags.py`（1）：`grade_help_seen` 能持久保存。
- `test_brand.py`（4）：品牌资源存在、页面用官方标志、favicon 路由、Android 图标。
- `test_ui_check.py`（1）：离线时 `ui_check` 计数。
- `test_android_ui_polish.py`（9）、`test_android_widgets.py`（4）、`test_android_direct_network_hint.py`（9）、`test_more_hidden_entries.py`（5）、`test_mobile_polish.py`（2）：
  - 系统栏颜色跟随页面；导航栏不重复加底部 inset；
  - 空格子的“双击添加课程”提示文案；
  - 检查更新显示“最新”；
  - 浏览器“每次询问”模式；
  - 空教室表单分组；
  - 小组件清单和开机广播；
  - 直连网络提示只读，并且不打扰；
  - 浏览器偏好卡片在 Android 才显示；
  - 连接检测的摘要里不显示运行时版本；
  - 连接中断后外层操作不重放。

**课表与修改**
- `test_overlay.py`（18）：
  - 添加、隐藏、修改；整门隐藏幂等；
  - 刷新后修改保留，并标出变化；
  - 目标消失时报告而不丢弃，并且可以 detach；
  - overlay 在调课之后生效；
  - 校验错误是中文；
  - 刷新不碰 overlay；ICS 使用用户视图；
  - ack 让 missing 静默，直到课回来；
  - 修改自定义课和 edit；
  - v1 迁移与按学期存储；按学期撤销恢复，新的修改会清掉撤销；
  - 导入时按学期合并；
  - HTTP 端点；
  - 课表修改 UI 的 JS；页面上没有技术词；
  - 按 jxbid 匹配目标。
- `test_timetable.py`（7）：停课灰显并受开关控制；overlay 不能以停课的幽灵行为目标；`istk` 往返和提示；CLI、ICS、Store 读取同一视图；Android WebView 提供带角标的课表。
- `test_adjust.py`（15）：调课解析与合并，默认开启，失败无害，按 `jxbid` 匹配，兼容旧 7 列 CSV。
- `test_ui_declutter.py`（6）：课表显示结束时间；去掉了 Android 校外横幅；校园入口是紧凑卡片；有研究生不支持的说明；保留 SSO 控件；“更多”页是紧凑设置列表。

**成绩与学业**
- `test_grade_calculator.py`（18）：
  - 模板规则与加权结果；
  - 导入时保留教务成绩，缺绩点照样处理；
  - 重复身份与可复用的覆盖；
  - CSV 别名、编码、标题行；Excel 首个可识别工作表；
  - 导入和模板 API 不需要实时登录；
  - 推断时拒绝有歧义的成绩；损坏的工作簿报校验错误；
  - 默认来源始终是 jwxt；
  - 自动同步节流；5MB 上限；不及格统一按 55。
- `test_academic_policy.py`（9）：缓存同步只校时间；必须确认才能重算、忙时去重；超时不重试提交；重算后保留本学期课表。
- `test_completion_refresh.py`（11）、`test_plan.py`（12）、`test_plan_selected_extras.py`（3）：学业刷新失败时在页面上显示；课组树渲染；已修学分回填。

**空教室**
- `test_room_day.py`（21）：
  - 12 节完整缓存，作用域隔离，登出即清；
  - 缓存过期且有上限；
  - 拒绝区间与多日期混用；
  - 失败的节次不缓存，锁会释放；
  - 必须先有一次成功查询，并且串行执行；
  - 翻页不完整时不能确认“空闲”；
  - 批量复用应用入口、只保存一次；
  - 4 个查询真正并发，并且客户端相互隔离；
  - 一个 worker 过期不会被另一个的成功覆盖；
  - 并行时不写 profile 快照；
  - 识别登录重定向。
- `test_rooms.py`（14）：`test_campuses_hardcoded_in_page_and_api` 要求页面和 API 的校区一致。
- `test_login_rooms_ux.py`（7）：密码通过后自动发送微信验证码；空教室只有一张表单、没有模式页签；自习时间与节次互转和预设；`DEF_PERIODS` 在 IIFE 之前定义。
- `test_room_auto_slot.py`（2）：自动选时段；手动改动后不再覆盖，并显示提示。
- `test_teaching_errors.py`（7）：空教室失败给出简短、可操作的文案，并且不丢弃缓存；没有登录时引导去登录；真正的会话过期仍返回 401；查询条件错误不被说成网络问题；证书错误不建议切换线路；其他教务端点用同样的文案。

**通知**
- `test_ui_oa.py`（13）：
  - 空列表；返回结构、过滤与清洗；正文；
  - 刷新拉多页；刷新错误；
  - 页面有通知标签；订阅列表总会加载；
  - webvpn 链接只跳官方入口；
  - 按频道读取，时间按频道记录；
  - 没有正文时去拉，网络错误时保留缓存；
  - 时间为空时不留多余的分隔符。
- `test_notices_colleges_vpn.py`（10）：目录、偏好、仅官网入口、引导后过滤、重新排序；直连失败时 `login/start` 返回 `vpn_hint`；密码错误时不返回 vpn 提示。
- `test_article.py`（15）、`test_notice_real_pages.py`（6）：正文清洗与图片代理；只允许吉大和原站的图片。
- `test_oa_subscribe.py`（8）：规则 CRUD；匹配；`watch_once` 首次播种再提醒；`notify` 不崩溃；HTTP API。**这里只在模块层直接调用 `record_matches` 和 `watch_once`，不经过 UI**。

**会话、登录、网络**
- `test_ux_session_ui.py`（5）：页面上没有 CLI 命令或配置路径；会话提示在应用内；emap 错误算会话过期；登录错误时保留部分结果；`/api/refresh` 失败也返回快照。
- `test_web_login.py`（11）、`test_login_persist.py`（12）、`test_secure_store.py`（10）、`test_sessions.py`（9）、`test_ui_accounts.py`（1）：两步认证全流程；已保存密码复用；验证码图片不落盘；CAS 刷新；加密存储；多账号。
- `test_webvpn_route.py`（15）、`test_manual_connection.py`（7）、`test_login_webvpn_continue_ux.py`（2）：
  - 线路只能手动切换（没有 auto）；
  - 直连失败不自动切到 VPN；
  - 网络失败返回 502 并带缓存，不是 401，也不改登录状态；
  - “通过应用内 WebVPN 继续”按钮放在错误旁边。
- `test_browser_handoff.py`（9）、`test_sso.py`（6）、`test_ui_links.py`（7）、`test_campus_vpn_offline.py`（5）：
  - 新签发的票据使用原 service；
  - 失败页不丢弃应用内会话；
  - 覆盖文件的白名单；
  - 页面上没有字面写死的 URL；
  - 标题不截断。
- `test_update_check.py`（14）：不打扰用户；卡片 id 唯一；Android 注入版本；“已是最新”与“失败”区分；请求有截止时间；首页嵌入当前版本。
- `test_sweep_nov2.py`（3）、`test_ui_explore.py`（11）、`test_bootstrap.py`（4）、`test_mcp_tools.py`（12）、`test_meta.py`（32）：服务器错误不暴露技术文案；拒绝外部 Host；模板、设置、ICS 接口；首次自动刷新的钩子。


## 9. 重写建议（从现状推出的接口与模块切分要点）

这一节是从盘点推出的建议，不是现有行为。

1. **核心 API**：把第 1 节的约 50 个路由收敛成 4 组领域服务。快照和局部更新要分开，不要再让每个写操作都返回完整快照（P1）：
   - Timetable：view、overlay ops、ics；
   - Grades：records、schemes、import、sync；
   - Academic：completion、plan、recalc job；
   - Rooms、Notices（含订阅）、Session/Login（状态机）、Network、Links/SSO、Prefs、Update。
2. **登录状态机**：沿用 `pw → (cap, 自动) → code → success`，加上 `can_connect_vpn` 分支和 `cancel`。流程状态要按会话隔离（B19），`cancel` 不能被网络锁阻塞（B18）。
3. **本地鉴权**：原生 App 不需要本地 HTTP 时，令牌、Cookie、Host 白名单这一整套都可以去掉。如果为了桌面浏览器形态保留 HTTP，建议：
   - 改用一次性启动码，再换成端口绑定的会话，不要用持久令牌和带令牌的 URL（S1、S2）；
   - Cookie 名带上端口或随机后缀。
4. **存储**：
   - 保持 `JLUT1` 加 AES-256-GCM 的文件格式和 AAD `jlu-toolkit:<name>` 不变，旧数据就能直接读；
   - iOS 和 macOS 用 Keychain，Android 用 Keystore 包裹（`JLUK1`）；
   - 加入进程内密钥缓存（P1），所有写入改成原子写（B8）；
   - 考虑把 `imported_grades.json` 和成绩 CSV 也加密（目前是明文）。
5. **订阅**：在通知刷新路径上接入 `record_matches`，并用原生调度（Android WorkManager、iOS BGTask、桌面托盘定时器）加系统通知（B2）。
6. **偏好**：一个偏好存储，不再“localStorage + 服务端文件”双写。收藏改为独立的结构化存储，不受 2048 字符限制（B3、B10）。
7. **设计 token**：第 4 节的 16 个颜色变量（浅色和深色）加 2 个圆角可以直接成为原生主题。另外把课表 10 色、教室 9 色、角标色收进 token，并补上字号刻度。
8. **验收**：第 8 节的测试名和断言可以逐条改写为新实现的行为测试；JS 测试目前按行抽取源码的方式不可移植。


## 10. 设计与理由（本报告的方法）

- **目标**：给五端原生重写提供一份可执行的规格，并且每一条都能回溯到源码。所以：
  - 以路由、快照结构、交互和状态这类“契约”为主线；
  - 每一条结论都附 `文件:行号`；
  - 不对外部模块（`jwxt`、`rooms`、`oa`、`college`、`sync` 等）做深读，只取它们暴露给 UI 的返回结构和错误文案。
- **只读保证**：
  - 全程只用 `grep`、`sed`、`git log/show/status`，以及 REPL 里的文件读取；
  - 没有运行 pytest 或 node 测试，因为它们会写 `__pycache__`、`.pytest_cache`，并在 `~/.config/jlu-toolkit` 下生成令牌，部分路径还可能联网；
  - 没有 import `jlu_toolkit`，没有启动服务，没有访问网络。
- **证据等级**：每条 bug 都标了“已确认”或“推断”。B1 额外用 git 历史定位到引入它的合并提交，这比纯阅读更有说服力。
- **文案清单**：用脚本机械抽取（第 7 节），避免手工遗漏。代价是有切分噪音（插值处断开），但保留了行号，便于回查。

## 11. 放弃的备选方案及原因

| 备选 | 放弃原因 |
|---|---|
| 运行 `pytest` 和 node JS 测试，验证 bug 和测试覆盖 | 任务要求只读。测试会在仓库里写缓存文件，在 `~/.config` 下写令牌；部分测试会起本地服务或联网 |
| 启动 `jlu-toolkit ui`，在浏览器里实测交互（例如 B1 双击、B3 收藏） | 同上；启动服务会生成令牌、写数据目录，还可能触发联网（更新检查、同步） |
| 只用人工阅读、不做行号核验 | 报告引用了几百处行号，人工容易错。改为脚本核验 146 个关键引用（第 12 节），失败的 2 处已修正 |
| 把 `wechat/` 小程序一并盘点 | 不在任务给定的范围内（`ui.py`、`ui_page.py`、`desktop.py`、`overlay.py`、UI/JS 测试），而且它与本地 HTTP UI 完全独立；在 5.4 中注明需要单独盘点 |
| 深读 `jwxt`、`rooms`、`oa`、`college`、`academic`、`sync` 的内部协议 | 超出 UI 范围，报告篇幅也会失控；只取它们暴露给 UI 的结构 |

## 12. 改动清单与真实验证输出

**改动清单**：仓库内**无任何改动**。会话开始时工作区就有 ` M uv.lock`；结束时它已经不在 `git status` 里，而 `git stash list` 为空，`git reflog -5` 只有 `41bf926 HEAD@{0}: clone`。只在会话 scratchpad 新建了两个文件：
- 本报告 `docs/rewrite/inventory/ui.md`；
- 工作笔记 `docs/rewrite/inventory/_notes.md`。

**验证 1：行号引用核验**。用脚本逐条检查“`文件:行` 这一行是否包含所引用的标识符”，共 146 条，覆盖 `ui.py`、`ui_page.py`、`ui_prefs.py`、`overlay.py`、`desktop.py`、`secure_store.py`、`oa_subscribe.py`、`web_login.py`、`cli.py`、`jwxt.py`、`MainActivity.java`、`jlu_android.py` 和 `启动SuperJLU.cmd`。真实输出如下：

```
checked=146 pass=146 fail=0
```

首轮核验发现 2 处引用错误，均已修正后重跑：
- `ui_page.py:1249` 应为 1247（`BROWSER_PREFERENCES_CARD` 定义）；
- `jwxt.py:1533` 应为 1534（`export_courses_csv`）。

部分核验样例：

```
OK   jlu_toolkit/ui.py:30  ALLOWED_HOSTS
OK   jlu_toolkit/ui.py:145  def _write_json
OK   jlu_toolkit/ui.py:470  def cache_info
OK   jlu_toolkit/ui.py:756  def _cached
OK   jlu_toolkit/ui.py:1122  def campus_links_api
OK   jlu_toolkit/ui.py:1464  def do_POST
OK   jlu_toolkit/ui_page.py:437  #3b6fd4
OK   jlu_toolkit/ui_page.py:697  function widgetExport(
OK   jlu_toolkit/ui_page.py:839  const DEF_PERIODS
OK   jlu_toolkit/ui_page.py:1200  25000
OK   jlu_toolkit/desktop.py:87  def is_running
OK   jlu_toolkit/web_login.py:172  with self._lock
OK   启动SuperJLU.cmd:19  start_local.py
OK   jlu_toolkit/ui_page.py:1225  async function lgDone(
OK   jlu_toolkit/ui_page.py:682  function renderProgress(
```

**验证 1b：由报告反向驱动的全量扫描**。验证 1 的清单是人工挑的，可能漏掉报告里写错的地方，所以再从报告正文（第 0-11 节）里用正则抽出所有引用，逐条对照源码。最终一轮的真实输出：

```
A. “文件名:行号[-行号]” 形式（取同一行里距离最近的反引号标识符，在 [起-2, 止+2] 行范围内查找）：
   OK=143  MISS=54  NOTOKEN=16  NOID=1  NOFILE=0  越界=0
B. “`标识符`（行号）” 形式（第 0-6 节，在 ui_page.py / ui.py / overlay.py / desktop.py / MainActivity.java 中查找）：
   OK=133  MISS=8
C. “文案”（行号） 形式（在 ui_page.py / ui.py 对应行 ±1 中查找）：
   OK=9  MISS=0
```

自动判为 MISS 或 NOTOKEN 的条目逐条人工复核过（打印出报告上下文和源码对应行），结论如下：
- A 类的 54 条 MISS 都是启发式取错了标识符，例如：
  - `cli.py:226` 旁边最近的反引号是 `jlu-toolkit ui`，而 226 行是 `sub.add_parser("ui", …)`；
  - `ui.py:1283` 取到的是 `superjlu_t`，源码中是 `TOKEN_COOKIE` 常量。

  它们的源码行都与报告描述一致。16 条 NOTOKEN 是标题或段首的范围引用（如 `do_GET` 1346-1462），同样逐条核对过。
- B 类的 8 条 MISS：
  - 4 条是文件总行数（`wc -l`：ui.py 1668、ui_page.py 1249、desktop.py 246、overlay.py 295），与报告一致；
  - 4 条是 `Store.lock` 的使用行（220、320、348、378，均为 `with self.lock:`）。
  
  都正确。

**由这一轮扫描和复核发现并已修正的错误**（修正前的报告中存在）：
- 行号：
  - “双击空白格添加这一节”在 297 行（原写 298）；
  - `#grade-help-dialog` 在 422-429 行（原写 420-427）；
  - 收藏的读取在 944-945 行、写入在 1006 行（原写 944-952）；
  - `article.clean_html` 白名单从 15 行开始（原写 14）；
  - 通知管理面板“保存”按钮在 1121 行，处理逻辑在 1124 行（原只写 1124-1129）；
  - 尾部常量为 1244-1249 行，`SHOW_BROWSER_PREFERENCES` 在 1245 行（原写 1243）。
- 交叉引用：路由表中“结构见 1.6、1.7、1.8”应为 1.7、1.8、1.9（新增 1.6 DELETE 后没有同步）；3.1 中“见 B14”应为 B11。
- 测试驱动：8.1 原来用 `grep -l node` 推断驱动文件，会误匹配 `request.node`，`test_ui_check.py` 等文件被误列。现在按 `grep -rn "js_[a-z_]+\\.js" tests/test_*.py` 加 CI 配置 `.github/workflows/tests.yml` 重写：6 个由 pytest 驱动，5 个只在 CI 中运行。
- 第 7 节的抽取范围原来从 284 行开始，漏掉了 `<title>`（13）、CSS `content:"…"`（99、109-110）和 header 副标题（285），现已改为全文抽取。
- 表格单元格里的 `|`（如 `"undefined|undefined"`、`record_matches|watch_once`）已转义为 `\\|`；脚本检查确认所有表格行的列数与表头一致（不一致 0 行）。

**其他补充核验**：
- P1 的“读 4 次钥匙串”：确认 `SecretFile.load`（secure_store.py:281-295）只在 `enc_path.is_file()` 时调用 `_get_key(create=False)`，已在正文注明这个前提。
- B1：在 `ui_page.py` 中 grep `dataset.d` 或 `data-d`，课表相关只有 752（`kbAddAt` 读取 `el.dataset.d/p`）和 777（`touchend` 拼键）两处读取，没有任何地方写入这些属性（其他命中是 `data-del`、`data-grade-delta`、`data-room-day-block`）。

**验证 2：B1 回归定位**（`git show <rev>:jlu_toolkit/ui_page.py` 是否包含 `data-d="${d}"`）：

```
c3472ff: true   (2026-10-22 课表上方改为按当前时间提示下一节课；提交说明含“双击空白格添加课程”)
bddd078: true
d327d61: true   (Merge PR #119)
02bfb6a^1: false
02bfb6a^2: true
02bfb6a: false  (2026-10-28 merge: 将 main（含 v1.2.4–v1.2.7）并入 feat/jwxt-meta)
08b00d9: false  (Merge PR #148 release/v1.3.0)
HEAD(41bf926) == 工作区 ui_page.py，且不含 data-d
```

**验证 3：B2 调用链**（`grep -rn -e oa_subscribe -e record_matches -e watch_once jlu_toolkit android/app/src/main` 的输出摘录，省略了函数参数，`#` 后为注释）：

```
jlu_toolkit/oa_subscribe.py:152:def record_matches(...)
jlu_toolkit/oa_subscribe.py:210:def watch_once(...)
jlu_toolkit/oa_subscribe.py:229:        hits += record_matches(res["new"], r)
jlu_toolkit/ui.py:1330:            code, obj = oa_subscribe.api(...)   # 只有 CRUD
jlu_toolkit/cli.py:985:            res = osub.watch_once(client)
jlu_toolkit/mcp_server.py:142:        from . import oa_subscribe as osub
(android/app/src/main 下无匹配)
```

**验证 4：B3 阈值估算**。按代码中的键格式 `JSON.stringify([campus, JSON.stringify([building, name])])` 外层再加一次 `JSON.stringify(array)` 计算：
- 楼名为“前卫-经济信息学院楼”、教室名为“前卫-经济信息学院楼-A区1xx”时，33 个收藏就超过 2048 字符；
- 楼名为“南岭-逸夫楼”时为 40 个。

**验证 5：dead code 引用计数**（在 `ui_page.py` 全文中出现的次数）：

| 名称 | 出现位置 | 说明 |
|---|---|---|
| `roomColorLayout` | 890×1 | 只有定义 |
| `roomDayMatches` | 922×1 | 只有定义 |
| `stBadge` | 1156×1 | 只有定义 |
| `serviceActions` | 1174×1 | 只有定义 |
| `serviceHelp` | 1175×1 | 只有定义 |
| `serviceResult` | 1176×1 | 只有定义 |
| `point(` | 440×1 | 只有定义 |
| `LEVEL` | 436×1，440×2 | 只在 `point` 中使用 |
| `brandLabel` | 0 | 页面从不调用这个 bridge 方法 |

## 13. 存疑与未验证的部分

- **uv.lock**：会话开始时它处于已修改状态（` M uv.lock`），结束时工作区是干净的；stash 为空，reflog 只有 clone 记录。本会话没有执行任何写操作，但无法确定是谁、用什么方式把它恢复的（可能是其他会话或工具）。
- **所有 bug 都没有运行复现**。B1 和 B2 的证据链是完整的（代码加 git 或 grep）；B3 和 B5 是逻辑推导；B8、B19、B20 是“推断”。
- **测试状态未知**：没有运行测试套件，所以不知道当前 HEAD 上测试是否全部通过；B1 至少没有被任何测试覆盖。
- **外部模块只浅读**，以下返回结构取自代码中的字典字面量或 docstring，没有逐字段核对：
  - `sessions.status`、`webvpn.state/connect`、`connectivity.check_all`、`update_check.check`；
  - `academic.Recalculator` 的 job 字段、`college.catalog/prefs`；
  - `oa_refresh_api` 的返回字段；
  - `/api/rooms/day` 记录里 `rooms[].special` 等内部字段。
- **Android 侧**：`BrowserPicker`、`ExportProvider`、`TranscriptChromeClient`、`WidgetUpdater` 和各个 Widget 类只读了关键常量和方法签名，没有逐行审查。`NetworkStatus.java` 没有打开，`"transport|validated|captive"` 的格式取自 `netstatus.py`。
- **`kbForm` 和 `kbOpen` 的完整 DOM 结构**、`roomDayCard` 和弧形图的具体几何参数没有逐像素记录；`renderRooms` 的排序细节只记录到“可排序”。
- **文案清单**是脚本抽取的，模板插值处断开，也可能漏掉用字符串拼接生成、而且不含汉字的文案（例如纯符号按钮“‹ › ＋ ×”）。
- **S1（Cookie 跨端口泄露）** 是浏览器 Cookie 语义推出的，没有在具体浏览器上实测；内置 WebView 的 Cookie 存储是 App 私有的，所以只影响桌面浏览器形态。
- **性能项 P1** 的“毫秒到几十毫秒”是经验量级，没有测量。

## 14. 遗留风险

- **行号漂移**：行号以 HEAD `41bf926` 为准。会话期间工作区的 `uv.lock` 状态变过，说明可能有并行工作；后续提交会让行号失效。建议重写时以函数名为主键、行号为辅。
- **测试与布局耦合**：JS 测试按行首前缀和注释标记从 `ui_page.py` 抽取代码。如果在重写前对原文件做格式化或重排，测试会大面积失败。这不是 bug，但会影响以旧测试作为基线的对照。
- **范围外但影响重写的部分**：
  - 微信小程序（`wechat/`）；
  - CLI 和 MCP（`cli.py`、`mcp_server.py` 也读取同一数据目录和 `timetable.view`）；
  - 同步协议（`sync.py`、`jwxt.py`、`rooms.py`、`oa.py`、`college.py`）。
  
  这些都需要单独盘点，否则五端核心的数据来源规格还不完整。
- **安全项 S1 和 S2**：如果重写阶段仍保留本地 HTTP 加浏览器形态，需要优先处理。
- **数据迁移**：现有用户的 `schedule_overlay.json`、`schemes.json` 和 `scheme_rules.json`、`*.enc` 加密缓存、`credentials.enc`、`ui_prefs.json`、`localStorage`（`superjlu.room.campus` 只在 localStorage 中）都需要迁移路径；其中 localStorage 的数据原生 App 无法直接读取。
