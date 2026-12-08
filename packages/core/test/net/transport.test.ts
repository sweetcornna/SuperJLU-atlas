import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { isAllowed } from '../../src/allowlist.ts';
import type { HostBridge, HttpRequest } from '../../src/host.ts';
import { NetworkError, SessionExpiredError } from '../../src/internal.ts';
import { CookieJar } from '../../src/net/cookies.ts';
import { Transport } from '../../src/net/transport.ts';
import { encodeVpnUrl } from '../../src/vpn/route.ts';

const iedu = 'https://iedu.jlu.edu.cn';
const cas = 'https://cas.jlu.edu.cn/tpass/login';
const vpn = 'https://vpn.jlu.edu.cn';

function stub(respond: (req: HttpRequest) => { status: number; headers?: [string, string][]; body?: string }, debug = true, base?: string) {
  const calls: HttpRequest[] = [];
  const transport = new Transport({
    info: async () => ({ debug }) as Awaited<ReturnType<HostBridge['info']>>,
    http: { request: async req => {
      calls.push(req);
      const reply = respond(req);
      return { status: reply.status, headers: reply.headers ?? [], body: Buffer.from(reply.body ?? '').toString('base64'), url: req.url };
    } },
  }, { simulatorBase: base });
  return { transport, jar: new CookieJar(), calls };
}

test('allowlist covers all catalog hosts and rejects lookalike, credentialed, and non-network URLs', () => {
  const catalog = JSON.parse(readFileSync(new URL('../../../../jlu_toolkit/data/college_catalog.json', import.meta.url), 'utf8'));
  for (const category of catalog.categories) for (const college of category.colleges) {
    assert.ok(isAllowed(college.home), college.home);
    assert.ok(isAllowed('https://' + college.host));
  }
  for (const url of ['https://api.github.com/', 'https://objects.githubusercontent.com/', 'https://xsxk.jlu.edu.cn/']) assert.ok(isAllowed(url));
  for (const url of ['http://127.0.0.1/', 'https://jlu.edu.cn.example/', 'https://notjlu.edu.cn/', 'https://x@cas.jlu.edu.cn/', 'ftp://cas.jlu.edu.cn/', '/invalid']) {
    assert.ok(!isAllowed(url), url);
  }
});

test('eight redirect hops, duplicate Set-Cookie, relative and routed CAS redirects', async () => {
  const hops = stub(req => {
    const hop = Number(new URL(req.url).searchParams.get('hop'));
    return hop < 9 ? { status: 302, headers: [['location', '?hop=' + (hop + 1)]] } : { status: 200 };
  });
  assert.equal((await hops.transport.request(hops.jar, 'direct', 'GET', iedu + '/?hop=1')).status, 200);
  assert.equal(hops.calls.length, 9);
  await assert.rejects(hops.transport.request(hops.jar, 'direct', 'GET', iedu + '/?hop=0'),
    (error: NetworkError) => error.kind === 'http' && error.message.includes('8'));
  assert.equal(hops.calls.length, 18);

  const scripted = [
    { status: 302, headers: [['location', encodeVpnUrl(cas)], ['set-cookie', 'VPN=v; Secure; Path=/']] },
    { status: 302, headers: [['location', iedu + '/jwapp?a=1'], ['set-cookie', 'CAS=2; Path=/'], ['set-cookie', 'CASB=3; Path=/']] },
    { status: 302, headers: [['location', '/jwapp/next']] },
    { status: 200 },
  ];
  const proxied = stub(() => scripted.shift()!);
  const result = await proxied.transport.request(proxied.jar, 'webvpn', 'GET', iedu + '/start', {
    headers: { Origin: iedu, Referer: iedu + '/ref', Authorization: 'temporary' },
  });
  assert.equal(result.url, iedu + '/jwapp/next');
  assert.deepEqual(proxied.calls.map(req => req.url), [encodeVpnUrl(iedu + '/start'), cas, encodeVpnUrl(iedu + '/jwapp?a=1'), encodeVpnUrl(iedu + '/jwapp/next')]);
  const headers = (req: HttpRequest) => Object.fromEntries(req.headers);
  assert.equal(headers(proxied.calls[0]).Origin, vpn);
  assert.equal(headers(proxied.calls[0]).Referer, encodeVpnUrl(iedu + '/ref'));
  assert.equal(headers(proxied.calls[1]).Authorization, undefined);
  assert.equal(headers(proxied.calls[1]).Cookie, undefined);
  assert.equal(headers(proxied.calls[2]).Cookie, 'VPN=v');
  assert.equal(proxied.jar.header(cas), 'CAS=2; CASB=3');
});

test('expired sessions, raw and no-follow requests, and debug simulator isolation', async () => {
  const clean = stub(() => ({ status: 200, body: '<form id="loginForm">' }));
  await assert.rejects(clean.transport.request(clean.jar, 'direct', 'GET', iedu + '/'), SessionExpiredError);
  assert.equal((await clean.transport.request(clean.jar, 'direct', 'GET', iedu + '/', { raw: true })).status, 200);
  const dto = stub(() => ({ status: 200, body: '{"msg":"二次认证"}' }));
  assert.equal((await dto.transport.request(dto.jar, 'direct', 'GET', iedu + '/')).json().msg, '二次认证');

  const login = stub(() => ({ status: 302, headers: [['location', '/login']] }));
  await assert.rejects(login.transport.request(login.jar, 'webvpn', 'GET', iedu + '/'),
    (error: NetworkError) => error.kind === 'need-vpn');
  assert.equal((await login.transport.request(login.jar, 'webvpn', 'GET', iedu + '/', { followRedirects: false })).status, 302);

  const real = stub(() => ({ status: 200 }), false, 'http://127.0.0.1:7080');
  await assert.rejects(real.transport.request(real.jar, 'direct', 'GET', iedu + '/'), NetworkError);
  assert.equal(real.calls.length, 0);
  const debug = stub(() => ({ status: 200 }), true, 'http://127.0.0.1:7080');
  await debug.transport.request(debug.jar, 'direct', 'GET', 'https://api.github.com/');
  await debug.transport.request(debug.jar, 'direct', 'GET', iedu + '/a?b=c');
  assert.deepEqual(debug.calls.map(req => req.url), ['https://api.github.com/', 'http://127.0.0.1:7080/iedu.jlu.edu.cn/a?b=c']);
});

test('only an eligible single HTTPS hop retries and credentials are never replayed', async () => {
  let failures = 1;
  const safe = stub(() => {
    if (failures-- > 0) throw { code: 'network', message: 'Connection reset' };
    return { status: 200 };
  });
  assert.equal((await safe.transport.request(safe.jar, 'direct', 'GET', iedu + '/')).status, 200);
  assert.equal(safe.transport.stats().requests, 2);
  assert.ok(safe.calls[1].timeoutMs < safe.calls[0].timeoutMs);
  for (const [method, url] of [
    ['POST', cas], ['GET', cas.replace('/login', '/recheckcode')], ['GET', cas.replace('/login', '/mobilecode')],
    ['GET', iedu + '/?TiCkEt=ST-opaque'], ['GET', cas.replace('/login', '/logout')],
    ['POST', iedu + '/jwapp/sys/xywccx/modules/xywccx/bysc.do'], ['GET', 'https://api.github.com/'],
  ] as const) {
    const failure = stub(() => { throw { code: 'network', message: 'Synthetic disconnection' }; });
    await assert.rejects(failure.transport.request(failure.jar, 'direct', method, url, { idempotent: true }), NetworkError);
    assert.equal(failure.calls.length, 1);
  }
  const tls = stub(() => { throw { code: 'tls', message: 'Certificate verification failed' }; });
  await assert.rejects(tls.transport.request(tls.jar, 'direct', 'GET', iedu + '/'), /证书/);
  assert.equal(tls.calls.length, 1);

  const replay = stub(() => ({ status: 307, headers: [['location', '/tpass/login?test=1']] }));
  await assert.rejects(replay.transport.request(replay.jar, 'direct', 'POST', cas, { form: { rsa: 'SYNTHETIC' }, idempotent: true }), NetworkError);
  assert.equal(replay.calls.length, 1);
  assert.equal(replay.calls[0].method, 'POST');
});

test('the request deadline includes a host call that does not settle', async () => {
  const transport = new Transport({
    info: async () => ({ debug: false }) as Awaited<ReturnType<HostBridge['info']>>,
    http: { request: () => new Promise(() => {}) },
  });
  await assert.rejects(transport.request(new CookieJar(), 'direct', 'GET', iedu + '/', { timeoutMs: 5 }),
    (error: NetworkError) => error.kind === 'timeout');
  assert.equal(transport.stats().requests, 1);
});
