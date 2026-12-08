// WebVPN URL 编解码（campus.py:82-142）与 OA 附件 res 参数（oa.py:221-233）。
import { createCipheriv, createDecipheriv } from 'node:crypto';

export const VPN_KEY = Buffer.from('HqOq4/z3mX/~(W77');
export const VPN_KEYS_LEGACY = ['Didida1127Didida', 'jluvpnisthegood!', 'wrdvpnisthebest!'].map(s => Buffer.from(s));
const VPN_HOSTS = new Set(['vpn.jlu.edu.cn', 'vpns.jlu.edu.cn', 'webvpn.jlu.edu.cn']);

export function encryptHost(host: string, key = VPN_KEY): string {
  const c = createCipheriv('aes-128-cfb', key, key);
  const ct = Buffer.concat([c.update(Buffer.from(host.toLowerCase(), 'utf8')), c.final()]);
  return key.toString('hex') + ct.toString('hex');
}
export function decryptHost(token: string): string | null {
  if (!/^[0-9a-f]+$/i.test(token) || token.length <= 32 || token.length % 2) return null;
  const iv = Buffer.from(token.slice(0, 32), 'hex'), ct = Buffer.from(token.slice(32), 'hex');
  for (const key of [VPN_KEY, ...VPN_KEYS_LEGACY]) {
    try {
      const d = createDecipheriv('aes-128-cfb', key, iv);
      const s = Buffer.concat([d.update(ct), d.final()]).toString('utf8');
      if (s.includes('.') && !/\s|\uFFFD/.test(s)) return s;
    } catch { /* 换下一个 key */ }
  }
  return null;
}
/** https://iedu.jlu.edu.cn/x?y → https://vpn.jlu.edu.cn/https/<token>/x?y */
export function vpnUrl(url: string): string {
  const u = new URL(url);
  if (VPN_HOSTS.has(u.hostname)) return url;
  const scheme = u.protocol.replace(':', '');
  const seg = u.port ? `${scheme}-${u.port}` : scheme;
  return `https://vpn.jlu.edu.cn/${seg}/${encryptHost(u.hostname)}${u.pathname || '/'}${u.search}${u.hash}`;
}
/** 反解：返回原始 URL；不是 vpn 前缀形式返回 null。path 原样保留（含 *、%2A）。 */
export function vpnDecode(rawPath: string): { url: string; host: string; scheme: string; port: string; path: string } | null {
  const m = /^\/(https?)(?:-(\d+))?\/([0-9a-fA-F]+)(\/[^]*)?$/.exec(rawPath);
  if (!m) return null;
  const host = decryptHost(m[3]!);
  if (!host) return null;
  const path = m[4] || '/';
  return { url: `${m[1]}://${host}${m[2] ? ':' + m[2] : ''}${path}`, host, scheme: m[1]!, port: m[2] ?? '', path };
}

// ---------- OA 附件 res：B64(B64(B64(res) + "whir"))，B64 = 标准 Base64 每 76 字符插 \n（Java BASE64Encoder） ----------
const whirB64 = (b: Buffer) => b.toString('base64').replace(/(.{76})(?=.)/g, '$1\n');
export function oaAttachRes(saveName: string, title: string, infoId: string): string {
  const l1 = whirB64(Buffer.from(`${saveName}@${title}@${infoId}`, 'utf8'));
  return whirB64(Buffer.from(whirB64(Buffer.from(l1 + 'whir', 'utf8')), 'utf8')).replace(/\n/g, '');
}
export function oaAttachDecode(res: string): { saveName: string; title: string; infoId: string } | null {
  try {
    const l2 = Buffer.from(res.replace(/\s/g, ''), 'base64').toString('utf8');
    const l1 = Buffer.from(l2.replace(/\s/g, ''), 'base64').toString('utf8');
    if (!l1.endsWith('whir')) return null;
    const raw = Buffer.from(l1.slice(0, -4).replace(/\s/g, ''), 'base64').toString('utf8');
    const parts = raw.split('@');
    if (parts.length < 3) return null;
    const infoId = parts.pop()!, saveName = parts.shift()!;
    return { saveName, title: parts.join('@'), infoId };
  } catch { return null; }
}
