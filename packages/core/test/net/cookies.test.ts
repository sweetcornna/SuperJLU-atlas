import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import { CookieJar, parseSetCookie } from '../../src/net/cookies.ts';

const URL_A = 'https://iedu.jlu.edu.cn/jwapp/app/index.do';

test('Cookie jar applies RFC domain, default-path, Secure, and replacement semantics', () => {
  const jar = new CookieJar();
  jar.set('a=host; Secure', URL_A);
  jar.set('a=domain; Path=/; Domain=.JLU.EDU.CN', URL_A);
  jar.set('rejected=1; Domain=unrelated.jlu.edu.cn', URL_A);
  jar.set('suffix=1; Domain=edu.cn', URL_A);
  jar.set('discard=1; Secure', 'http://iedu.jlu.edu.cn/');
  assert.equal(jar.header(URL_A), 'a=host; a=domain');
  assert.equal(jar.header('https://iedu.jlu.edu.cn/jwapp/apple'), 'a=domain');
  assert.equal(jar.header('https://oa.jlu.edu.cn/'), 'a=domain');
  assert.equal(jar.header('https://jlu.edu.cn.example.org/'), '');
  assert.equal(jar.header(URL_A.replace('https:', 'http:')), 'a=domain');
  jar.set('a=new; Path=/jwapp/app', URL_A);
  assert.equal(jar.header(URL_A), 'a=new; a=domain');
});

test('Cookie jar expires and imports v1 seconds, leading dots and session cookies', () => {
  let now = Date.UTC(2026, 0, 1);
  const jar = new CookieJar(() => now);
  jar.set('clock=1; Expires=Wed, 01 Jan 2035 00:00:00 GMT; Max-Age=2; Path=/', URL_A);
  jar.set('stale=1; Expires=Tue, 31-Dec-25 23:59:00 GMT', URL_A);
  jar.set('fresh=1; Expires=Fri, 01-Jan-60 00:00:00 GMT', URL_A);
  assert.equal(jar.header(URL_A), 'fresh=1; clock=1');
  now += 2_000;
  assert.equal(jar.header(URL_A), 'fresh=1');
  jar.set('fresh=deleted; Max-Age=0; Expires=Fri, 1 Jan 2060 00:00:00 GMT', URL_A);
  jar.import({ cookies: [
    { name: 'v1', value: 'ok', domain: '.jlu.edu.cn', expires: now / 1000 + 2, secure: true, rest: { HttpOnly: null } },
    { name: 'CAS', value: 'login', domain: 'cas.jlu.edu.cn', path: '/tpass', expires: null },
    { name: 'bad', value: 'injected; cookie=1', domain: '.jlu.edu.cn' },
  ] });
  assert.equal(jar.header(URL_A), 'v1=ok');
  assert.equal(jar.get('CAS', 'https://cas.jlu.edu.cn/tpass/login'), 'login');
  const restored = new CookieJar(() => now);
  restored.import(jar.serialize());
  assert.deepEqual(restored.serialize(), jar.serialize());
  now += 2_000;
  assert.equal(restored.header(URL_A), '');
});

test('cookie fields round-trip and arbitrary input never throws', () => {
  const tokens = fc.array(fc.constantFrom(...'ABCDEFGHIJKLMNOPQRSTUVWXYZxyz0123456789_-'), { minLength: 1, maxLength: 15 })
    .map(chars => chars.join(''));
  fc.assert(fc.property(tokens, tokens, fc.string(), (name, value, arbitrary) => {
    const jar = new CookieJar();
    jar.set(`${name}=${value}; Path=/jwapp; Secure`, URL_A);
    const other = new CookieJar();
    other.import(jar.serialize());
    assert.equal(other.header(URL_A), `${name}=${value}`);
    assert.equal(other.header('https://oa.jlu.edu.cn/jwapp'), '');
    assert.equal(other.header('http://iedu.jlu.edu.cn/jwapp'), '');
    const parsed = parseSetCookie(arbitrary, new URL(URL_A));
    if (parsed) assert.doesNotMatch(parsed.name + parsed.value, /[\r\n;]/);
  }));
});
