import type { CampusLink, SuperJLU } from '../api.ts';
import { ParseError, SessionExpiredError } from '../internal.ts';
import type { SchoolClient } from '../internal.ts';
import { redirects } from '../network/public-http.ts';

const cas = 'https://cas.jlu.edu.cn/tpass/login';
const jwxt = 'https://iedu.jlu.edu.cn/jwapp/sys/emaphome/portal/index.do';
const vpn = 'https://vpn.jlu.edu.cn/';
const services = new Map([
  ['jwxt', jwxt],
  ['ilearn', 'https://jwcidentity.jlu.edu.cn/iplat-pass-jlu/thirdLogin/jlu/login'],
  ['vpn', vpn + 'login?cas_login=true'],
]);
const links: CampusLink[] = [
  { id: 'jwxt', name: '教务系统', desc: '课表、成绩、培养方案（本工具的数据来源）', url: jwxt, needsVpnOffCampus: true, sso: true },
  { id: 'pay', name: '校园网缴费', desc: '校园网账号充值、缴费', url: 'https://ip.jlu.edu.cn/pay/', needsVpnOffCampus: true, sso: false },
  { id: 'xsxk', name: '选课', desc: '本科生选课系统', url: 'https://icourses.jlu.edu.cn/xsxk/profile/index.html', needsVpnOffCampus: false, sso: false },
  { id: 'ilearn', name: '学在吉大', desc: '课程平台：课件、作业、在线学习', url: 'https://ilearntec.jlu.edu.cn/', needsVpnOffCampus: false, sso: true },
  { id: 'vpn', name: '校园 VPN', desc: '网页版 VPN，校外访问校内系统', url: vpn, needsVpnOffCampus: false, sso: true },
  { id: 'lib', name: '图书馆', desc: '馆藏检索、借阅、数据库', url: 'https://lib.jlu.edu.cn/', needsVpnOffCampus: false, sso: false },
];

interface Context {
  client: SchoolClient;
  /** BC1's browser WebVPN encoder covers campus services outside the app's proxied host list. */
  browserVpnUrl: (url: string) => string;
}

export function checkedTicket(location: string | undefined, service: string): string | null {
  if (!location) return null;
  let u: URL;
  try {
    u = new URL(location, cas);
  } catch {
    return null;
  }
  const expected = new URL(service);
  if (u.origin !== expected.origin || u.pathname !== expected.pathname || u.username || u.password || u.hash) return null;
  const tickets = u.searchParams.getAll('ticket');
  if (tickets.length !== 1 || !/^ST-\S+$/.test(tickets[0]!)) return null;
  for (const key of new Set(expected.searchParams.keys())) {
    if (JSON.stringify(u.searchParams.getAll(key)) !== JSON.stringify(expected.searchParams.getAll(key))) return null;
  }
  return u.href;
}

export function createCampusModule({ client, browserVpnUrl }: Context): SuperJLU['campus'] {
  return {
    links: () => links.map(x => ({ ...x })),
    async jump(id) {
      const link = links.find(entry => entry.id === id);
      if (!link) throw new ParseError('campus.jump', '未知校园服务');
      const viaVpn = (link.needsVpnOffCampus || id === 'ilearn') && client.route === 'webvpn';
      const service = services.get(id);
      let url = link.url;
      if (service) {
        const r = await client.request('GET', cas + '?service=' + encodeURIComponent(service), {
          site: 'cas', raw: true, idempotent: false, followRedirects: false, timeoutMs: 12_000,
        });
        const ticket = redirects.has(r.status) ? checkedTicket(r.headers.get('location')?.[0], service) : null;
        if (!ticket) throw new SessionExpiredError('cas', '学校没有返回有效的登录票据，请重新登录或直接打开校园服务');
        url = ticket;
      }
      return { url: viaVpn ? browserVpnUrl(url) : url, viaVpn };
    },
  };
}
