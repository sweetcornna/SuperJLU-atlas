import assert from 'node:assert/strict';
import test from 'node:test';
import { createNetwork } from '../../src/net/index.ts';
import { openVpn } from '../../src/vpn/session.ts';
import { NetworkError } from '../../src/internal.ts';
import { CookieJar, Transport } from '../../src/net/index.ts';
import { VPN_SERVICE } from '../../src/vpn/route.ts';
import { createFixtureServer } from '../net/flow-fixtures.ts';

test('core-B10 validates the VPN portal before switching and keeps CAS out of VPN storage', async () => {
  const fake = createFixtureServer();
  const net = createNetwork(fake.host, fake.persist);
  assert.equal((await net.vpn.start('student', 'good', false)).step, 'need-second-factor');
  assert.equal(net.client.route, 'direct');
  assert.equal(new URL(fake.requests[0].url).searchParams.get('service'), VPN_SERVICE);
  assert.equal((await net.vpn.sendCode()).step, 'code-sent');
  assert.deepEqual(await net.vpn.verify('123456'), { step: 'success', username: 'student' });
  assert.equal(net.client.route, 'webvpn');
  assert.ok(fake.confirmedVpn);
  assert.ok(fake.storage.get('session').vpn.cookies.every(cookie => cookie.domain === 'vpn.jlu.edu.cn'));
  assert.ok(fake.storage.get('session').cas.cookies.some(cookie => cookie.name === 'CASTGC'));
  assert.equal((await net.client.emap('wdkb', 'modules/fixture/read.do')).code, '0');
  const restored = createNetwork(fake.host, fake.persist);
  await restored.restore();
  assert.equal(restored.client.route, 'webvpn');
  assert.equal((await restored.client.emap('wdkb', 'modules/fixture/read.do')).code, '0');
  await restored.setRoute('direct');
  assert.equal(restored.client.route, 'direct');
});

test('an accepted OTP can continue via VPN after a failed direct ticket callback', async () => {
  const fake = createFixtureServer();
  fake.failTicketCallback = true;
  const net = createNetwork(fake.host, fake.persist);
  assert.equal((await net.auth.start('student', 'good', false)).step, 'need-second-factor');
  assert.equal((await net.auth.sendCode()).step, 'code-sent');
  const result = await net.auth.verify('123456');
  assert.equal(result.error?.code, 'need-vpn');
  assert.match(result.error.message, /无需重发验证码/);
  assert.equal(net.client.route, 'direct');
  await net.connectVpn();
  assert.equal(net.client.route, 'webvpn');
  assert.equal(fake.otpSubmissions, 1);
  assert.equal(fake.sends, 2);
});


test('core-B23：WebVPN 门户 HTTP 503 保留状态码并报告服务端故障', async () => {
  const fake = createFixtureServer();
  const request = fake.host.http.request;
  fake.host.http.request = async req => new URL(req.url).hostname === 'vpn.jlu.edu.cn'
    ? { status: 503, body: '', headers: [], url: req.url }
    : request(req);
  const net = createNetwork(fake.host, fake.persist);
  fake.requireSecondFactor = false;
  assert.equal((await net.auth.start('student', 'good', false)).step, 'success');
  const jar = new CookieJar();
  jar.import(fake.storage.get('session').cas);
  await assert.rejects(openVpn(new Transport(fake.host), jar), (error: unknown) =>
    error instanceof NetworkError && error.status === 503 && /HTTP 503/.test(error.message));
});
