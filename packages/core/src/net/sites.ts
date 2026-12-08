import type { Site } from '../internal.ts';
import { isVpnHost } from '../vpn/route.ts';
import { parseUrl } from './url.ts';

export const CAS_ORIGIN = 'https://cas.jlu.edu.cn';
export const CAS_BASE = CAS_ORIGIN + '/tpass';
export const CAS_LOGIN = CAS_BASE + '/login';
export const IEDU_ORIGIN = 'https://iedu.jlu.edu.cn';
export const CAS_SERVICE = IEDU_ORIGIN + '/';
export const PORTAL = IEDU_ORIGIN + '/jwapp/sys/emaphome/portal/index.do';
export const HTML_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';

export function casLoginUrl(service: string): string {
  return CAS_LOGIN + '?service=' + encodeURIComponent(service);
}

export function emapIndex(app: string): string {
  return IEDU_ORIGIN + '/jwapp/sys/' + app + '/*default/index.do';
}

export function siteFor(url: URL): Site | undefined {
  switch (url.hostname) {
    case 'cas.jlu.edu.cn': return 'cas';
    case 'iedu.jlu.edu.cn': return 'jwxt';
    case 'oa.jlu.edu.cn': return 'oa';
    case 'ilearn.jlu.edu.cn':
    case 'ilearntec.jlu.edu.cn':
    case 'jwcidentity.jlu.edu.cn': return 'ilearn';
    case 'lib.jlu.edu.cn': return 'lib';
    case 'ip.jlu.edu.cn': return 'pay';
    case 'xsxk.jlu.edu.cn': return 'xsxk';
    default: return isVpnHost(url.hostname) ? 'vpn' : undefined;
  }
}

export function isCasLogin(url: URL): boolean {
  return url.hostname === 'cas.jlu.edu.cn' && url.pathname.includes('/tpass/login');
}

export function looksLikeLogin(url: URL, text: string): boolean {
  if (isCasLogin(url)) return true;
  const head = text.slice(0, 8192).trimStart();
  if (head.startsWith('{') || head.startsWith('[')) return false;
  return /\bid\s*=\s*(?:"loginform"|'loginform'|loginform\b)/i.test(head) ||
    head.includes('二次认证') || (/\/tpass\/login/i.test(head) && /password/i.test(head));
}

export function looksLikeVpnLogin(url: URL, text: string): boolean {
  if (isCasLogin(url)) {
    const service = parseUrl(url.searchParams.get('service') ?? '');
    if (service && isVpnHost(service.hostname)) return true;
  }
  if (!isVpnHost(url.hostname)) return false;
  const head = text.slice(0, 8000);
  return /^\/login\/?$/.test(url.pathname) || head.includes('统一身份认证登录') ||
    (/统一身份认证|师生普通登录|管理员登录/.test(head.slice(0, 4000)) && /password/i.test(head));
}
