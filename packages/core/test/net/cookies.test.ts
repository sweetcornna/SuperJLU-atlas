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

test('REV1-3 an insecure response cannot overwrite, delete or shadow a Secure cookie', () => {
  const jar = new CookieJar();
  const http = 'http://iedu.jlu.edu.cn/jwapp/app/index.do';
  jar.set('session=original; Secure; Path=/jwapp', URL_A);
  jar.set('session=overwrite; Path=/jwapp', http);
  jar.set('session=delete; Path=/jwapp; Max-Age=0', http);
  jar.set('session=shadow; Domain=jlu.edu.cn; Path=/jwapp/app', http);
  jar.set('session=broader; Path=/', http);
  jar.set('session=sibling; Path=/jwappX', http);
  assert.equal(jar.header(URL_A), 'session=original; session=broader');
  assert.equal(jar.get('session', 'https://iedu.jlu.edu.cn/jwappX'), 'sibling');
});

test('REV1-7 store and import legacy Cookie names and values verbatim', () => {
  const jar = new CookieJar();
  const pairs = ['a=b c', 'k=v,w', 'q="x y"', 'z=a\\b', 'n[1]=v'];
  for (const pair of pairs) jar.set(pair, URL_A);
  jar.set('bad=hello\r\nworld', URL_A);
  const copy = new CookieJar();
  copy.import(jar.serialize());
  assert.equal(copy.header(URL_A), pairs.join('; '));
});

test('REV1-12 impossible Cookie dates are ignored', () => {
  const url = new URL(URL_A);
  assert.equal(parseSetCookie('a=1; Expires=Sun, 31-Feb-2027 10:18:14 GMT', url)?.expires, null);
  assert.equal(parseSetCookie('a=1; Expires=Tue, 29-Feb-2028 10:18:14 GMT', url)?.expires, Date.UTC(2028, 1, 29, 10, 18, 14) / 1000);
});

test('REV1-13 known shared hosting suffixes cannot set domain cookies', () => {
  for (const domain of ['gov.cn', 'github.io']) {
    assert.equal(parseSetCookie('a=1; Domain=' + domain, new URL('https://example.' + domain)), null);
  }
});
