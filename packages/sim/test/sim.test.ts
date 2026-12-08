import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createSim, type Sim } from '../src/server.ts';
import { strEnc } from '../src/des.ts';
import { vpnUrl, oaAttachRes } from '../src/codec.ts';
import { Client, form } from './client.ts';

let sim: Sim;
before(async () => { sim = await createSim({ rttMs: 0, vpnRttMs: 0, httpsPort: null }); });
after(async () => { await sim.close(); });

const SVC = 'https://iedu.jlu.edu.cn/';
const LOGIN = 'https://cas.jlu.edu.cn/tpass/login?service=' + encodeURIComponent(SVC);
const lt = (html: string) => /name="lt" value="([^"]+)"/.exec(html)![1]!;
async function passwordStep(c: Client, user = 'simstu', pass = 'Sim-Passw0rd!', service = SVC) {
  const url = 'https://cas.jlu.edu.cn/tpass/login?service=' + encodeURIComponent(service);
  const page = await c.raw('GET', url);
  const l = lt(page.text);
  return c.raw('POST', url, form({ rsa: strEnc(user + pass + l, '1', '2', '3'), ul: user.length, pl: pass.length, sl: 0, lt: l, execution: 'e1s1', _eventId: 'submit' }));
}
function captchaLabel(c: Client): string { return sim.state.cas.get(c.cookie('cas.jlu.edu.cn', 'tpasssessionid')!)!.captcha!.label; }
async function fullLogin(c: Client, service = SVC) {
  const r = await passwordStep(c, 'simstu', 'Sim-Passw0rd!', service);
  assert.match(r.text, /二次认证/);
  await c.raw('GET', 'https://cas.jlu.edu.cn/tpass/code?1');
  const code = captchaLabel(c);
  const rc = await c.raw('GET', `https://cas.jlu.edu.cn/tpass/recheckcode?code=${code}&t=1`, undefined, { 'x-requested-with': 'XMLHttpRequest' });
  assert.ok(rc.setCookies.some(s => s.startsWith('recheck_mobile_error_info=success')));
  const wx = sim.wechatCode('simstu')!;
  const r2 = await c.raw('POST', 'https://cas.jlu.edu.cn/tpass/login?service=' + encodeURIComponent(service), form({ rsa: '', ul: '', pl: '', sl: '', lt: lt(r.text), execution: 'e1s2', _eventId: 'submit', code, WxCode: wx, not_exit_number: '', service_id: '' }));
  assert.equal(r2.status, 302);
  assert.match(String(r2.headers.location), /ticket=ST-/);
  return c.go('GET', String(r2.headers.location));
}

test('CAS：登录页含 loginForm/lt/execution；缺 sl 返回 500；错密文案与锁定', async () => {
  const c = new Client(sim.baseUrl);
  const page = await c.raw('GET', LOGIN);
  assert.equal(page.status, 200);
  assert.match(page.text, /id="loginForm"/); assert.match(page.text, /name="execution" value="e1s1"/);
  const l = lt(page.text);
  const noSl = await c.raw('POST', LOGIN, form({ rsa: strEnc('simstuSim-Passw0rd!' + l, '1', '2', '3'), ul: 6, pl: 13, lt: l, execution: 'e1s1', _eventId: 'submit' }));
  assert.equal(noSl.status, 500);
  const c2 = new Client(sim.baseUrl);
  for (let i = 0; i < 5; i++) { const r = await passwordStep(c2, 'simnofa', 'wrong-' + i); assert.match(r.text, /用户名或密码错误/); assert.doesNotMatch(r.text, /二次认证/); }
  const locked = await passwordStep(c2, 'simnofa', 'NoFactor#2026');
  assert.match(locked.text, /登录失败次数过多/);
  sim.state.fails.clear();
});

test('CAS：无二次认证账号直接签发 ST，iedu 换票建会话；票据只能用一次', async () => {
  const c = new Client(sim.baseUrl);
  const r = await passwordStep(c, 'simnofa', 'NoFactor#2026');
  assert.equal(r.status, 302);
  const loc = String(r.headers.location);
  assert.ok(loc.startsWith(SVC + '?ticket=ST-'));
  const landed = await c.go('GET', loc);
  assert.equal(new URL(landed.url).hostname, 'iedu.jlu.edu.cn');
  assert.ok(c.cookie('iedu.jlu.edu.cn', 'MOD_AUTH_CAS'));
  const replay = await new Client(sim.baseUrl).raw('GET', loc);
  assert.match(String(replay.headers.location), /cas\.jlu\.edu\.cn\/tpass\/login/);
});

test('CAS 二次认证：recheckcode 各结果、错微信码文案、成功后 TGC 单点登录', async () => {
  const c = new Client(sim.baseUrl);
  const none = await c.raw('GET', 'https://cas.jlu.edu.cn/tpass/recheckcode?code=1234&t=1');
  assert.ok(none.setCookies.some(s => s.includes('get_session_error')));
  const r = await passwordStep(c);
  assert.match(r.text, /name="WxCode"/); assert.doesNotMatch(r.text, /密码错误|密码有误|loginForm/);
  await c.raw('GET', 'https://cas.jlu.edu.cn/tpass/code?1');
  const bad = await c.raw('GET', 'https://cas.jlu.edu.cn/tpass/recheckcode?code=0000x&t=1');
  assert.ok(bad.setCookies.some(s => s.includes('img_code_error')));
  const img = await c.raw('GET', 'https://cas.jlu.edu.cn/tpass/code?2');
  assert.equal(img.headers['content-type'], 'image/jpeg'); assert.equal(img.body[0], 0xff); assert.equal(img.body[1], 0xd8);
  const code = captchaLabel(c);
  const ok = await c.raw('GET', `https://cas.jlu.edu.cn/tpass/recheckcode?code=${code}&t=2`);
  assert.ok(ok.setCookies.some(s => s.includes('=success')));
  const again = await c.raw('GET', `https://cas.jlu.edu.cn/tpass/recheckcode?code=${code}&t=3`);
  assert.ok(again.setCookies.some(s => s.includes('get_times_more')));
  const wrong = await c.raw('POST', LOGIN, form({ rsa: '', ul: '', pl: '', sl: '', lt: lt(r.text), execution: 'e1s2', _eventId: 'submit', code, WxCode: '000000', not_exit_number: '', service_id: '' }));
  assert.match(wrong.text, /验证码错误/); assert.match(wrong.text, /二次认证/);
  const good = await c.raw('POST', LOGIN, form({ rsa: '', ul: '', pl: '', sl: '', lt: lt(wrong.text), execution: 'e1s2', _eventId: 'submit', code, WxCode: sim.wechatCode('simstu')!, not_exit_number: '', service_id: '' }));
  assert.equal(good.status, 302);
  // TGC：再访问别的 service 直接签票
  const sso = await c.raw('GET', 'https://cas.jlu.edu.cn/tpass/login?service=' + encodeURIComponent('https://vpn.jlu.edu.cn/login?cas_login=true'));
  assert.equal(sso.status, 302); assert.match(String(sso.headers.location), /^https:\/\/vpn\.jlu\.edu\.cn\/login\?cas_login=true&ticket=ST-/);
});

test('EMAP：未进入应用 403；进入后 datas.<key>.rows；* 与 %2A 两种路径都可用；分页', async () => {
  const c = new Client(sim.baseUrl);
  await fullLogin(c);
  const post = (p: string, f: Record<string, string | number> = {}) => c.raw('POST', 'https://iedu.jlu.edu.cn' + p, form(f), { 'x-requested-with': 'XMLHttpRequest' });
  assert.equal((await post('/jwapp/sys/cjcx/modules/cjcx/xscjcx.do')).status, 403);
  await c.go('GET', 'https://iedu.jlu.edu.cn/jwapp/sys/cjcx/*default/index.do');
  assert.ok(c.cookie('iedu.jlu.edu.cn', '_WEU'));
  const g = JSON.parse((await post('/jwapp/sys/cjcx/modules/cjcx/xscjcx.do', { pageSize: 1000, pageNumber: 1 })).text);
  assert.equal(g.datas.xscjcx.rows.length, 80);
  const p2 = JSON.parse((await post('/jwapp/sys/cjcx/modules/cjcx/xscjcx.do', { pageSize: 30, pageNumber: 3 })).text);
  assert.equal(p2.datas.xscjcx.rows.length, 20); assert.equal(p2.datas.xscjcx.totalSize, 80);
  for (const p of ['/jwapp/sys/cjcx/modules*cjcx/rxylgpacx/rxylgpacxcx.do', '/jwapp/sys/cjcx/modules%2Acjcx/rxylgpacx/rxylgpacxcx.do']) {
    const j = JSON.parse((await post(p, { pageSize: 10, pageNumber: 1 })).text);
    assert.equal(j.datas.rxylgpacxcx.rows[0].ZGCJGPA, '3.482');
  }
  await c.go('GET', 'https://iedu.jlu.edu.cn/jwapp/sys/wdkb/*default/index.do');
  const kb = JSON.parse((await post('/jwapp/sys/wdkb/modules/xskcb/cxxszhxqkb.do', { XNXQDM: '2026-2027-1' })).text);
  assert.equal(new Set(kb.datas.cxxszhxqkb.rows.map((r: { KCM: string }) => r.KCM)).size, 25);
  await c.go('GET', 'https://iedu.jlu.edu.cn/jwapp/sys/kxjas/*default/index.do');
  const rooms = JSON.parse((await post('/jwapp/sys/kxjas/modules/kxjscx/cxkxjs.do', { XXXQDM: '02', KXRQ: '2026-12-08', KSJC: 3, JSJC: 4, pageSize: 200, pageNumber: 1 })).text);
  assert.ok(rooms.datas.cxkxjs.totalSize > 50 && rooms.datas.cxkxjs.totalSize < 2000);
  assert.ok(rooms.datas.cxkxjs.rows.every((r: { XXXQDM: string; KXJC: string }) => r.XXXQDM === '02' && r.KXJC === '3-4'));
});

test('会话过期：/__sim/expire 后教务请求跳 CAS 登录页（TGC 也失效）', async () => {
  const c = new Client(sim.baseUrl);
  await fullLogin(c);
  await fetch(sim.baseUrl + '/__sim/expire?site=all', { method: 'POST' });
  const r = await c.go('GET', 'https://iedu.jlu.edu.cn/jwapp/sys/wdkb/*default/index.do');
  assert.equal(new URL(r.url).hostname, 'cas.jlu.edu.cn'); assert.match(r.text, /loginForm/);
});

test('WebVPN：CAS 登录建会话，前缀 URL 代理到 iedu，后端 cookie 不下发，Location 改写为 vpn 形式', async () => {
  const c = new Client(sim.baseUrl);
  const portal = await fullLogin(c, 'https://vpn.jlu.edu.cn/login?cas_login=true');
  assert.equal(new URL(portal.url).hostname, 'vpn.jlu.edu.cn'); assert.match(portal.text, /WebVPN 门户/);
  const app = vpnUrl('https://iedu.jlu.edu.cn/jwapp/sys/wdkb/*default/index.do');
  const first = await c.raw('GET', app);
  assert.equal(first.status, 302); assert.match(String(first.headers.location), /^https:\/\/cas\.jlu\.edu\.cn\//);   // CAS 不改写
  const back = await c.raw('GET', String(first.headers.location));
  const cb = String(back.headers.location);
  assert.match(cb, /^https:\/\/iedu\.jlu\.edu\.cn\/.*ticket=ST-/);
  const viaVpn = await c.raw('GET', vpnUrl(cb));
  assert.equal(viaVpn.status, 302); assert.ok(String(viaVpn.headers.location).startsWith('https://vpn.jlu.edu.cn/https/'));
  assert.ok(!viaVpn.setCookies.some(s => s.startsWith('MOD_AUTH_CAS')), '后端 cookie 不应下发给客户端');
  const page = await c.go('GET', String(viaVpn.headers.location));
  assert.equal(page.status, 200); assert.match(page.text, /<main id="wdkb">/);
  const noVpn = await new Client(sim.baseUrl).raw('GET', app);
  assert.equal(String(noVpn.headers.location), 'https://vpn.jlu.edu.cn/login');
});

test('OA：列表分页/置顶、searchId 搜索、真实 fixture 详情、附件 res 解码下载', async () => {
  const c = new Client(sim.baseUrl);
  const l1 = await c.raw('GET', 'https://oa.jlu.edu.cn/defaultroot/PortalInformation!jldxList.action?channelId=179577&startPage=1');
  assert.equal((l1.text.match(/class="font14"/g) ?? []).length, 15);
  assert.match(l1.text, /\[置顶\]/); assert.match(l1.text, /共 14 页/);
  const s = await c.raw('GET', 'https://oa.jlu.edu.cn/defaultroot/PortalInformation!jldxList.action?searchId=' + encodeURIComponent('寒假'));
  assert.ok((s.text.match(/class="font14"/g) ?? []).length > 0);
  assert.ok([...s.text.matchAll(/class="font14"[^>]*>(?:<font[^>]*>[^<]*<\/font>)?([^<]*)</g)].every(m => m[1]!.includes('寒假')));
  const real = await c.raw('GET', 'https://oa.jlu.edu.cn/defaultroot/PortalInformation!getInformation.action?id=71736581&channelId=179577');
  assert.match(real.text, /2\+3/);
  const att = await c.raw('GET', 'https://oa.jlu.edu.cn/defaultroot/rd/download/attachdownload.jsp?res=' + encodeURIComponent(oaAttachRes('a.pdf', '附件1：测试.pdf', '1')));
  assert.equal(att.status, 200); assert.match(att.text, /^%PDF/);
});

test('学院官网与附属医院、GitHub Releases', async () => {
  const c = new Client(sim.baseUrl);
  const csw = await c.raw('GET', 'https://csw.jlu.edu.cn/index/xytz_.htm');
  assert.match(csw.text, /info\/1009\/8158\.htm/);
  const math = await c.raw('GET', 'https://math.jlu.edu.cn/' + 'xxgg.htm');
  assert.ok(math.status === 200 || math.status === 404);
  const rel = JSON.parse((await c.raw('GET', 'https://api.github.com/repos/sweetcornna/SuperJLU-atlas/releases/latest')).text);
  assert.equal(rel.tag_name, 'v2.0.0'); assert.match(rel.html_url, /SuperJLU-atlas\/releases\/tag\/v2\.0\.0/);
  const page = await c.raw('GET', 'https://github.com/Runa-Asahi/SuperJLU/releases/latest');
  assert.equal(page.status, 302);
});

test('注入：固定 RTT、错误率、限流；统计与 reset；未路由请求记录', async () => {
  const s2 = await createSim({ rttMs: 40, vpnRttMs: 90, httpsPort: null });
  try {
    const c = new Client(s2.baseUrl, { 'x-sim-session': 'bench-1' });
    let t = performance.now(); await c.raw('GET', 'https://cas.jlu.edu.cn/tpass/login'); const casMs = performance.now() - t;
    t = performance.now(); await c.raw('GET', 'https://vpn.jlu.edu.cn/'); const vpnMs = performance.now() - t;
    assert.ok(casMs >= 39 && casMs < 200, 'cas ' + casMs); assert.ok(vpnMs >= 89 && vpnMs < 300, 'vpn ' + vpnMs);
    await c.raw('GET', 'https://iedu.jlu.edu.cn/no/such/path');
    const st = await (await fetch(s2.baseUrl + '/__sim/stats')).json() as { requests: number; byClient: Record<string, { requests: number }>; unrouted: unknown[] };
    assert.equal(st.requests, 3); assert.equal(st.byClient['bench-1']!.requests, 3);
    await fetch(s2.baseUrl + '/__sim/config', { method: 'POST', body: JSON.stringify({ rttMs: 0, vpnRttMs: 0, errorRate: 1 }) });
    assert.equal((await c.raw('GET', 'https://cas.jlu.edu.cn/tpass/login')).status, 502);
    await fetch(s2.baseUrl + '/__sim/config', { method: 'POST', body: JSON.stringify({ errorRate: 0, rateLimit: { windowMs: 60000, max: 2 } }) });
    const codes = []; for (let i = 0; i < 4; i++) codes.push((await c.raw('GET', 'https://oa.jlu.edu.cn/defaultroot/')).status);
    assert.deepEqual(codes, [200, 200, 429, 429]);
    await fetch(s2.baseUrl + '/__sim/reset', { method: 'POST' });
    const st2 = await (await fetch(s2.baseUrl + '/__sim/stats')).json() as { requests: number };
    assert.equal(st2.requests, 0);
  } finally { await s2.close(); }
  const s3 = await createSim({ rttMs: 0, httpsPort: null });
  try {
    await new Client(s3.baseUrl).raw('GET', 'https://iedu.jlu.edu.cn/xx');
    assert.equal(s3.stats.unrouted.length, 0, '未登录先跳 CAS，不算未路由');
  } finally { await s3.close(); }
});
