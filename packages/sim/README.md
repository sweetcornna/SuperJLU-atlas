# @superjlu/sim — 学校模拟器（接口约定）

零依赖（只用 `node:http` / `node:https` / `node:crypto`），Node ≥ 24（可擦除 TS，直接 `node src/cli.ts`）。
覆盖 v1 用到的全部远端接口（docs/rewrite/inventory/core.md §2、§3）。**所有自动化测试、E2E、性能对比都打它，不碰真实学校系统。**

## 启动

```sh
node packages/sim/src/cli.ts --rtt 30 --vpn-rtt 80 --cert-dir /tmp/simcerts     # 打印一行 JSON：端口、账号、数据规模
```
```ts
import { createSim } from '../packages/sim/src/server.ts';
const sim = await createSim({ rttMs: 0, vpnRttMs: 0, httpsPort: null });   // httpsPort: null = 只开 HTTP（前缀模式够用）
sim.baseUrl;               // http://127.0.0.1:<port>
sim.wechatCode('simstu');  // 最近一次发出的微信验证码（测试/基准读取，不计入统计）
await sim.close();
```

## 寻址

| 模式 | 用法 | 用途 |
|---|---|---|
| 路径前缀 | `http://127.0.0.1:<httpPort>/<host>/<原始 path?query>`，例：`/cas.jlu.edu.cn/tpass/login?service=…` | 新核心 `createSuperJLU(host, { simulatorBase: sim.baseUrl })`；逻辑 scheme 一律视为 https |
| 主机名 | HTTPS 监听按 Host 分发（自签 CA，`certDir/ca.pem`，SAN 含 `*.jlu.edu.cn`、`api.github.com`、`github.com`、三家医院主机）；HTTP 监听按 Host 分发 | v1 Python 基线：`bench/v1/harness.py` 把学校主机解析到 127.0.0.1 并信任 CA |

**客户端约定（重要）**：模拟器响应里的 `Location` 一律是**真实学校主机的绝对 URL**，`Set-Cookie` 是 **host-only**（不带 Domain）。
客户端按逻辑 URL 维护 cookie jar、自行跟随重定向，每一跳再映射到 `simulatorBase`。WebVPN 例外同真实系统：
`/https/<token>/…` 代理时后端 cookie 存在模拟器服务端（每个 VPN 会话一罐），客户端只拿到 `wengine_vpn_ticketvpn_jlu_edu_cn`；指向 iedu/oa 的 Location 被改写成 vpn 前缀形式，CAS 的不改写。

路由按**原始路径**匹配：`modules*cjcx` 与 `modules%2Acjcx` 是两条不同路径（两者都可用），`*default` 不解码。

## 账号

| 用户名 | 密码 | 说明 |
|---|---|---|
| `simstu` | `Sim-Passw0rd!` | 需要二次认证（图形码 + 微信码） |
| `simnofa` | `NoFactor#2026` | 密码正确即签发 ST（无二次认证） |

## CAS 行为（cas.jlu.edu.cn/tpass）

- `GET /tpass/login?service=S`：有有效 `CASTGC` → 302 `S?ticket=ST-…`；否则登录页（`id="loginForm"`、`lt`、`execution=e1s1`、`_eventId`），下发 `tpasssessionid`。
- `POST /tpass/login`（密码步）：缺 `sl` → HTTP 500；`rsa` 用 `strDec(rsa,"1","2","3")` 解出 `username+password+lt`，按 `ul/pl` 切分比对，`lt` 单次有效。
  错误 → 登录页 + "用户名或密码错误"；窗口（10 min）内错 5 次 → "登录失败次数过多，请10分钟后再试"。正确 → 二次认证页（含"二次认证"、`name="WxCode"`、新 `lt`、`execution=e1s2`）或直接签票。
- `GET /tpass/code`：返回 `tests/fixtures/captcha_solve` 中的真实样本（`image/jpeg`），按 seed 确定性轮换，会话记住其标签。
- `GET /tpass/recheckcode?code=&t=`：结果只在 `Set-Cookie: recheck_mobile_error_info`：`success` / `img_code_error`（码不对，作废当前图）/ `get_times_more`（60 s 冷却内重发）/ `get_session_error`（无二次认证会话）。
- `POST /tpass/login`（二次认证步，`rsa` 为空且有 `WxCode`）：`code` = 刚校验过的图形码、`WxCode` = 发出的微信码且 5 min 内 → 下发 `CASTGC` 并 302 `service?ticket=ST-…`；否则二次认证页 + "验证码错误"。
- ST 单次有效、10 s 过期、校验 service（去掉 ticket 后比对）。

## 教务 EMAP（iedu.jlu.edu.cn）

无会话 → 302 CAS（GET 用原 URL 作 service；POST 用该应用入口）。带 `ticket` 的 GET 换票建会话（`MOD_AUTH_CAS`、`JSESSIONID`）。
`GET /jwapp/sys/<app>/*default/index.do` 进入应用（发 `_WEU`）；未进入应用就 POST 该应用 `modules/…` → **403**。
返回 `{"code":"0","datas":{"<key>":{"totalSize","pageSize","pageNumber","rows"}}}`，按 `pageSize/pageNumber` 分页（totalSize 均 < 2000）。

已实现：wdkb（dqxnxq、cxxszhxqkb、cxxljc、jc、xsdkkc、dqzc、cxztdkjl）、cjcx（xscjcx、rxylgpacxcx 的 `*`/`%2A` 两种路径与元数据 captions）、
studentWdksapApp（cxxsksap、wdksap）、xsfacx（grpyfacx、kzcx）、xywccx（cxxsscfa、cxscfakz、cxxsjbxx、cxscfa、cxscfakzkc、grpyfacx、**bysc 写操作 + byscjd 进度**）、
jwpubapp（pyfa/kzkccx）、kxjas（kxjscx.do 元数据、cxkxjs 空教室、`/jwapp/code/*.do` 校区/教学楼/类型字典）。

## 其它站点

- **WebVPN**：`/login?cas_login=true`（CAS service）、`/` 门户、`/https/<hex(key)+hex(AES-128-CFB(host))>/<path>` 代理 iedu/oa；无会话 → 302 `/login`。
- **OA**（oa.jlu.edu.cn/defaultroot，公开）：`login.jsp` 栏目、`PortalInformation!jldxList.action`（每页 15 条、`共 N 页`、`searchId` 跨栏目搜索）、
  `getInformation.action`（id 71711774 / 71736581 原样返回真实 fixture，其余合成）、`rd/download/attachdownload.jsp?res=`（解三层 Base64 返回伪 PDF）、图片。
- **学院官网**：catalog 中全部主机；csw/ccst 学院通知列表与 csw 正文、三家医院正文用 `tests/fixtures/college` 原样，其余合成（boda / eyou / content / divli 结构）。
- **GitHub**：`api.github.com/repos/<o>/<r>/releases/latest`、`github.com/<o>/<r>/releases/latest` → 302 `/releases/tag/v2.0.0`。
- 校园站点存活页：ip / icourses / ilearntec / lib / jwcidentity（匿名态）。

## 数据（`src/world.ts`，确定性 seed）

一学期 25 门课（35 个课表行）、80 条成绩（等级制 16、通过制 5、2 门不及格后重修、1 门 0 学分）、12 场考试（含 1 场未排）、3 条调停课、
200 条 OA 通知（4 条置顶，约 30% 带附件）、6 校区 32 栋楼 1030 间教室、60 门培养方案课程 + 10 个课组、校历/节次（双校区，含停用节次）。

## 注入与统计

| 选项 | 默认 | 说明 |
|---|---|---|
| `rttMs` / `vpnRttMs` / `rttByHost` | 30 / 80 / {} | 每请求固定延迟（发往 vpn.jlu.edu.cn 用 vpnRttMs） |
| `connectRtts` | 0 | 新 TCP 连接额外 RTT 倍数（opt-in；奖励 keep-alive，默认关闭以免夸大新实现收益） |
| `bandwidthKBps` | null | 响应体按带宽追加延迟 |
| `errorRate` / `errorMode` | 0 / status | 随机 502 或直接断连（seed 可复现） |
| `failPaths` | [] | 定点故障：`host/原始路径`（不含 query）返回 500，经 WebVPN 代理同样生效；测回退路径用 |
| `rateLimit` | null | `{windowMs,max}`，每主机×客户端，超限 429 |
| `sessionTtlMs` / `tgcTtlMs` | 30 min / 8 h | 教务/VPN 空闲超时、TGC 有效期 |
| `wechatTtlMs` / `wechatCooldownMs` | 5 min / 60 s | 微信码有效期与重发冷却 |

控制面（不计入统计、无延迟）：`GET /__sim/stats[?client=]`（总数、按主机/路径/客户端（`x-sim-session` 头）、连接数、未路由请求）、
`POST /__sim/reset[?state=1]`、`POST /__sim/config`（JSON 补丁）、`GET /__sim/wechat-code?username=`、`POST /__sim/expire?site=jwxt|cas|vpn|all`、`GET /__sim/ca.pem`、`GET /__sim/info`。

## 测试

`npm test`（`node --test "test/*.test.ts"`）：DES/WebVPN/OA 编解码已知答案 + 性质/模糊测试、证书与 TLS 握手、前缀模式 CAS/EMAP/WebVPN/OA/注入，
以及 **v1 Python 核心对模拟器的完整登录（含二次认证）与 sync 全部模块**（直连 + WebVPN；无 uv 时跳过）。

## 存疑（真实系统行为未知处，取对 v1 有利/最简单的实现）

- 教务会话过期但 TGC 仍有效时，真实 iedu 对 XHR POST 的响应未知；模拟器统一 302 到 CAS（v1 会因此报"返回非 JSON"）。
- 真实 OA 每页条数未知（fixture 为节选），取 15。真实 WebVPN 是否也代理 CAS 未知，按 v1 实现（CAS 直连）。
- 错密锁定阈值与文案、微信码有效期与冷却时间为假设值。
- 延迟模型只有"每请求固定 RTT"，不模拟 TCP/TLS 握手（`connectRtts` 可选），也不模拟服务端处理时间抖动。
