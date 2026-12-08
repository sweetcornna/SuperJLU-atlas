// 模拟器内部的请求/响应模型与小工具（与 node:http 解耦，便于 WebVPN 内部转发与单测）。
import type { IncomingHttpHeaders } from 'node:http';

export interface SimRequest {
  method: string;
  scheme: 'http' | 'https';
  host: string;                 // 逻辑主机（小写）
  target: string;               // 原始 path + query（未解码，保留 * 与 %2A 的区别）
  path: string;                 // 原始 pathname（未解码）
  query: URLSearchParams;
  headers: IncomingHttpHeaders;
  cookies: Record<string, string>;
  body: Buffer;
  form: URLSearchParams;        // application/x-www-form-urlencoded 时解析
  url: string;                  // 逻辑绝对 URL
  client: string;               // 统计口径：x-sim-session 头，缺省 'default'
  viaVpn?: string;              // 经 WebVPN 转发时为 VPN 会话 id
}
export interface SimResponse { status: number; headers: [string, string][]; body: Buffer }

export function parseCookies(h: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (h ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}
export function respond(status: number, body: string | Buffer, type: string, headers: [string, string][] = []): SimResponse {
  return { status, headers: [['content-type', type], ...headers], body: typeof body === 'string' ? Buffer.from(body, 'utf8') : body };
}
export const html = (body: string, status = 200, headers: [string, string][] = []) => respond(status, body, 'text/html;charset=UTF-8', headers);
export const json = (obj: unknown, status = 200, headers: [string, string][] = []) => respond(status, JSON.stringify(obj), 'application/json;charset=UTF-8', headers);
export const text = (body: string, status = 200) => respond(status, body, 'text/plain;charset=UTF-8');
export function redirect(location: string, status = 302, headers: [string, string][] = []): SimResponse {
  return { status, headers: [['location', location], ['content-type', 'text/html;charset=UTF-8'], ...headers], body: Buffer.alloc(0) };
}
export function cookie(name: string, value: string, opts: { path?: string; maxAge?: number; httpOnly?: boolean } = {}): [string, string] {
  let s = `${name}=${value}; Path=${opts.path ?? '/'}`;
  if (opts.maxAge !== undefined) s += `; Max-Age=${opts.maxAge}`;
  if (opts.httpOnly !== false) s += '; HttpOnly';
  return ['set-cookie', s];
}
export function addHeaders(res: SimResponse, hs: [string, string][]): SimResponse { res.headers.push(...hs); return res; }
export const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
/** 去掉 query 中的 ticket 参数后的 URL（CAS service 比对用）。 */
export function stripTicket(url: string): string {
  const u = new URL(url);
  u.searchParams.delete('ticket');
  const q = u.searchParams.toString();
  return `${u.protocol}//${u.host}${u.pathname}${q ? '?' + q : ''}`;
}
export function randomId(n = 24): string {
  const a = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let s = ''; for (let i = 0; i < n; i++) s += a[Math.floor(Math.random() * a.length)]; return s;
}
