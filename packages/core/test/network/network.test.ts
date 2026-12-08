import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import type { Route } from '../../src/internal.ts';
import { createNetworkModule } from '../../src/network/index.ts';
import { decodeBase64, encodeBase64 } from '../../src/network/public-http.ts';
import { fakeHost, now } from './fake.ts';

const fc = createRequire(import.meta.url)('fast-check') as typeof import('fast-check');
test('Base64 与 Node 字节编解码一致', () => {
  fc.assert(fc.property(fc.uint8Array({ maxLength: 10_000 }), bytes => {
    const encoded = Buffer.from(bytes).toString('base64');
    assert.equal(encodeBase64(bytes), encoded);
    assert.deepEqual(decodeBase64(encoded), bytes);
  }), { numRuns: 400 });
});

test('连接检测直连、匿名且只读，CAS 跳转不携带 Cookie', async () => {
  const requests: string[] = [];
  let route: Route = 'direct';
  const host = fakeHost(async r => {
    assert.equal(r.method, 'GET');
    assert.equal(r.body, undefined);
    assert.deepEqual(r.headers, []);
    requests.push(r.url);
    const name = new URL(r.url).hostname;
    if (name === 'oa.jlu.edu.cn') throw { code: 'timeout', message: 'mock' };
    return { status: name === 'iedu.jlu.edu.cn' ? 302 : 200, url: r.url, body: '',
      headers: name === 'iedu.jlu.edu.cn' ? [['location', 'https://cas.jlu.edu.cn/tpass/login'], ['set-cookie', 'A=mock']] : [] };
  });
  const net = createNetworkModule({ host, clock: { now }, async setRoute(value) { route = value; } });
  await net.setRoute('webvpn');
  const { items } = await net.check();
  assert.equal(route, 'webvpn');
  assert.equal(requests.filter(u => u.includes('cas.jlu.edu.cn')).length, 2);
  assert.deepEqual(items.map(i => i.ok), [true, true, false, true]);
});

test('REV2-16 wall clock rollback does not affect elapsed time or redirect budget', async t => {
  let wall = Date.UTC(2026, 10, 1);
  let monotonic = 0;
  t.mock.method(Date, 'now', () => wall);
  t.mock.method(performance, 'now', () => monotonic);
  const budgets: number[] = [];
  let first = true;
  const host = fakeHost(async req => {
    budgets.push(req.timeoutMs);
    wall -= 3000;
    monotonic += 3;
    if (first) {
      first = false;
      return { status: 302, headers: [['location', '/tpass/destination']], body: '', url: req.url };
    }
    return { status: 200, headers: [], body: '', url: req.url };
  });
  const mod = createNetworkModule({ host, clock: { now: () => new Date(wall) }, async setRoute() {} });
  const { items } = await mod.check();
  assert.ok(items.every(item => Number(item.ms) >= 0 && item.ok));
  assert.ok(budgets.at(-1)! < budgets[0]!);
});

test('R3-26：只有统一认证和 VPN 可达时，校园网直连状态为否', async () => {
  const { createSuperJLU } = await import('../../src/index.ts');
  const { makeHost } = await import('../app/fake.ts');
  const { host } = makeHost();
  host.http.request = async req => ({ status: /cas\.jlu|vpn\.jlu/.test(req.url) ? 200 : 503, url: req.url, headers: [], body: '' });
  const app = createSuperJLU(host);
  await app.network.check();
  assert.equal(app.state.get().network.campus, false);
});
