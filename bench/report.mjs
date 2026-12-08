#!/usr/bin/env node
// 由 bench/results/*.json 生成 docs/rewrite/baseline.md（v1 基线）。用法：node bench/report.mjs
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './lib/v1.mjs';

const R = n => { const f = join(ROOT, 'bench/results', n + '.json'); return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null; };
const login = R('v1-login'), sync = R('v1-sync'), query = R('v1-query'), mem = R('v1-memory'), ui = R('v1-ui');
const f = (s, d = 0) => (s == null ? '—' : typeof s === 'number' ? s.toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d }) : s);
const med = (s, d = 0) => (s ? f(s.median, d) : '—');
const rng = (s, d = 0) => (s ? `${f(s.median, d)}（${f(s.min, d)}–${f(s.max, d)}）` : '—');
const L = [];
const p = (...xs) => L.push(...xs);

const ver = (readFileSync(join(ROOT, 'jlu_toolkit/__init__.py'), 'utf8').match(/__version__ = "([^"]+)"/) || [])[1] ?? '?';
p(`# SuperJLU v${ver} 基线测量（全部打学校模拟器，不访问真实学校服务器）`, '',
  `> 由 \`node bench/report.mjs\` 根据 \`bench/results/v1-*.json\` 生成；数值为中位数（括号内 最小–最大）。生成时间 ${new Date().toISOString()}。`, '');
const env = login?.env ?? sync?.env;
if (env) p('## 0. 环境与口径', '',
  `- 机器：${env.cpu}（${env.cpus} 核，${env.memGB} GB），${env.os}；Node ${env.node}；v1 Python ${env.python}（\`uv run --frozen --extra captcha\`，不改 uv.lock）。`,
  `- 测量时 1/5/15 分钟负载 ${env.loadavg.join(' / ')}（同机还有其他 Agent 在构建，数值有噪声，看中位数）。git ${env.git}。`,
  '- 学校侧全部由 `packages/sim` 模拟：每个 HTTP 请求固定延迟 RTT（不含 TCP/TLS 握手、服务端处理抖动），数据为真实规模合成学生（25 门课 / 80 条成绩 / 12 场考试 / 200 条通知 / 1030 间教室）。',
  '- v1 进程隔离：HOME、XDG_CONFIG_HOME 指向 scratchpad 临时目录，JLU_TOOLKIT_NO_KEYRING=1；所有主机名解析被替换为模拟器，非回环地址一律拒绝（fail closed）；代理变量清空。',
  '- 场景：`local-0`（RTT 0，只剩客户端 + 本机开销 = **可控部分**）、`campus-30`（校园网直连 30 ms）、`campus-80`（直连 80 ms）、`webvpn-80`（校外 WebVPN 路由，80 ms）。',
  '- "往返数" = v1 进程发出的 HTTP 请求数（http.client.putrequest 计数；run.mjs 对每次迭代断言它与模拟器侧计数相等）；v1 用 urllib，每个请求新建一条连接（连接数 = 请求数）。', '');

p('## 1. 主 Agent 已测（真机/构建产物）', '',
  '以下数字由主 Agent 测得并提供，本任务未复测（方法栏只写任务书给出的信息）。', '',
  '| 指标 | v1 基线 | 方法 |', '|---|---|---|',
  '| Android APK 体积 | 40,074,210 B | 主 Agent 提供 |',
  '| Windows EXE 体积 | 23,854,816 B | 主 Agent 提供 |',
  '| Android 冷启动到内容稳定 | 2.70 / 2.95 / 2.99 s | Android 模拟器 sjlu35，截屏差分 |',
  '| Android 内存 | PSS 121 MB / RSS 290 MB | 主 Agent 提供 |',
  '| 源码桌面空数据启动 | 28–31 ms | 主 Agent 提供 |',
  `| 首页 HTML | 246,482 B | 主 Agent 提供${ui?.datasets?.demo?.homeHtmlBytes ? `；本基准实测 ${f(ui.datasets.demo.homeHtmlBytes)} B` : ''} |`,
  '| pytest | 677 过 1 败（台账 X1） | 主 Agent 提供 |',
  '| Android 构建 | 9 分钟 | 主 Agent 提供 |', '');

if (login) {
  p('## 2. 登录（密码 + 图形码自动识别 + 微信码）', '',
    '一次完整登录 = 取登录页 → 提交 rsa → 二次认证页 → 取图形码 → 本地识别 → recheckcode 发微信码 → 提交微信码 → 回跳教务 → 预进入课表/成绩应用。微信码由模拟器控制面读取，**不计入耗时**（真实场景还要加用户看手机输入的时间）。', '',
    '| 场景 | 总耗时 ms（进程内首次） | 总耗时 ms（热态） | 往返数 | 图形码尝试 | 密码步 ms | 发码步 ms | 验证步 ms |', '|---|---|---|---|---|---|---|---|');
  for (const [id, s] of Object.entries(login.scenarios))
    p(`| ${id} | ${rng(s.cold.totalMs)} | ${rng(s.warm.totalMs)} | ${med(s.cold.requests)}（密码 ${med(s.cold.phases.password.requests)} / 发码 ${med(s.cold.phases.send_code.requests)} / 验证 ${med(s.cold.phases.verify.requests)}） | ${med(s.cold.captchaAttempts)} | ${med(s.cold.phases.password.ms)} | ${med(s.cold.phases.send_code.ms)} | ${med(s.cold.phases.verify.ms)} |`);
  p('', '"热态"为同一进程第二次登录（流程相同：同样 12/13 个往返、同样走二次认证）。两者之差推测主要来自 Pillow 与验证码模板的惰性导入（未单独测量），桌面版每次启动后的第一次登录都要付。', '');
}

if (sync) {
  p('## 3. 同步（v1 `ui.refresh_from_jwxt`，即界面"刷新"的全量同步）', '',
    '| 场景 | 首次同步 ms | 往返数 | 经 WebVPN | 再次同步 ms（学业缓存命中） | 往返数 |', '|---|---|---|---|---|---|');
  for (const [id, s] of Object.entries(sync.scenarios)) p(`| ${id} | ${rng(s.cold.totalMs)} | ${med(s.cold.requests)} | ${s.cold.viaVpn ? med(s.cold.viaVpn) : '—'} | ${rng(s.warm.totalMs)} | ${med(s.warm.requests)} |`);
  const c = sync.scenarios['campus-30']?.cold, v = sync.scenarios['webvpn-80']?.cold, z = sync.scenarios['local-0']?.cold;
  if (c) {
    p('', '各模块（首次同步；term = 取当前学期，含其他模块内部再次调用的累计）：', '',
      '| 模块 | local-0 ms | campus-30 ms | webvpn-80 ms | 往返数 |', '|---|---|---|---|---|');
    for (const m of Object.keys(c.modules)) p(`| ${m} | ${med(z?.modules[m]?.ms, 1)} | ${med(c.modules[m].ms)} | ${med(v?.modules[m]?.ms)} | ${med(c.modules[m].requests)} |`);
    const r = c.result;
    p('', `结果：课表 ${r.schedule?.count} 行（${c.counts?.courses} 门）、成绩 ${r.grades?.count} 条（80 行中 0 学分 1 条被 v1 丢弃）、考试 ${r.exams?.count}、节次 ${r.periods?.count}、官方绩点 ${r.official_gpa?.source}、学业课组 ${r.completion?.groups}、培养方案课程 ${r.plan_courses?.count}、调停课 ${r.schedule_adjustments?.rows}（应用 ${r.schedule_adjustments?.applied}）、校内通知 ${r.oa_notices?.count} 条（${r.oa_notices?.pages_scanned} 页；v1 全局刷新只取前 5 页，模拟器共 200 条）。`, '');
    if (z) p(`**可控 vs 网络受限**：local-0 首次同步 ${med(z.totalMs)} ms 是客户端 + 本机开销（可控部分）；campus-30 比它多出的 ≈ ${f(c.totalMs.median - z.totalMs.median)} ms ≈ 往返数 ${med(c.requests)} × 30 ms，属网络受限部分。新实现要明显缩短同步耗时，必须减少串行往返数（并行 / 复用连接与会话 / 不重复进入应用和门户），只优化本地代码最多省下 local-0 这一小块。`, '');
  }
}

if (query) {
  p('## 4. 查询（本地）', '',
    '| 项目 | 结果 |', '|---|---|',
    `| 绩点计算 \`core.gpa\`（${query.grades} 条成绩） | ${rng(query.gpaCoreMs, 3)} ms |`,
    `| \`/api/data\` 快照生成（\`Store.snapshot\`） | ${rng(query.apiDataMs, 2)} ms，${f(query.apiDataBytes)} B |`,
    `| 通知搜索（本地缓存 ${query.noticeCount} 条，关键词"通知"命中 ${query.noticeSearchHits}） | ${rng(query.noticeSearchMs, 2)} ms |`,
    `| 空教室查询（无缓存：元数据发现 + 方案试探） | ${rng(query.rooms.cold.ms)} ms，${med(query.rooms.cold.requests)} 个往返，${query.rooms.cold.rooms} 间 |`,
    `| 空教室查询（profile 缓存命中） | ${rng(query.rooms.warm.ms)} ms，${med(query.rooms.warm.requests)} 个往返 |`,
    `| 空教室查询（再次） | ${rng(query.rooms.warm2.ms)} ms，${med(query.rooms.warm2.requests)} 个往返 |`, '',
    '空教室查询含网络（RTT 30 ms）。v1 首次查询（无 rooms_profile/rooms_meta 缓存）先进入应用，`emap.discover` 不论命中与否抓取全部 13 个候选视图脚本（上限 30），随后 `rooms.fetch_meta` 把 4 个候选模块（kxjscx/kxjas/kxjs/jscx）× 4 种取法（POST、GET ?*json=1、POST *json=1、GET）共 16 个请求全部发出并合并（命中后不停止）。下列地址在模拟器上 404（模拟器只实现 `kxjscx.do` 元数据与 `cxkxjs.do`；真实服务器上存在的视图脚本还会把其中引用的脚本继续入队，所以首次往返数是下限估计）：', '',
    ...(query.roomsUnroutedProbes ?? []).map(u => '- `' + u + '`'), '');
}

if (ui) {
  p('## 5. 页面切换与首屏（Playwright）', '');
  if (ui.status === 'unavailable') p(`未测：${ui.reason}`, '');
  else {
    p(ui.note, '', `浏览器：${Object.entries(ui.engines).map(([k, v]) => `${k} ${v}`).join('，')}（headless，视口 1280×860）。`, '', '| 数据集 | 首页 HTML B（gzip / br） | /api/data B（gzip / br） |', '|---|---|---|');
    for (const [ds, d] of Object.entries(ui.datasets)) p(`| ${ds} | ${f(d.homeHtmlBytes)}（${f(d.homeHtmlGzip)} / ${f(d.homeHtmlBrotli)}） | ${f(d.apiDataBytes)}（${f(d.apiDataGzip)} / ${f(d.apiDataBrotli)}） |`);
    p('', '| 数据集 / 引擎 | 首屏可交互 ms | DOMContentLoaded ms | 切换：双 rAF ms | 切换：JS+样式布局 ms | 切换含数据加载 ms | 首次进入 tab（双 rAF）ms |', '|---|---|---|---|---|---|---|');
    for (const [ds, d] of Object.entries(ui.datasets)) for (const [en, e] of Object.entries(d.engines)) {
      if (e.error) { p(`| ${ds} / ${en} | 出错：${e.error.slice(0, 80)} | | | | |`); continue; }
      p(`| ${ds} / ${en} | ${rng(e.interactiveMs)} | ${rng(e.domContentLoadedMs)} | ${rng(e.switchMs, 1)} | ${rng(e.switchLayoutMs, 2)} | ${rng(e.switchSettledMs, 1)} | ${rng(e.firstVisitMs, 1)} |`);
    }
    const tabs = ['kb', 'cj', 'xy', 'js', 'ks', 'oa', 'sz'];
    p('', '说明：headless 下 rAF 按 60 Hz 触发，双 rAF 读数下限约 2 帧（33 ms）；"含数据加载"在没有 fetch 时等于 4 帧（约 67 ms）；WebKit 的 performance.now 精度为 1 ms。', '', '各 tab 稳态切换（点击→JS+样式布局完成，中位 ms；双 rAF 读数被帧率量化，见上表）：', '', '| 数据集 / 引擎 | ' + tabs.join(' | ') + ' |', '|---|' + tabs.map(() => '---').join('|') + '|');
    for (const [ds, d] of Object.entries(ui.datasets)) for (const [en, e] of Object.entries(d.engines)) if (!e.error) p(`| ${ds} / ${en} | ` + tabs.map(t => med(e.byTab[t]?.steadyLayoutMs, 2)).join(' | ') + ' |');
    const errs = Object.entries(ui.datasets).flatMap(([ds, d]) => Object.entries(d.engines).flatMap(([en, e]) => (e.pageErrors ?? []).map(x => `${ds}/${en}: ${x}`)));
    const blocked = Object.entries(ui.datasets).flatMap(([, d]) => Object.values(d.engines).flatMap(e => e.blocked ?? []));
    p('', `页面脚本错误：${errs.length ? errs.map(x => '`' + x + '`').join('；') : '无'}。被拦截的外部请求：${blocked.length ? [...new Set(blocked)].join('、') : '无'}。`, '');
  }
}

if (mem) {
  p('## 6. 内存（v1 桌面内核进程 RSS）', '',
    '| 时点 | RSS |', '|---|---|',
    `| 启动后空闲（已登录、尚无数据） | ${rng(mem.idleKB && { ...mem.idleKB, median: mem.idleKB.median / 1024, min: mem.idleKB.min / 1024, max: mem.idleKB.max / 1024 }, 1)} MiB |`,
    `| 全量同步后（UI 进程内 POST /api/refresh） | ${rng(mem.afterSyncKB && { ...mem.afterSyncKB, median: mem.afterSyncKB.median / 1024, min: mem.afterSyncKB.min / 1024, max: mem.afterSyncKB.max / 1024 }, 1)} MiB |`,
    `| 同步后再取 3 次 /api/data | ${rng(mem.afterDataKB && { ...mem.afterDataKB, median: mem.afterDataKB.median / 1024, min: mem.afterDataKB.min / 1024, max: mem.afterDataKB.max / 1024 }, 1)} MiB |`, '',
    '这是源码运行的 Python 进程（macOS `ps -o rss`），不含浏览器/WebView 进程；Windows EXE（PyInstaller 解包）与 Android（Chaquopy + WebView，PSS 121 MB）更大，见 §1。', '');
}

// 只替换 docs/rewrite/baseline.md 中 <!-- bench:begin --> … <!-- bench:end --> 之间的自动部分，手写分析保留
const target = join(ROOT, 'docs/rewrite/baseline.md');
const begin = '<!-- bench:begin（由 node bench/report.mjs 生成，勿手改） -->', end = '<!-- bench:end -->';
const auto = begin + '\n' + L.join('\n') + '\n' + end;
const cur = existsSync(target) ? readFileSync(target, 'utf8') : '';
const i = cur.indexOf(begin.slice(0, 17)), j = cur.indexOf(end);
writeFileSync(target, i >= 0 && j > i ? cur.slice(0, i) + auto + cur.slice(j + end.length) : (cur ? cur + '\n' : '') + auto + '\n');
console.log('更新 docs/rewrite/baseline.md 自动部分（' + L.length + ' 行）');
