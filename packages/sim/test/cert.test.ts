import { test } from 'node:test';
import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import https from 'node:https';
import tls from 'node:tls';
import { generateCerts, oid, int } from '../src/cert.ts';

test('DER 编码：OID 与 INTEGER 已知答案', () => {
  assert.equal(oid('1.2.840.10045.4.3.2').toString('hex'), '06082a8648ce3d040302');
  assert.equal(oid('2.5.29.17').toString('hex'), '0603551d11');
  assert.equal(int(0).toString('hex'), '020100');
  assert.equal(int(128).toString('hex'), '02020080');
  assert.equal(int(Buffer.from([0, 0, 1])).toString('hex'), '020101');
});

test('生成的 CA/叶子证书可被 node:crypto 解析、签名正确、SAN 覆盖通配主机', () => {
  const b = generateCerts(['*.jlu.edu.cn', 'jlu.edu.cn', 'api.github.com', '127.0.0.1']);
  const ca = new X509Certificate(b.ca.cert), leaf = new X509Certificate(b.leaf.cert);
  assert.ok(ca.ca);
  assert.ok(leaf.verify(ca.publicKey));
  assert.ok(leaf.checkIssued(ca));
  assert.equal(leaf.checkHost('iedu.jlu.edu.cn'), '*.jlu.edu.cn');
  assert.equal(leaf.checkHost('api.github.com'), 'api.github.com');
  assert.equal(leaf.checkHost('evil.com'), undefined);
  assert.equal(leaf.checkIP('127.0.0.1'), '127.0.0.1');
});

test('TLS 握手：以生成的 CA 为唯一信任根访问 HTTPS 监听', async () => {
  const b = generateCerts(['*.jlu.edu.cn']);
  const srv = https.createServer({ cert: b.leaf.cert, key: b.leaf.key }, (_q, r) => r.end('ok'));
  await new Promise<void>(res => srv.listen(0, '127.0.0.1', res));
  const port = (srv.address() as import('node:net').AddressInfo).port;
  try {
    const body = await new Promise<string>((res, rej) => {
      https.get({ host: '127.0.0.1', port, servername: 'cas.jlu.edu.cn', path: '/', ca: b.ca.cert, checkServerIdentity: (h, c) => tls.checkServerIdentity('cas.jlu.edu.cn', c), agent: false }, r => {
        let s = ''; r.on('data', d => s += d); r.on('end', () => res(s));
      }).on('error', rej);
    });
    assert.equal(body, 'ok');
  } finally { srv.close(); }
});
