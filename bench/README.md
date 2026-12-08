# bench — 性能/体积基准（新旧同条件，全部打 packages/sim）

```sh
cd bench && npm install && npx playwright install chromium webkit   # 仅 UI 套件需要；playwright 是 devDependency，不进任何产物
node bench/run.mjs v1-python                       # 全部套件：login,sync,query,memory,ui（5 次迭代，本机实测约 3 分钟）
node bench/run.mjs v1-python --suites login --quick  # 冒烟（2 次迭代）
node bench/run.mjs atlas-core                      # 新核心（packages/core/src/app.ts 存在时），否则写 status: unavailable
node bench/run.mjs atlas-ui [--tabs a,b,…]         # 新前端（packages/ui/dist 存在时）
node bench/report.mjs                              # 结果 → docs/rewrite/baseline.md 的自动生成段
npm test                                           # 假宿主自检
```

结果：`bench/results/<target>-<suite>.json`（中位数/最小/最大/均值/p90 + 原始样本 + 环境）。临时目录 `BENCH_SCRATCH`（默认 `bench/.scratch`，已忽略）。

## 场景（`run.mjs` 的 `SCENARIOS`，新旧共用）

| id | 路由 | 每请求 RTT |
|---|---|---|
| local-0 | 直连 | 0（只剩客户端 + 本机开销 = 可控部分） |
| campus-30 | 直连 | 30 ms |
| campus-80 | 直连 | 80 ms |
| webvpn-80 | WebVPN | 80 ms |

## 各 target 怎么跑

- **v1-python**：`bench/v1/driver.py` 在 `uv run --frozen --extra captcha` 下 import 旧 `jlu_toolkit`，`bench/v1/harness.py` 先做隔离：
  HOME/XDG_CONFIG_HOME → 临时目录、`JLU_TOOLKIT_NO_KEYRING=1`、清代理变量、`getaddrinfo`/`socket.connect` 只放行模拟器（其余 **fail closed** 并计入 blocked）、
  只在 Python 内设 `SSL_CERT_FILE`=模拟器 CA；`http.client` 打点统计请求数/连接数。驱动命令：`login|sync|query|e2e|ui|probe`，输出一行 `RESULT {json}`。
- **atlas-core**：`bench/lib/fake-host.mjs` 按 `packages/core/src/host.ts` 实现 HostBridge（`node:http` 直连模拟器前缀模式，不跟随重定向、不存 Cookie、
  保留重复 Set-Cookie；store/prefs 内存实现；`image.decodeGray` 用 Pillow 预解码的 fixture 灰度表 `bench/v1/gray.py`），
  调 `createSuperJLU(host, { simulatorBase })` → `init` → `auth.start/sendCode/verify`（WebVPN 场景走 `vpn.*`）→ `sync.all({force:true})`，
  统计耗时与 `host.http.request` 次数。微信码从 `sim.wechatCode()` 读取。
- **atlas-ui**：静态服务 `packages/ui/dist`，打开 `/?demo=1`。**前端约定**（atlas-ui 需满足才能被测）：
  每个导航按钮带 `data-tab="<id>"`（默认 id 列表 `schedule,grades,academic,rooms,exams,notices,more`，可用 `--tabs` 覆盖）；
  首屏内容就绪时置 `document.documentElement.dataset.ready = '1'`（或 `window.__atlasReady = true`）。
- **UI 口径**（`bench/lib/ui-bench.mjs`，v1 与 atlas 共用）：每次冷加载新 BrowserContext；首屏可交互 = 导航开始→ready 探针为真→双 rAF；
  切换 = `click()`→双 rAF；"含数据"= 再等页面内 fetch 全部结束→双 rAF。非 127.0.0.1 请求一律 abort 并记录。
