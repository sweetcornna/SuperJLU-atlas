import { aes128Cfb } from '../crypto/aes.ts';
import type { Route } from '../internal.ts';
import { parseUrl } from '../net/url.ts';

export const VPN_ORIGIN = 'https://vpn.jlu.edu.cn';
export const VPN_SERVICE = VPN_ORIGIN + '/login?cas_login=true';
const VPN_HOSTS = new Set(['vpn.jlu.edu.cn', 'vpns.jlu.edu.cn', 'webvpn.jlu.edu.cn']);
const PROXIED_HOSTS = new Set(['iedu.jlu.edu.cn', 'oa.jlu.edu.cn']);
// Public host-name encoding parameter from the WebVPN portal.
const PARAMETER = Uint8Array.from('HqOq4/z3mX/~(W77', char => char.charCodeAt(0));
const tokens = new Map<string, string>();

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

export function isVpnHost(host: string): boolean {
  return VPN_HOSTS.has(host);
}

export function isProxiedHost(host: string): boolean {
  return PROXIED_HOSTS.has(host);
}

export function encodeVpnUrl(url: string | URL): string {
  const target = typeof url === 'string' ? new URL(url) : url;
  if (isVpnHost(target.hostname)) return target.href;
  if ((target.protocol !== 'https:' && target.protocol !== 'http:') || target.username || target.password) {
    throw new TypeError('WebVPN 只接受 HTTP(S) 地址');
  }
  let token = tokens.get(target.hostname);
  if (!token) {
    const host = Uint8Array.from(target.hostname, char => char.charCodeAt(0));
    token = hex(PARAMETER) + hex(aes128Cfb(host, PARAMETER, PARAMETER));
    if (isProxiedHost(target.hostname)) tokens.set(target.hostname, token);
  }
  const scheme = target.protocol.slice(0, -1);
  const port = target.port ? '-' + target.port : '';
  return `${VPN_ORIGIN}/${scheme}${port}/${token}${target.href.slice(target.origin.length)}`;
}

export function canonicalUrl(url: string | URL): URL {
  const target = typeof url === 'string' ? new URL(url) : url;
  if (!isVpnHost(target.hostname) || target.username || target.password) return target;
  const match = /^\/(https?)(?:-(\d+))?\/([0-9a-f]{34,})(\/.*)?$/i.exec(target.pathname);
  if (!match || match[3]!.length % 2 || match[3]!.length > 538) return target;
  const [, scheme, port, token, path] = match;
  const bytes = Uint8Array.from(token!.match(/../g)!, byte => Number.parseInt(byte, 16));
  const decoded = aes128Cfb(bytes.subarray(16), PARAMETER, bytes.subarray(0, 16), true);
  const host = String.fromCharCode(...decoded);
  if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(host)) return target;
  const suffix = target.href.slice(target.origin.length + target.pathname.length);
  return parseUrl(`${scheme}://${host}${port ? ':' + port : ''}${path ?? '/'}${suffix}`) ?? target;
}

export function routeUrl(url: string | URL, route: Route): URL {
  const original = canonicalUrl(url);
  return route === 'webvpn' && isProxiedHost(original.hostname) ? new URL(encodeVpnUrl(original)) : original;
}
