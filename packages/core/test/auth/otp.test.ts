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
