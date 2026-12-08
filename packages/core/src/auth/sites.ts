import type { SessionSite, SiteSession } from '../api.ts';
import type { Response } from '../internal.ts';
import { isCasLogin, looksLikeVpnLogin, siteFor, CAS_SERVICE, casLoginUrl } from '../net/sites.ts';

export const sessionSites = {
  jwxt: ['教务系统', 'https://iedu.jlu.edu.cn/'],
  vpn: ['WebVPN', 'https://vpn.jlu.edu.cn/'],
  cas: ['统一认证', casLoginUrl(CAS_SERVICE)],
  pay: ['校园缴费', 'https://ip.jlu.edu.cn/pay/?menu=home'],
  xsxk: ['选课系统', 'https://icourses.jlu.edu.cn/xsxk/web/now'],
  ilearn: ['学在吉大', 'https://ilearntec.jlu.edu.cn/coursecenter/main/index'],
  lib: ['图书馆', 'https://lib.jlu.edu.cn/'],
  oa: ['学校 OA', 'https://oa.jlu.edu.cn/defaultroot/PortalInformation!jldxList.action?channelId=179577&startPage=1'],
} as const;
export const sessionSiteIds = Object.keys(sessionSites) as SessionSite[];

export function matchesSite(domain: string, site: SessionSite) {
  return siteFor(new URL('https://' + domain)) === site;
}

export async function checkSiteReply(site: Exclude<SessionSite, 'jwxt'>, reply: Response): Promise<SiteSession['state']> {
  const url = new URL(reply.url);
  if (reply.status === 401 || reply.status === 403) return 'expired';
  if (reply.status < 200 || reply.status >= 400) return 'unknown';
  const { hasLoginForm } = await import('../net/login-page.ts');
  if (site === 'cas') {
    const location = reply.headers.get('location')?.[0];
    const target = location && new URL(location, url);
    if (target && target.origin === new URL(CAS_SERVICE).origin && target.searchParams.has('ticket')) return 'ok';
    return isCasLogin(url) && (hasLoginForm(reply.text()) || /name=["']?lt\b/.test(reply.text())) ? 'expired' : 'unknown';
  }
  const text = reply.text(), head = text.slice(0, 8192);
  if (isCasLogin(url) || hasLoginForm(head)) return 'expired';
  if (site === 'vpn' && looksLikeVpnLogin(url, head)) return 'expired';
  if (site === 'pay' && /请先登录|页面超时|name=["']pwd|img_safecode/i.test(head)) return 'expired';
  if (site === 'ilearn' && /cas-server|\/login/i.test(url.pathname)) return 'expired';
  if (site === 'oa' && (await import('../notices/oa.ts')).oaNeedsLogin(url, head)) return 'expired';
  if (!matchesSite(url.hostname, site)) return 'unknown';
  if (site === 'lib') {
    const loggedIn = /isLogin\s*=\s*(true|false)/i.exec(head)?.[1]?.toLowerCase();
    return loggedIn === 'true' ? 'ok' : loggedIn === 'false' ? 'expired' : 'unknown';
  }
  if (site === 'xsxk') {
    if (/profile\/index|错误|loginForm/.test(url.pathname + head.slice(0, 200))) return 'expired';
    try {
      const data = reply.json<{ code?: string | number; data?: unknown }>();
      return ['401', '402', '403'].includes(String(data?.code)) ? 'expired' :
        String(data?.code) === '200' || data?.data !== undefined ? 'ok' : 'unknown';
    } catch (error) {
      if (error instanceof SyntaxError) return 'unknown';
      throw error;
    }
  }
  return 'ok';
}
