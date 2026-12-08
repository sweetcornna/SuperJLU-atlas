// 假宿主自检：按 host.ts 约定，不跟随重定向、不存 Cookie、保留重复 Set-Cookie 与顺序、base64 往返、白名单外拒绝。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createSim } from '../../packages/sim/src/server.ts';
import { createFakeHost } from '../lib/fake-host.mjs';

test('fake host：raw HTTP 语义与 HostBridge 形状', async () => {
  const sim = await createSim({ rttMs: 0, vpnRttMs: 0, httpsPort: null });
  try {
    const host = createFakeHost({ simBase: sim.baseUrl });
    for (const k of ['info', 'http', 'store', 'prefs', 'image', 'open', 'file', 'clipboard', 'notify', 'widget', 'ui', 'on']) assert.ok(k in host, k);
    // 无会话访问教务 → 302 到 CAS，不跟随
    const r = await host.http.request({ method: 'GET', url: 'https://iedu.jlu.edu.cn/jwapp/sys/wdkb/*default/index.do', headers: [], timeoutMs: 5000 });
    assert.equal(r.status, 302);
    assert.match(r.headers.find(([k]) => k === 'location')[1], /^https:\/\/cas\.jlu\.edu\.cn\/tpass\/login\?service=/);
    // 无 Cookie 自动携带：同一请求两次都拿到新的 tpasssessionid
    const a = await host.http.request({ method: 'GET', url: 'https://cas.jlu.edu.cn/tpass/login', headers: [], timeoutMs: 5000 });
    const b = await host.http.request({ method: 'GET', url: 'https://cas.jlu.edu.cn/tpass/login', headers: [], timeoutMs: 5000 });
    const sid = x => x.headers.find(([k, v]) => k === 'set-cookie' && v.startsWith('tpasssessionid='))?.[1];
    assert.ok(sid(a) && sid(b) && sid(a) !== sid(b));
    // 重复 Set-Cookie：iedu 换票回调会同时下发 MOD_AUTH_CAS 与 JSESSIONID
    const t = sim.state;
    const st = 'ST-test-1';
    t.tickets.set(st, { service: 'https://iedu.jlu.edu.cn/', user: 'simstu', at: Date.now(), used: false });
    const cb = await host.http.request({ method: 'GET', url: 'https://iedu.jlu.edu.cn/?ticket=' + st, headers: [['Cookie', 'a=1']], timeoutMs: 5000 });
    assert.deepEqual(cb.headers.filter(([k]) => k === 'set-cookie').map(([, v]) => v.split('=')[0]), ['MOD_AUTH_CAS', 'JSESSIONID']);
    // POST body base64
    const body = Buffer.from('rsa=&WxCode=1').toString('base64');
    const p = await host.http.request({ method: 'POST', url: 'https://cas.jlu.edu.cn/tpass/login', headers: [['Content-Type', 'application/x-www-form-urlencoded']], body, timeoutMs: 5000 });
    assert.equal(p.status, 200);
    assert.match(Buffer.from(p.body, 'base64').toString('utf8'), /loginForm/);
    await assert.rejects(host.http.request({ method: 'GET', url: 'https://example.com/', headers: [], timeoutMs: 1000 }), e => e.code === 'denied');
    await host.store.set('session', { a: 1 }); assert.deepEqual(await host.store.get('session'), { a: 1 });
    await assert.rejects(host.store.set('Bad Name', 1));
  } finally { await sim.close(); }
});

test('fake host：decodeGray 用 Pillow 预解码的 fixture 灰度表（无 uv 时跳过）', { skip: spawnSync('uv', ['--version']).status === 0 ? false : '未安装 uv' }, async () => {
  const root = new URL('../../', import.meta.url).pathname;
  const out = spawnSync('uv', ['run', '--frozen', '--extra', 'captcha', '--project', root, 'python', root + 'bench/v1/gray.py', root], { cwd: root, maxBuffer: 1 << 26 });
  assert.equal(out.status, 0, String(out.stderr));
  const gray = JSON.parse(String(out.stdout));
  const host = createFakeHost({ simBase: 'http://127.0.0.1:9', gray });
  const jpg = readFileSync(root + 'tests/fixtures/sample_captcha.jpg');
  const g = await host.image.decodeGray(jpg.toString('base64'));
  assert.equal(Buffer.from(g.pixels, 'base64').length, g.width * g.height);
  assert.ok(g.width > 0 && g.height > 0);
  await assert.rejects(host.image.decodeGray(Buffer.from('nope').toString('base64')), e => e.code === 'unsupported');
});
