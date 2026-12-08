import type { HostBridge, HttpResponse } from '../host.ts';
import { NetworkError } from '../internal.ts';
import { enforceBodyLimit } from '../net/response.ts';
import { upgradeSchoolUrl } from '../allowlist.ts';

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const base64Index = new Int8Array(128).fill(-1);
for (let i = 0; i < alphabet.length; i++) base64Index[alphabet.charCodeAt(i)] = i;

export function encodeBase64(bytes: ArrayLike<number>): string {
  const out: string[] = [];
  let chunk = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = bytes[i + 1] ?? 0;
    const c = bytes[i + 2] ?? 0;
    chunk += alphabet[a >> 2]! + alphabet[((a & 3) << 4) | (b >> 4)]!
      + (i + 1 < bytes.length ? alphabet[((b & 15) << 2) | (c >> 6)] : '=')
      + (i + 2 < bytes.length ? alphabet[c & 63] : '=');
    if (chunk.length === 4096) {
      out.push(chunk);
      chunk = '';
    }
  }
  out.push(chunk);
  return out.join('');
}

export function decodeBase64(value: string): Uint8Array {
  const bytes = new Uint8Array(Math.floor(value.length * 3 / 4));
  let length = 0, bits = 0, buffer = 0;
  for (let i = 0; i < value.length; i++) {
    const n = base64Index[value.charCodeAt(i)] ?? -1;
    if (n < 0) continue;
    buffer = (buffer << 6) | n;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[length++] = buffer >> bits;
    }
  }
  return bytes.subarray(0, length);
}

export const redirects = new Set([301, 302, 303, 307, 308]);

/** Anonymous HTTP uses the raw host bridge, with no access to SchoolClient's cookies or route. */
export async function anonymousGet(
  host: HostBridge,
  url: string,
  headers: [string, string][],
  timeoutMs: number,
  allowRedirect?: (url: URL) => boolean,
  simulatorBase?: string,
  maxBytes?: number,
): Promise<HttpResponse> {
  let simulation: URL | undefined;
  if (simulatorBase) {
    simulation = new URL(simulatorBase);
    const info = await host.info();
    if (!info.debug || !/^https?:$/.test(simulation.protocol) || simulation.username || simulation.password || simulation.search || simulation.hash) {
      throw new NetworkError('http', '学校模拟器需要调试构建和有效的 HTTP 地址');
    }
  }
  const deadline = performance.now() + timeoutMs;
  for (let hops = 0; ; hops++) {
    const remaining = Math.ceil(deadline - performance.now());
    if (remaining <= 0) throw new NetworkError('timeout', '连接超时');
    const target = new URL(url);
    target.hash = '';
    const wire = simulation ? simulation.href.replace(/\/$/, '') + '/' + target.hostname + target.pathname + target.search : target.href;
    const r = await host.http.request({ method: 'GET', url: wire, headers, timeoutMs: remaining, ...(maxBytes === undefined ? {} : { maxBytes }) });
    if (maxBytes !== undefined) enforceBodyLimit(r, maxBytes);
    const location = r.headers.find(([k]) => k.toLowerCase() === 'location')?.[1];
    if (!allowRedirect || !redirects.has(r.status) || !location) return r;
    let next = new URL(location, url);
    if (simulation && next.origin === simulation.origin) {
      const prefix = simulation.pathname.replace(/\/$/, '');
      const mapped = next.pathname.slice(prefix.length + 1);
      if (next.pathname.startsWith(prefix + '/')) next = new URL('https://' + mapped + next.search);
    }
    next = upgradeSchoolUrl(next);
    if (!allowRedirect(next) || next.username || next.password) {
      throw new NetworkError('http', '服务器返回了不受支持的跳转');
    }
    if (hops === 8) throw new NetworkError('http', '服务器跳转次数过多');
    url = next.href;
  }
}
