import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import { canonicalUrl, encodeVpnUrl, routeUrl, VPN_SERVICE } from '../../src/vpn/route.ts';

test('public WebVPN vector and split routing', () => {
  const cas = 'https://cas.jlu.edu.cn/tpass/login';
  const vector = 'https://vpn.jlu.edu.cn/https/48714f71342f7a336d582f7e285737375ccd605402c6dbebb4864756174f/tpass/login';
  assert.equal(encodeVpnUrl(cas), vector);
  assert.equal(canonicalUrl(vector).href, cas);
  assert.equal(routeUrl(vector, 'webvpn').href, cas);
  for (const url of [cas + '?service=https%3A%2F%2Fiedu.jlu.edu.cn%2F', 'https://csw.jlu.edu.cn/', VPN_SERVICE,
    'https://iedu.jlu.edu.cn.evil.invalid/']) assert.equal(routeUrl(url, 'webvpn').href, url);
  for (const url of ['https://iedu.jlu.edu.cn:8443/jwapp/?x=1#part', 'http://oa.jlu.edu.cn:8080/path']) {
    assert.equal(routeUrl(url, 'webvpn').href, encodeVpnUrl(url));
    assert.equal(canonicalUrl(encodeVpnUrl(url)).href, url);
  }
});

test('WebVPN round-trips scheme, port, escaped path and URL suffixes', () => {
  fc.assert(fc.property(fc.constantFrom('http', 'https'), fc.constantFrom('cas', 'oa', 'iedu'),
    fc.integer({ min: 1, max: 65535 }), fc.string(), fc.string(), fc.string(),
    (scheme, sub, port, path, search, hash) => {
      const url = new URL(`${scheme}://${sub}.jlu.edu.cn:${port}/p/${encodeURIComponent(path)}?q=${encodeURIComponent(search)}#${encodeURIComponent(hash)}`);
      assert.equal(canonicalUrl(encodeVpnUrl(url)).href, url.href);
    }));
});
