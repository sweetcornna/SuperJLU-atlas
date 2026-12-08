#!/usr/bin/env node
// SuperJLU 基准入口：node bench/run.mjs <target> [--suites a,b] [--iterations N] [--quick]
//   target = v1-python | atlas-core | atlas-ui
// 全部打 packages/sim（学校模拟器），绝不访问真实学校服务器。结果写 bench/results/<target>-<suite>.json。
import { writeFileSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { gzipSync, brotliCompressSync } from 'node:zlib';
import os from 'node:os';
import http from 'node:http';
import { createSim } from '../packages/sim/src/server.ts';
import { ROOT, runDriver, startDriver, scratchDir } from './lib/v1.mjs';
import { summarize, pick } from './lib/stats.mjs';
import { loadPlaywright, measureUi } from './lib/ui-bench.mjs';
import { createFakeHost } from './lib/fake-host.mjs';

const argv = process.argv.slice(2);
const target = argv[0];
const opt = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const quick = argv.includes('--quick');
const ITER = Number(opt('--iterations', quick ? 2 : 5));
const RESULTS = join(ROOT, 'bench/results');
mkdirSync(RESULTS, { recursive: true });
const log = (...a) => console.error('[bench]', ...a);

// 同一套延迟场景供新旧实现对比：校园网直连 30 ms、直连 80 ms、校外 WebVPN 80 ms、0 ms（只剩客户端 + 本机开销 = 可控部分）
export const SCENARIOS = [
  { id: 'local-0', route: 'direct', rttMs: 0, vpnRttMs: 0 },
  { id: 'campus-30', route: 'direct', rttMs: 30, vpnRttMs: 30 },
  { id: 'campus-80', route: 'direct', rttMs: 80, vpnRttMs: 80 },
  { id: 'webvpn-80', route: 'webvpn', rttMs: 80, vpnRttMs: 80 },
];

function env() {
  let rev = ''; try { rev = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT }).toString().trim(); } catch { /* ignore */ }
  let py = ''; try { py = execFileSync('uv', ['run', '--frozen', '--project', ROOT, 'python', '-c', 'import sys,ssl;print(sys.version.split()[0], ssl.OPENSSL_VERSION)'], { cwd: ROOT }).toString().trim(); } catch { /* ignore */ }
  return { date: new Date().toISOString(), git: rev, node: process.version, python: py, os: `${os.type()} ${os.release()} ${os.arch()}`, cpu: os.cpus()[0]?.model, cpus: os.cpus().length, memGB: Math.round(os.totalmem() / 2 ** 30), loadavg: os.loadavg().map(x => Math.round(x * 100) / 100) };
}
function save(name, obj) { const f = join(RESULTS, name + '.json'); writeFileSync(f, JSON.stringify(obj, null, 1) + '\n'); log('写入', f); return obj; }
const ok = r => { if (r.code !== 0 || !r.result) throw new Error('driver 失败：' + r.stderr.slice(-3000)); return r.result; };

// ---------------- v1-python ----------------
async function v1Login() {
  const out = { target: 'v1-python', suite: 'login', env: env(), iterations: ITER, note: '每次迭代 = 新进程 + 新 HOME + 模拟器状态重置；iteration[0] 为进程内首次登录（含 Pillow/模板惰性导入），warm 为同进程第 2 次', scenarios: {} };
  for (const sc of SCENARIOS) {
    const sim = await createSim({ rttMs: sc.rttMs, vpnRttMs: sc.vpnRttMs, certDir: scratchDir('certs') });
    const cold = [], warm = [];
    for (let i = 0; i < ITER; i++) {
      sim.reset(true);
      const home = scratchDir('home');
      const v0 = sim.stats.viaVpn;
      const r = ok(await runDriver(sim, home, ['login', '--route', sc.route, '--repeat', '2']));
      for (const it of r.iterations) if (it.total.requests !== it.total.sim_requests) throw new Error(`客户端/模拟器计数不一致 ${it.total.requests} != ${it.total.sim_requests}`);
      if (sc.route === 'webvpn' && sim.stats.viaVpn === v0) throw new Error('webvpn 场景没有请求经过 WebVPN');
      cold.push(r.iterations[0]); warm.push(r.iterations[1]);
      rmSync(home, { recursive: true, force: true });
    }
    out.scenarios[sc.id] = {
      ...sc, unrouted: sim.stats.unrouted.length,
      cold: { totalMs: summarize(pick(cold, 'total.ms')), requests: summarize(pick(cold, 'total.requests')), connections: summarize(pick(cold, 'total.connections')),
        phases: Object.fromEntries(['password', 'send_code', 'verify'].map(p => [p, { ms: summarize(pick(cold, `phases.${p}.ms`)), requests: summarize(pick(cold, `phases.${p}.requests`)) }])),
        captchaAttempts: summarize(pick(cold, 'phases.send_code.captcha_attempts')) },
      warm: { totalMs: summarize(pick(warm, 'total.ms')), requests: summarize(pick(warm, 'total.requests')),
        phases: Object.fromEntries(['password', 'send_code', 'verify'].map(p => [p, { ms: summarize(pick(warm, `phases.${p}.ms`)), requests: summarize(pick(warm, `phases.${p}.requests`)) }])) },
      raw: { cold, warm },
    };
    log('login', sc.id, out.scenarios[sc.id].cold.totalMs, out.scenarios[sc.id].warm.totalMs);
    await sim.close();
  }
  return save('v1-login', out);
}

async function v1Sync() {
  const out = { target: 'v1-python', suite: 'sync', env: env(), iterations: ITER, note: 'cold = 登录后首次 sync（学业/培养方案无缓存）；warm = 紧接着第二次 sync（学业缓存命中）。每次 sync 为独立进程（模拟 UI 刷新），进程启动与 import 不计入。', scenarios: {} };
  for (const sc of SCENARIOS) {
    const sim = await createSim({ rttMs: 0, vpnRttMs: 0, certDir: scratchDir('certs') });
    const cold = [], warm = [];
    for (let i = 0; i < ITER; i++) {
      sim.reset(true); Object.assign(sim.opts, { rttMs: 0, vpnRttMs: 0 });
      const home = scratchDir('home');
      ok(await runDriver(sim, home, ['login', '--route', sc.route]));
      Object.assign(sim.opts, { rttMs: sc.rttMs, vpnRttMs: sc.vpnRttMs });
      const v0 = sim.stats.viaVpn;
      const c = ok(await runDriver(sim, home, ['sync']));
      const v1 = sim.stats.viaVpn;
      const w = ok(await runDriver(sim, home, ['sync']));
      for (const x of [c, w]) if (x.total.requests !== x.total.sim_requests) throw new Error(`客户端/模拟器计数不一致 ${x.total.requests} != ${x.total.sim_requests}`);
      c.viaVpn = v1 - v0; w.viaVpn = sim.stats.viaVpn - v1;
      if (sc.route === 'webvpn' && (!c.viaVpn || !w.viaVpn)) throw new Error('webvpn 场景 sync 没有经过 WebVPN');
      if (c.error || w.error) throw new Error('sync 失败 ' + (c.error || w.error));
      cold.push(c); warm.push(w);
      rmSync(home, { recursive: true, force: true });
    }
    const mods = Object.keys(cold[0].modules);
    const agg = runs => ({ totalMs: summarize(pick(runs, 'total.ms')), requests: summarize(pick(runs, 'total.requests')), connections: summarize(pick(runs, 'total.connections')),
      modules: Object.fromEntries(mods.map(m => [m, { ms: summarize(pick(runs, `modules.${m}.ms`)), requests: summarize(pick(runs, `modules.${m}.requests`)) }])),
      viaVpn: summarize(pick(runs, 'viaVpn')), result: runs[0].result, counts: runs[0].counts });
    out.scenarios[sc.id] = { ...sc, unrouted: sim.stats.unrouted.length, cold: agg(cold), warm: agg(warm) };
    log('sync', sc.id, out.scenarios[sc.id].cold.totalMs, out.scenarios[sc.id].warm.totalMs);
    await sim.close();
  }
  return save('v1-sync', out);
}

async function v1Query() {
  const sim = await createSim({ rttMs: 30, vpnRttMs: 30, certDir: scratchDir('certs') });
  const runs = [];
  for (let i = 0; i < ITER; i++) {
    sim.reset(true); Object.assign(sim.opts, { rttMs: 0, vpnRttMs: 0 });
    const home = scratchDir('home');
    ok(await runDriver(sim, home, ['login']));
    ok(await runDriver(sim, home, ['sync']));
    Object.assign(sim.opts, { rttMs: 30, vpnRttMs: 30 });
    const before = sim.stats.unrouted.length;
    const q = ok(await runDriver(sim, home, ['query']));
    q.unrouted = sim.stats.unrouted.slice(before).map(u => u.method + ' ' + u.url);
    runs.push(q);
    rmSync(home, { recursive: true, force: true });
  }
  await sim.close();
  return save('v1-query', { target: 'v1-python', suite: 'query', env: env(), iterations: ITER,
    note: '本地计算在 Python 进程内循环取均值；空教室经 v1 rooms_api（含网络，RTT 30 ms）：cold = 无 rooms_profile/rooms_meta 缓存，warm = profile 已缓存',
    gpaCoreMs: summarize(pick(runs, 'gpa_core_ms')), grades: runs[0].grades, apiDataMs: summarize(pick(runs, 'api_data_ms')), apiDataBytes: runs[0].api_data_bytes,
    rooms: Object.fromEntries(['cold', 'warm', 'warm2'].map(k => [k, { ms: summarize(pick(runs, `rooms.${k}.ms`)), requests: summarize(pick(runs, `rooms.${k}.requests`)), rooms: runs[0].rooms[k].rooms, error: runs[0].rooms[k].error }])),
    roomsUnroutedProbes: [...new Set(runs[0].unrouted)], noticeSearchMs: summarize(pick(runs, 'notice_search_ms')), noticeSearchHits: runs[0].notice_search_hits, noticeCount: runs[0].notice_list_count, raw: runs });
}

function rssKB(pid) { const r = spawnSync('ps', ['-o', 'rss=', '-p', String(pid)]); return Number(String(r.stdout).trim()) || null; }
function get(url, headers = {}, method = 'GET', body) {
  return new Promise((res, rej) => { const u = new URL(url); const q = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: { ...headers, ...(body ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } : {}) }, agent: false }, r => { const c = []; r.on('data', d => c.push(d)); r.on('end', () => res({ status: r.statusCode, body: Buffer.concat(c), headers: r.headers })); }); q.on('error', rej); if (body) q.write(body); q.end(); });
}
// v1 UI：/?t=<token> → 302 / 并下发会话 Cookie；之后带 Cookie + X-SuperJLU-Token 访问
async function v1Ui(server, headers) {
  const first = await get(server.url, headers);
  const cookie = [].concat(first.headers['set-cookie'] ?? []).map(c => c.split(';')[0]).join('; ');
  const h = cookie ? { ...headers, cookie } : headers;
  const home = first.status === 302 ? await get(new URL(first.headers.location, server.url).toString(), h) : first;
  if (home.status !== 200 || !home.body.length) throw new Error('v1 首页取不到：' + home.status);
  return { home, data: await get(new URL('/api/data', server.url).toString(), h), headers: h };
}

async function v1Memory() {
  const sim = await createSim({ rttMs: 0, vpnRttMs: 0, certDir: scratchDir('certs') });
  const samples = [];
  for (let i = 0; i < Math.min(ITER, 3); i++) {
    sim.reset(true);
    const home = scratchDir('home');
    ok(await runDriver(sim, home, ['login']));
    const srv = await startDriver(sim, home, ['ui']);
    const pid = srv.info.pid, H = { 'X-SuperJLU-Token': srv.info.token };
    await new Promise(r => setTimeout(r, 500));
    const idle = rssKB(pid);
    const { headers: HC } = await v1Ui(srv.info, H);
    const afterPage = rssKB(pid);
    const t0 = performance.now();
    const rf = await get(new URL('/api/refresh', srv.info.url).toString(), HC, 'POST', '{}');
    const refreshMs = performance.now() - t0;
    const afterSync = rssKB(pid);
    for (let k = 0; k < 3; k++) await get(new URL('/api/data', srv.info.url).toString(), HC);
    const afterData = rssKB(pid);
    samples.push({ pid, idleKB: idle, afterPageKB: afterPage, afterSyncKB: afterSync, afterDataKB: afterData, refreshStatus: rf.status, refreshOk: JSON.parse(rf.body.toString()).ok === true, refreshMs });
    if (rf.status !== 200) throw new Error('UI 进程内同步失败 ' + rf.status + rf.body.toString().slice(0, 300));
    srv.proc.kill('SIGTERM');
    rmSync(home, { recursive: true, force: true });
  }
  await sim.close();
  return save('v1-memory', { target: 'v1-python', suite: 'memory', env: env(), note: 'v1 本地 UI 服务进程（python -m 等价：driver.py ui，即桌面版内核）的 RSS（ps -o rss，KiB）；afterSync = 经 UI 进程内 POST /api/refresh 全量同步后',
    idleKB: summarize(pick(samples, 'idleKB')), afterPageKB: summarize(pick(samples, 'afterPageKB')), afterSyncKB: summarize(pick(samples, 'afterSyncKB')), afterDataKB: summarize(pick(samples, 'afterDataKB')), samples });
}

async function v1UiSuite() {
  const pw = await loadPlaywright();
  if (pw.error) return save('v1-ui', { target: 'v1-python', suite: 'ui', status: 'unavailable', reason: pw.error });
  const sim = await createSim({ rttMs: 0, vpnRttMs: 0, certDir: scratchDir('certs') });
  const out = { target: 'v1-python', suite: 'ui', env: env(), engines: {}, datasets: {}, note: '7 个 tab：kb 课表 / cj 成绩 / xy 学业 / js 空教室 / ks 考试 / oa 通知 / sz 设置。ms = 点击→双 rAF；settledMs = 点击→页面内 fetch 全部完成→双 rAF。interactive = 导航开始→课表网格出现第一个课程块（#grid .cls）→双 rAF；layoutMs = 点击→强制样式与布局完成（不受帧率量化）。预置 localStorage 跳过成绩页首访说明弹窗。' };
  for (const ds of ['demo', 'synced']) {
    sim.reset(true);
    const home = scratchDir('home');
    if (ds === 'synced') { ok(await runDriver(sim, home, ['login'])); ok(await runDriver(sim, home, ['sync'])); }
    const srv = await startDriver(sim, home, ds === 'demo' ? ['ui', '--demo'] : ['ui']);
    const H = { 'X-SuperJLU-Token': srv.info.token };
    const { home: page, data } = await v1Ui(srv.info, H);
    out.datasets[ds] = { homeHtmlBytes: page.body.length, homeHtmlGzip: gzipSync(page.body).length, homeHtmlBrotli: brotliCompressSync(page.body).length,
      apiDataBytes: data.body.length, apiDataGzip: gzipSync(data.body).length, apiDataBrotli: brotliCompressSync(data.body).length, engines: {} };
    for (const engine of opt('--engines', 'chromium,webkit').split(',')) {
      try {
        const r = await measureUi(pw, { engine, url: srv.info.url, tabs: ['kb', 'cj', 'xy', 'js', 'ks', 'oa', 'sz'], tabSelector: 'nav button[data-t="{id}"]',
          readyProbe: "document.querySelector('#grid .cls')", loads: quick ? 2 : ITER, rounds: quick ? 3 : 10 });
        const sw = r.switches.filter(s => !s.missing);
        const byTab = Object.fromEntries(['kb', 'cj', 'xy', 'js', 'ks', 'oa', 'sz'].map(t => [t, {
          first: sw.find(s => s.to === t && s.first) ?? null,
          steadyMs: summarize(sw.filter(s => s.to === t && !s.first).map(s => s.ms)), steadySyncMs: summarize(sw.filter(s => s.to === t && !s.first).map(s => s.syncMs)), steadyLayoutMs: summarize(sw.filter(s => s.to === t && !s.first).map(s => s.layoutMs)), steadySettledMs: summarize(sw.filter(s => s.to === t && !s.first).map(s => s.settledMs)) }]));
        out.datasets[ds].engines[engine] = {
          interactiveMs: summarize(pick(r.loads, 'interactive')), domContentLoadedMs: summarize(pick(r.loads, 'domContentLoaded')), loadMs: summarize(pick(r.loads, 'load')),
          switchMs: summarize(sw.filter(s => !s.first).map(s => s.ms)), switchSettledMs: summarize(sw.filter(s => !s.first).map(s => s.settledMs)), switchSyncMs: summarize(sw.filter(s => !s.first).map(s => s.syncMs)), switchLayoutMs: summarize(sw.filter(s => !s.first).map(s => s.layoutMs)),
          firstVisitMs: summarize(sw.filter(s => s.first).map(s => s.ms)), byTab, pageErrors: [...new Set(r.loads.flatMap(l => l.errors))], blocked: [...new Set(r.blocked)], missingTabs: r.switches.filter(s => s.missing).map(s => s.to) };
        out.engines[engine] = `${r.version}（${r.channel}）`;
        log('ui', ds, engine, out.datasets[ds].engines[engine].interactiveMs, out.datasets[ds].engines[engine].switchMs);
      } catch (e) { out.datasets[ds].engines[engine] = { error: String(e).slice(0, 500) }; log('ui', ds, engine, 'ERROR', e); }
    }
    srv.proc.kill('SIGTERM');
    rmSync(home, { recursive: true, force: true });
  }
  await sim.close();
  return save('v1-ui', out);
}

// ---------------- atlas-core ----------------
async function atlasCore() {
  const app = join(ROOT, 'packages/core/src/app.ts');
  if (!existsSync(app)) return save('atlas-core', { target: 'atlas-core', status: 'unavailable', reason: 'packages/core/src/app.ts 尚不存在（新核心未合入）；接口按 host.ts/api.ts 已就绪', env: env() });
  const gray = JSON.parse(execFileSync('uv', ['run', '--frozen', '--extra', 'captcha', '--project', ROOT, 'python', join(ROOT, 'bench/v1/gray.py'), ROOT], { cwd: ROOT, maxBuffer: 1 << 26 }).toString());
  const { createSuperJLU } = await import(app);
  const out = { target: 'atlas-core', env: env(), iterations: ITER, scenarios: {} };
  for (const sc of SCENARIOS) {
    const sim = await createSim({ rttMs: sc.rttMs, vpnRttMs: sc.vpnRttMs, httpsPort: null });
    const runs = [];
    for (let i = 0; i < ITER; i++) {
      sim.reset(true);
      const host = createFakeHost({ simBase: sim.baseUrl, gray });
      const core = createSuperJLU(host, { simulatorBase: sim.baseUrl });
      const t0 = performance.now(); await core.init(); const initMs = performance.now() - t0;
      if (sc.route === 'webvpn') await core.settings.set('route', 'webvpn');
      const acct = sim.world.accounts[0];
      const r0 = host.counters.requests, t1 = performance.now();
      const start = sc.route === 'webvpn' ? core.vpn : core.auth;
      let step = await start.start(acct.username, acct.password, false);
      if (step.step === 'need-second-factor') { step = await start.sendCode(); step = await start.verify(sim.wechatCode(acct.username) ?? ''); }
      const loginMs = performance.now() - t1, loginReq = host.counters.requests - r0;
      if (step.step !== 'success') throw new Error('atlas-core 登录失败 ' + JSON.stringify(step));
      const r1 = host.counters.requests, t2 = performance.now();
      const st = await core.sync.all({ force: true });
      const syncMs = performance.now() - t2, syncReq = host.counters.requests - r1;
      runs.push({ initMs, loginMs, loginReq, syncMs, syncReq, modules: st });
    }
    out.scenarios[sc.id] = { ...sc, initMs: summarize(pick(runs, 'initMs')), loginMs: summarize(pick(runs, 'loginMs')), loginRequests: summarize(pick(runs, 'loginReq')),
      syncMs: summarize(pick(runs, 'syncMs')), syncRequests: summarize(pick(runs, 'syncReq')), modules: runs[0].modules, unrouted: sim.stats.unrouted };
    await sim.close();
  }
  return save('atlas-core', out);
}

// ---------------- atlas-ui ----------------
async function atlasUi() {
  const dist = join(ROOT, 'packages/ui/dist');
  if (!existsSync(join(dist, 'index.html'))) return save('atlas-ui', { target: 'atlas-ui', status: 'unavailable', reason: 'packages/ui/dist/index.html 尚不存在（前端未构建/未合入）', env: env() });
  const pw = await loadPlaywright();
  if (pw.error) return save('atlas-ui', { target: 'atlas-ui', status: 'unavailable', reason: pw.error });
  // 静态服务 dist；约定：导航按钮带 [data-tab]，首屏内容就绪时 document.documentElement.dataset.ready === '1'（或 window.__atlasReady）
  const { createReadStream, statSync } = await import('node:fs');
  const types = { '.html': 'text/html;charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
  const srv = http.createServer((q, r) => { let p = join(dist, decodeURIComponent(new URL(q.url, 'http://x').pathname)); try { if (statSync(p).isDirectory()) p = join(p, 'index.html'); r.writeHead(200, { 'content-type': types[p.slice(p.lastIndexOf('.'))] ?? 'application/octet-stream' }); createReadStream(p).pipe(r); } catch { r.writeHead(404); r.end(); } });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}/?demo=1`;
  const out = { target: 'atlas-ui', env: env(), engines: {} };
  const tabs = (opt('--tabs', 'schedule,grades,academic,rooms,exams,notices,more')).split(',');
  for (const engine of ['chromium', 'webkit']) {
    try {
      const r = await measureUi(pw, { engine, url, tabs, tabSelector: '[data-tab="{id}"]', readyProbe: "document.documentElement.dataset.ready === '1' || window.__atlasReady === true", loads: ITER, rounds: 10 });
      const sw = r.switches.filter(s => !s.missing);
      out.engines[engine] = { version: `${r.version}（${r.channel}）`, interactiveMs: summarize(pick(r.loads, 'interactive')), switchMs: summarize(sw.filter(s => !s.first).map(s => s.ms)), switchLayoutMs: summarize(sw.filter(s => !s.first).map(s => s.layoutMs)), switchSettledMs: summarize(sw.filter(s => !s.first).map(s => s.settledMs)), firstVisitMs: summarize(sw.filter(s => s.first).map(s => s.ms)), missingTabs: r.switches.filter(s => s.missing).map(s => s.to), blocked: r.blocked };
    } catch (e) { out.engines[engine] = { error: String(e).slice(0, 500) }; }
  }
  srv.close();
  return save('atlas-ui', out);
}

const V1 = { login: v1Login, sync: v1Sync, query: v1Query, memory: v1Memory, ui: v1UiSuite };
if (target === 'v1-python') {
  const suites = opt('--suites', Object.keys(V1).join(',')).split(',');
  for (const s of suites) { if (!V1[s]) throw new Error('未知 suite ' + s); log('== v1-python', s); await V1[s](); }
} else if (target === 'atlas-core') await atlasCore();
else if (target === 'atlas-ui') await atlasUi();
else { console.error('用法：node bench/run.mjs <v1-python|atlas-core|atlas-ui> [--suites login,sync,query,memory,ui] [--iterations N] [--quick]'); process.exit(2); }
