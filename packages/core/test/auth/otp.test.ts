import assert from 'node:assert/strict';
import test from 'node:test';
import { createNetwork } from '../../src/net/index.ts';
import { createFixtureServer } from '../net/flow-fixtures.ts';

test('core-B16 protects verification after a rate-limited initial send', async () => {
  const fake = createFixtureServer();
  fake.sendResult = 'get_times_more';
  const net = createNetwork(fake.host, fake.persist);
  await net.restore();
  assert.equal((await net.auth.start('student', 'good', false)).step, 'need-second-factor');
  assert.equal((await net.auth.sendCode()).error?.code, 'rate-limited');
  assert.equal((await net.auth.verify('123456')).step, 'error');
  assert.equal(fake.otpSubmissions, 0);
});

test('only explicit image-code rejection fetches a new challenge and sends again', async () => {
  const fake = createFixtureServer();
  fake.rejectCaptcha = true;
  const net = createNetwork(fake.host, fake.persist);
  assert.equal((await net.auth.start('student', 'good', false)).step, 'need-second-factor');
  const step = await net.auth.sendCode();
  assert.equal(step.step, 'need-second-factor');
  assert.equal(step.retry, true);
  assert.equal(fake.captchaFetches, 6);
  assert.equal(fake.sends, 6);
  assert.ok(fake.requests.filter(req => req.url.includes('/tpass/code?')).every(req => req.timeoutMs <= 30_000));

  fake.rejectSends = true;
  assert.equal((await net.auth.sendCode()).error?.code, 'offline');
  assert.equal(fake.captchaFetches, 7);
  assert.equal(fake.sends, 7);
});

test('REV1-1 invalid login form and failed session storage both return a terminal error step', async () => {
  for (const mode of ['form', 'disk']) {
    const fake = createFixtureServer();
    fake.requireSecondFactor = false;
    const original = fake.host.http.request;
    if (mode === 'form') {
      fake.host.http.request = async req => req.method === 'GET' && req.url.includes('/tpass/login')
        ? { url: req.url, status: 200, headers: [], body: Buffer.from('<form id=loginForm action="https://example.org/"><input name=lt value=LT></form>').toString('base64') }
        : original(req);
    } else {
      fake.persist.set = async () => { throw { code: 'io', message: 'disk full' }; };
    }
    const steps: string[] = [];
    const net = createNetwork(fake.host, fake.persist, { onStep: (route, step) => {
      if (route === 'direct') steps.push(step.step);
    } });
    const result = await net.auth.start('student', 'good', false);
    assert.equal(result.step, 'error');
    assert.deepEqual(steps, ['submitting', 'error']);
    assert.equal(net.session().jwxt, 'none');
    assert.equal(net.username(), undefined);
  }
});

test('REV1-4 pending login commands keep their own result and a new account can replace an attempt', async () => {
  const fake = createFixtureServer();
  const original = fake.host.http.request;
  const login = Promise.withResolvers<void>();
  let first = true;
  fake.host.http.request = async req => {
    if (first) {
      first = false;
      await login.promise;
    }
    const r = await original(req);
    return r;
  };
  const net = createNetwork(fake.host, fake.persist);
  const old = net.auth.start('other', 'bad', false);
  const current = net.auth.start('student', 'good', false);
  login.resolve();
  assert.equal((await current).step, 'need-second-factor');
  assert.equal((await old).step, 'idle');
  const sending = net.auth.sendCode();
  const verifying = net.auth.verify('123456');
  assert.equal((await sending).step, 'code-sent');
  const step = await verifying;
  assert.ok(step.step === 'success' || step.step === 'error' && step.error.message.includes('进行'));
  if (step.step === 'error') assert.equal((await net.auth.verify('123456')).step, 'success');
  assert.equal(fake.otpSubmissions, 1);
});

test('REV1-11 a programming error in image decoding ends this send immediately', async () => {
  const fake = createFixtureServer();
  fake.host.image = { async decodeGray() { throw new TypeError('decoder bug'); } };
  const net = createNetwork(fake.host, fake.persist);
  await net.auth.start('student', 'good', false);
  const step = await net.auth.sendCode();
  assert.equal(step.step, 'error');
  assert.equal(fake.captchaFetches, 1);
  assert.equal(fake.sends, 0);
});
