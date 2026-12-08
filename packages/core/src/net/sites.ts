import type { Site } from '../internal.ts';
import { tokenize } from '../html/index.ts';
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
    case 'icourses.jlu.edu.cn':
    case 'xsxk.jlu.edu.cn': return 'xsxk';
    default: return isVpnHost(url.hostname) ? 'vpn' : undefined;
  }
}

export function isCasLogin(url: URL): boolean {
  return url.hostname === 'cas.jlu.edu.cn' && /^\/tpass\/login(?:;jsessionid=[^/]*)?\/?$/i.test(url.pathname);
}

export function looksLikeLogin(url: URL, text: string): boolean {
  if (isCasLogin(url)) return true;
  return hasLoginForm(text, true) ||
    (url.hostname === 'cas.jlu.edu.cn' && text.includes('二次认证'));
}

export function hasLoginForm(text: string, casOnly = false): boolean {
  const head = text.slice(0, 8192).replace(/^\s+/, '');
  if (!head.includes('<') || head.startsWith('{') || head.startsWith('[')) return false;
  let inForm = false;
  for (const token of tokenize(head)) {
    if (token.type === 'end' && token.tag === 'form') inForm = false;
    if (token.type !== 'start') continue;
    if (token.tag === 'form') inForm = !token.selfClosing && (!casOnly || token.attrs.id?.toLowerCase() === 'loginform');
    if (inForm && token.tag === 'input') {
      const type = token.attrs.type?.toLowerCase();
      if (type === 'password' || casOnly && type !== 'hidden' && /^(?:wxcode|captcha|code)$/i.test(token.attrs.name ?? token.attrs.id ?? '')) return true;
    }
  }
  return false;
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
