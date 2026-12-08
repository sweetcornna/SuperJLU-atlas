import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { HOST_ALLOWLIST, isAllowed, upgradeSchoolUrl } from '../../src/allowlist.ts';
import type { HostBridge, HttpRequest } from '../../src/host.ts';
import { NetworkError, SessionExpiredError } from '../../src/internal.ts';
import { CookieJar, parseSetCookie } from '../../src/net/cookies.ts';
import { Transport } from '../../src/net/transport.ts';
import { encodeVpnUrl } from '../../src/vpn/route.ts';
import { anonymousGet } from '../../src/network/public-http.ts';
import { makeHost } from '../app/fake.ts';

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

test('R5A 范围外 #1：学校与更新端点拒绝明文首请求和明文 WebVPN 内层地址', async () => {
  const { transport, jar, calls } = stub(() => ({ status: 204 }));
  const denied = { kind: 'http', message: /明文 HTTP/ };
  for (const url of ['HTTP://iedu.jlu.edu.cn/', 'http://api.github.com/', encodeVpnUrl('http://oa.jlu.edu.cn/defaultroot/')]) {
    await assert.rejects(transport.request(jar, 'webvpn', 'GET', url), denied);
  }
  assert.deepEqual(calls, []);
});

test('R5A 范围外 #1：匿名请求拒绝明文首请求及非学校明文跳转', async () => {
  const { host } = makeHost();
  const calls: string[] = [];
  host.http.request = async req => {
    calls.push(req.url);
    return { url: req.url, status: 302, headers: [['location', 'http://api.github.com/next']], body: '' };
  };
  const denied = { kind: 'http', message: /明文 HTTP/ };
  await assert.rejects(anonymousGet(host, 'http://oa.jlu.edu.cn/defaultroot/', [], 1000), denied);
  assert.deepEqual(calls, []);
  await assert.rejects(anonymousGet(host, 'https://api.github.com/', [], 1000, isAllowed), denied);
  assert.deepEqual(calls, ['https://api.github.com/']);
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
  const clean = stub(() => ({ status: 200, body: '<form id="loginForm"><input type=password>' }));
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
  const remote = stub(() => ({ status: 200 }), true, 'http://simulator.invalid:7080');
  await assert.rejects(remote.transport.request(remote.jar, 'direct', 'GET', iedu + '/'), NetworkError);
  assert.deepEqual(remote.calls, []);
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
    ['POST', iedu + '/fixture/read.do'], ['GET', 'https://api.github.com/'],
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

test('REV1-2 only authentication forms or the CAS login URL expire the requesting site', async () => {
  const oa = 'https://oa.jlu.edu.cn/defaultroot/';
  for (const body of [
    '<a class="font14">关于二次认证的通知</a>',
    '<a href="/tpass/login">Change password</a>',
    '<form id="loginForm"></form><input type="password">',
    '<form id="loginForm"><input type=hidden name=code></form>',
    '<!-- <form id="loginForm"><input type="password"></form> -->',
  ]) {
    const fake = stub(() => ({ status: 200, body }));
    assert.equal((await fake.transport.request(fake.jar, 'direct', 'GET', oa)).status, 200, body);
  }
  for (const [url, body, site] of [
    [oa, '<form ID=loginForm><input NAME=WxCode></form>', 'oa'],
    [cas, '', 'cas'],
  ]) {
    const fake = stub(() => ({ status: 200, body }));
    await assert.rejects(fake.transport.request(fake.jar, 'direct', 'GET', url), { site });
  }
});

test('REV1-3 schools upgrade HTTP redirects before attaching the Cookie header', async () => {
  const fake = stub(req => req.url.endsWith('/start')
    ? { status: 302, headers: [['location', iedu.replace('https:', 'http:') + '/next']] }
    : { status: 200 });
  fake.jar.set('session=test; Path=/', iedu);
  await fake.transport.request(fake.jar, 'direct', 'GET', iedu + '/start');
  assert.equal(fake.calls[1].url, iedu + '/next');
  assert.equal(Object.fromEntries(fake.calls[1].headers).Cookie, 'session=test');
  // The headless Apple URL class exposes protocol as a read-only property.
  const readOnly = new URL('http://oa.jlu.edu.cn/defaultroot/');
  Object.defineProperty(readOnly, 'protocol', { get: () => 'http:' });
  assert.equal(upgradeSchoolUrl(readOnly).href, 'https://oa.jlu.edu.cn/defaultroot/');
});

test('REV1-5 skip binary login inspection and cap response bytes before parsing', async () => {
  const body = '<form id="loginForm"><input type=password></form>';
  const binary = stub(() => ({ status: 200, body, headers: [['content-type', 'application/pdf']] }));
  assert.equal((await binary.transport.request(binary.jar, 'direct', 'GET', iedu)).status, 200);
  const late = stub(() => ({ status: 200, body: '吉'.repeat(2800) + body }));
  assert.equal((await late.transport.request(late.jar, 'direct', 'GET', iedu)).status, 200);
  const small = stub(() => ({ status: 200, body: '你好!' }));
  const options = { raw: true, maxBytes: 7 };
  assert.equal((await small.transport.request(small.jar, 'direct', 'GET', iedu, options)).text(), '你好!');
  await assert.rejects(small.transport.request(small.jar, 'direct', 'GET', iedu, { ...options, maxBytes: 6 } as typeof options), /响应.*过大/);
  const huge = stub(() => ({ status: 200, body: 'x'.repeat(24 * 1024 * 1024 + 1) }));
  await assert.rejects(huge.transport.request(huge.jar, 'direct', 'GET', iedu, { raw: true }), /响应.*过大/);
});

test('REV1-9 WebVPN network errors identify the connected host', async () => {
  const fake = stub(() => { throw { code: 'network', message: 'DNS failure' }; });
  await assert.rejects(fake.transport.request(fake.jar, 'webvpn', 'GET', iedu), /vpn\.jlu\.edu\.cn:443/);
});

test('REV1-13 every allowed host rejects cookie domains above its registrable boundary', () => {
  const parents = new Set(['jlu.edu.cn', 'jdyy.cn', 'jdey.com.cn', 'zrlyyy.com', 'github.com', 'githubusercontent.com']);
  for (const rule of HOST_ALLOWLIST) {
    const url = new URL('https://' + rule.replace(/^\*/, 'test'));
    const labels = url.hostname.split('.');
    while (!parents.has(labels.join('.')) && labels.length) labels.shift();
    assert.ok(labels.length, rule);
    for (labels.shift(); labels.length; labels.shift()) {
      assert.equal(parseSetCookie('a=1; Domain=' + labels.join('.'), url), null, rule);
    }
  }
});

test('R3W-8：每一跳都把 maxBytes 交给宿主，并继续检查宿主返回的正文', async () => {
  const { calls, transport, jar } = stub(req => req.url.endsWith('/start')
    ? { status: 302, headers: [['location', '/end']] } : { status: 200, body: '123' });
  await transport.request(jar, 'direct', 'GET', iedu + '/start', { maxBytes: 3 });
  assert.deepEqual(calls.map(call => call.maxBytes), [3, 3]);
  await assert.rejects(transport.request(jar, 'direct', 'GET', iedu + '/end', { maxBytes: 2 }), NetworkError);
});

test('core-B21：退避期间独立任务先运行，随后才发出下一次 HTTP 请求', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const order: string[] = [];
  const { transport, jar } = stub(() => {
    order.push('HTTP');
    if (order.length === 1) throw { code: 'network' };
    return { status: 200 };
  });
  const response = transport.request(jar, 'direct', 'GET', iedu + '/');
  await new Promise<void>(resolve => setImmediate(() => { order.push('独立任务'); resolve(); }));
  assert.deepEqual(order, ['HTTP', '独立任务']);
  t.mock.timers.tick(150);
  assert.equal((await response).status, 200);
  assert.deepEqual(order, ['HTTP', '独立任务', 'HTTP']);
});
