// 零依赖自签 CA / 叶子证书生成（DER 手写 + node:crypto 签名），供主机名模式的 HTTPS 监听使用。
// 满足 Python 3.13+ 默认 VERIFY_X509_STRICT：CA 带关键 basicConstraints、keyUsage、SKI；叶子带 SAN、AKI、SKI。
import { createHash, generateKeyPairSync, sign, randomBytes, type KeyObject } from 'node:crypto';

// ---------- 最小 DER 编码器 ----------
function len(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n]);
  const b: number[] = [];
  while (n > 0) { b.unshift(n & 0xff); n >>>= 8; }
  return Buffer.from([0x80 | b.length, ...b]);
}
export function tlv(tag: number, body: Buffer): Buffer { return Buffer.concat([Buffer.from([tag]), len(body.length), body]); }
export const seq = (...xs: Buffer[]) => tlv(0x30, Buffer.concat(xs));
export const set = (...xs: Buffer[]) => tlv(0x31, Buffer.concat(xs));
export const ctx = (n: number, body: Buffer, constructed = true) => tlv((constructed ? 0xa0 : 0x80) | n, body);
export function int(v: number | Buffer): Buffer {
  let b = typeof v === 'number' ? (() => { const a: number[] = []; let x = v; do { a.unshift(x & 0xff); x = Math.floor(x / 256); } while (x > 0); return Buffer.from(a); })() : v;
  let i = 0; while (i < b.length - 1 && b[i] === 0 && !(b[i + 1]! & 0x80)) i++;
  b = b.subarray(i);
  if (b[0]! & 0x80) b = Buffer.concat([Buffer.from([0]), b]);
  return tlv(0x02, b);
}
export function oid(s: string): Buffer {
  const p = s.split('.').map(Number);
  const out: number[] = [40 * p[0]! + p[1]!];
  for (const n of p.slice(2)) {
    const enc: number[] = [n & 0x7f]; let x = Math.floor(n / 128);
    while (x > 0) { enc.unshift((x & 0x7f) | 0x80); x = Math.floor(x / 128); }
    out.push(...enc);
  }
  return tlv(0x06, Buffer.from(out));
}
export const utf8 = (s: string) => tlv(0x0c, Buffer.from(s, 'utf8'));
export const octet = (b: Buffer) => tlv(0x04, b);
export const bitstr = (b: Buffer) => tlv(0x03, Buffer.concat([Buffer.from([0]), b]));
export const bool = (v: boolean) => tlv(0x01, Buffer.from([v ? 0xff : 0]));
function time(d: Date): Buffer {      // UTCTime（2050 年前）/ GeneralizedTime
  const p = (n: number) => String(n).padStart(2, '0');
  const y = d.getUTCFullYear();
  const body = `${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
  return y < 2050 ? tlv(0x17, Buffer.from(String(y).slice(2) + body)) : tlv(0x18, Buffer.from(y + body));
}

const OID = {
  ecdsaSha256: '1.2.840.10045.4.3.2', cn: '2.5.4.3', o: '2.5.4.10',
  basicConstraints: '2.5.29.19', keyUsage: '2.5.29.15', extKeyUsage: '2.5.29.37', san: '2.5.29.17',
  ski: '2.5.29.14', aki: '2.5.29.35', serverAuth: '1.3.6.1.5.5.7.3.1',
};
const name = (cn: string) => seq(set(seq(oid(OID.o), utf8('SuperJLU Atlas Simulator'))), set(seq(oid(OID.cn), utf8(cn))));
const ext = (id: string, critical: boolean, value: Buffer) => critical ? seq(oid(id), bool(true), octet(value)) : seq(oid(id), octet(value));
function keyId(pub: KeyObject): Buffer {
  const spki = pub.export({ type: 'spki', format: 'der' }) as Buffer;
  return createHash('sha1').update(spki).digest();   // 简化：对整个 SPKI 求 SHA-1（RFC 5280 允许其他方法）
}
// keyUsage 位串：bit0 digitalSignature(0x80)、bit5 keyCertSign(0x04)、bit6 cRLSign(0x02)
const ku = (byte: number, unused: number) => tlv(0x03, Buffer.from([unused, byte]));

export interface Pem { cert: string; key: string; der: Buffer }
function toPem(der: Buffer, label: string): string {
  return `-----BEGIN ${label}-----\n${der.toString('base64').replace(/.{1,64}/g, '$&\n')}-----END ${label}-----\n`;
}
function build(tbsParts: Buffer[], signKey: KeyObject): Buffer {
  const alg = seq(oid(OID.ecdsaSha256));
  const tbs = seq(ctx(0, int(2)), int(Buffer.concat([Buffer.from([0x01]), randomBytes(15)])), alg, ...tbsParts);
  const sig = sign('sha256', tbs, signKey);          // EC 默认输出 DER(r,s)
  return seq(tbs, alg, bitstr(sig));
}

export interface CertBundle { ca: Pem; leaf: Pem; hosts: string[] }
/** 生成 CA + 叶子证书（P-256，有效期 now-1d ~ now+days）。hosts 支持 *.example.com 通配。 */
export function generateCerts(hosts: string[], opts: { days?: number; now?: Date } = {}): CertBundle {
  const now = opts.now ?? new Date();
  const from = new Date(now.getTime() - 86400_000), to = new Date(now.getTime() + (opts.days ?? 30) * 86400_000);
  const caKeys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const caSpki = caKeys.publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  const caId = keyId(caKeys.publicKey);
  const caName = name('SuperJLU Simulator Root CA');
  const caDer = build([caName, seq(time(from), time(to)), caName, caSpki, ctx(3, seq(
    ext(OID.basicConstraints, true, seq(bool(true))),
    ext(OID.keyUsage, true, ku(0x86, 1)),           // digitalSignature | keyCertSign | cRLSign
    ext(OID.ski, false, octet(caId)),
  ))], caKeys.privateKey);

  const leafKeys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const leafSpki = leafKeys.publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  const sanBody = Buffer.concat(hosts.map(h => /^\d+\.\d+\.\d+\.\d+$/.test(h)
    ? tlv(0x87, Buffer.from(h.split('.').map(Number)))   // iPAddress
    : tlv(0x82, Buffer.from(h, 'ascii'))));                // dNSName
  const leafDer = build([caName, seq(time(from), time(to)), name(hosts[0] ?? 'localhost'), leafSpki, ctx(3, seq(
    ext(OID.basicConstraints, true, seq()),
    ext(OID.keyUsage, true, ku(0x80, 7)),           // digitalSignature
    ext(OID.extKeyUsage, false, seq(oid(OID.serverAuth))),
    ext(OID.san, false, tlv(0x30, sanBody)),
    ext(OID.ski, false, octet(keyId(leafKeys.publicKey))),
    ext(OID.aki, false, seq(ctx(0, caId, false))),
  ))], caKeys.privateKey);

  return {
    hosts,
    ca: { der: caDer, cert: toPem(caDer, 'CERTIFICATE'), key: caKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string },
    leaf: { der: leafDer, cert: toPem(leafDer, 'CERTIFICATE'), key: leafKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string },
  };
}
