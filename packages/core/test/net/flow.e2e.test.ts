import assert from 'node:assert/strict';
import test from 'node:test';
import { createNetwork } from '../../src/net/index.ts';
import { ParseError, SessionExpiredError } from '../../src/internal.ts';
import { createFixtureServer } from './flow-fixtures.ts';

const root = 'https://iedu.jlu.edu.cn/';
const modulePath = 'modules/fixture/read.do';

test('debug simulator login with 2FA, persistence, concurrent expiry and manual re-login', async () => {
  const fake = createFixtureServer();
  const steps: string[] = [];
  const options = { simulatorBase: 'http://127.0.0.1:7080/sim', onStep: (_, step) => steps.push(step.step) };
  let net = createNetwork(fake.host, fake.persist, options);
  await net.restore();
  assert.equal(fake.requests.length, 0);
  fake.acceptedPassword = 'good😀𠮷';
  assert.deepEqual(await net.auth.start(' student@mail.jlu.edu.cn ', fake.acceptedPassword, true), { step: 'need-second-factor' });
  const send = net.auth.sendCode();
  assert.equal(net.auth.sendCode(), send);
  assert.deepEqual(await send, { step: 'code-sent' });
  assert.equal(fake.captchaFetches, 2);
  assert.equal(fake.sends, 2);
  assert.deepEqual(await net.auth.verify('111111'), { step: 'code-sent', error: '微信验证码不正确或已过期' });
  assert.deepEqual(await net.auth.verify('123456'), { step: 'success', username: 'student' });
  assert.equal(net.client.stats().requests, fake.requests.length);
  assert.equal(net.client.stats().totalMs, fake.requests.length * 0.5);
  assert.equal(net.session().jwxt, 'ok');
  assert.deepEqual(steps.slice(-3), ['code-sent', 'verifying', 'success']);
  assert.ok(fake.requests.every(req => new URL(req.url).host === '127.0.0.1:7080'));

  net = createNetwork(fake.host, fake.persist, options);
  await net.restore();
  assert.deepEqual(net.savedAccounts(), ['student']);
  assert.equal(net.username(), 'student');
  assert.equal(await net.keepalive(), 'ok');
  assert.equal((await net.client.emap('wdkb', modulePath)).code, '0');

  fake.invalidateJwxt();
  const firstExchange = fake.exchanges;
  const results = await Promise.all([net.client.request('GET', root), net.client.request('GET', root),
    net.client.emap('wdkb', modulePath)]);
  assert.equal(results[0].status, 200);
  assert.equal(results[2].code, '0');
  assert.equal(fake.exchanges - firstExchange, 1);

  fake.invalidateJwxt();
  fake.allowCas = false;
  await assert.rejects(net.client.request('GET', root), SessionExpiredError);
  assert.equal(net.session().jwxt, 'expired');
  assert.deepEqual(await net.auth.start('student', '', true), { step: 'need-second-factor' });
  assert.deepEqual(await net.auth.sendCode(), { step: 'code-sent' });
  fake.otpSubmissions = 0;
  assert.deepEqual(await net.auth.verify('123456'), { step: 'success', username: 'student' });
  assert.equal(await net.auth.check(), 'ok');
  await net.auth.logout({ forgetPassword: true });
  assert.equal(net.session().jwxt, 'none');
  const afterLogout = fake.storage.get('session');
  assert.deepEqual(afterLogout, { version: 3, owner: null, route: 'direct', remembered: null });
  const restarted = createNetwork(fake.host, fake.persist, options);
  await restarted.restore();
  assert.equal(restarted.username(), undefined);
  assert.deepEqual(restarted.savedAccounts(), []);
});

test('core-B25 resumes a read-only academic POST after CAS renewal and re-entry', async () => {
  const fake = createFixtureServer();
  fake.requireSecondFactor = false;
  fake.expiredJwxtAsHtml = true;
  const net = createNetwork(fake.host, fake.persist);
  assert.equal((await net.auth.start('student', 'good', false)).step, 'success');
  assert.equal((await net.client.emap('xywccx', modulePath)).code, '0');
  fake.invalidateJwxt();
  assert.equal((await net.client.emap('xywccx', modulePath)).code, '0');
  assert.equal(fake.exchanges, 1);

  fake.invalidateJwxt();
  const before = fake.requests.length;
  await assert.rejects(net.client.emap('xywccx', 'modules/xywccx/bysc.do'), ParseError);
  assert.equal(fake.requests.length - before, 0);
  assert.equal(fake.exchanges, 1);
});

test('R2-2：旧会话仅复用标明同一账号的 CAS 记录', async () => {
  const fake = createFixtureServer();
  fake.storage.set('session', {
    username: 'student',
    cookies: [{ name: 'JSESSIONID', value: 'edu-0', domain: 'iedu.jlu.edu.cn', path: '/', secure: true }],
  });
  fake.storage.set('session-cas', {
    username: 'student',
    cookies: [{ name: 'CASTGC', value: 'login', domain: 'cas.jlu.edu.cn', path: '/tpass', secure: true }],
  });
  const net = createNetwork(fake.host, fake.persist);
  await net.restore();
  assert.equal(net.username(), 'student');
  assert.equal(fake.requests.length, 0);
  assert.equal(await net.keepalive(), 'ok');
  fake.invalidateJwxt();
  assert.equal((await net.client.request('GET', root)).status, 200);
  assert.equal(fake.exchanges, 1);
  assert.equal(fake.storage.get('session').version, 3);
});

test('REV1-6 EMAP re-enters only when the _WEU cookie changes', async () => {
  const fake = createFixtureServer();
  fake.requireSecondFactor = false;
  const original = fake.host.http.request;
  let posts = 0;
  fake.host.http.request = async req => {
    const reply = await original(req);
    if (req.url.endsWith('/sample.do')) {
      reply.headers.push(['set-cookie', ++posts === 2 ? '_WEU=other; Path=/; Secure' : 'route=r' + posts + '; Path=/']);
    }
    return reply;
  };
  const net = createNetwork(fake.host, fake.persist);
  assert.equal((await net.auth.start('student', 'good', false)).step, 'success');
  fake.requests.length = 0;
  for (let n = 0; n < 3; n++) await net.client.emap('wdkb', 'modules/sample.do');
  assert.deepEqual(fake.requests.map(req => req.method), ['GET', 'POST', 'POST', 'GET', 'POST']);
});

test('REV1-8 CAS throttling and school error pages leave a healthy session eligible for renewal', async () => {
  const fake = createFixtureServer();
  fake.requireSecondFactor = false;
  const original = fake.host.http.request;
  let fault: { status: number; body: string } | undefined;
  fake.host.http.request = async req => {
    if (fault && req.url.startsWith('https://cas.jlu.edu.cn/tpass/login')) {
      return { ...fault, url: req.url, headers: [], body: Buffer.from(fault.body).toString('base64') };
    }
    return original(req);
  };
  const net = createNetwork(fake.host, fake.persist);
  assert.equal((await net.auth.start('student', 'good', false)).step, 'success');
  fake.invalidateJwxt();
  const request = () => net.client.request('GET', 'https://iedu.jlu.edu.cn/');
  fault = { status: 429, body: '' };
  await assert.rejects(request(), { kind: 'http', status: 429 });
  assert.equal(net.session().jwxt, 'ok');
  fault = { status: 200, body: '<div id=errorMsg>认证中心异常，请稍后再试</div>' };
  await assert.rejects(request(), /认证中心异常/);
  assert.equal(net.session().jwxt, 'ok');
  fault = { status: 200, body: '认证中心异常，请稍后再试' };
  await assert.rejects(request(), { kind: 'http', status: 200 });
  assert.equal(net.session().jwxt, 'ok');
  fault = undefined;
  assert.equal((await request()).status, 200);
  assert.equal(fake.exchanges, 1);
});

test('core-B8：含 WxCode 表单片段的教务 JSON 完整返回且会话仍有效', async () => {
  const fake = createFixtureServer();
  fake.requireSecondFactor = false;
  const request = fake.host.http.request;
  const expected = { code: '0', datas: { data: { rows: [{ message: '业务反馈 <form id="loginForm"><input name="WxCode"> 二次认证' }] } } };
  fake.host.http.request = async req => req.url.endsWith('/fixture/read.do')
    ? { status: 200, headers: [['content-type', 'application/json']], url: req.url,
      body: Buffer.from(JSON.stringify(expected)).toString('base64') }
    : request(req);
  const net = createNetwork(fake.host, fake.persist);
  assert.equal((await net.auth.start('student', 'good', false)).step, 'success');
  assert.deepEqual(await net.client.emap('wdkb', modulePath), expected);
  assert.equal(net.session().jwxt, 'ok');
});

test('core-B15：直连与 WebVPN 的首次 CAS 请求携带完整 service', async () => {
  for (const [kind, service] of [['auth', 'https://iedu.jlu.edu.cn/'],
    ['vpn', 'https://vpn.jlu.edu.cn/login?cas_login=true']] as const) {
    const fake = createFixtureServer();
    const net = createNetwork(fake.host, fake.persist);
    assert.equal((await net[kind].start('student', 'good', false)).step, 'need-second-factor');
    assert.equal(new URL(fake.requests[0]!.url).searchParams.get('service'), service);
  }
});
