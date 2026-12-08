// WebVPN（vpn.jlu.edu.cn）：CAS 登录建会话、门户、/<scheme[-port]>/<token>/<path> 反向代理到 iedu / oa。
// 代理时后端 cookie 存在服务端（每个 VPN 会话一罐），不下发给客户端；Location 指向 iedu/oa 时改写为 vpn 前缀形式。
import { html, redirect, cookie, type SimRequest, type SimResponse } from '../http.ts';
import { vpnDecode, vpnUrl } from '../codec.ts';
import { parseCookies } from '../http.ts';
import type { SimState, VpnSession } from '../state.ts';
import type { CasSite } from './cas.ts';

const VPN = 'https://vpn.jlu.edu.cn';
export const VPN_SERVICE = VPN + '/login?cas_login=true';
const VPN_COOKIE = 'wengine_vpn_ticketvpn_jlu_edu_cn';
const PROXIED = new Set(['iedu.jlu.edu.cn', 'oa.jlu.edu.cn']);

export class VpnSite {
  hosts = ['vpn.jlu.edu.cn'];
  private st: SimState; private cas: CasSite; private dispatch: (r: SimRequest) => Promise<SimResponse | null>;
  constructor(st: SimState, cas: CasSite, dispatch: (r: SimRequest) => Promise<SimResponse | null>) {
    this.st = st; this.cas = cas; this.dispatch = dispatch;}
  private session(req: SimRequest): VpnSession | null {
    const id = req.cookies[VPN_COOKIE]; const s = id ? this.st.vpn.get(id) : undefined;
    if (!s) return null;
    if (Date.now() - s.last > this.st.opts.sessionTtlMs) { this.st.vpn.delete(id!); return null; }
    s.last = Date.now(); return s;
  }
  async handle(req: SimRequest): Promise<SimResponse | null> {
    const s = this.session(req);
    if (req.path === '/login') {
      const ticket = req.query.get('ticket');
      if (req.query.get('cas_login') === 'true') {
        if (ticket) {
          const user = this.cas.consume(ticket, VPN + req.target);
          if (!user) return redirect('https://cas.jlu.edu.cn/tpass/login?service=' + encodeURIComponent(VPN_SERVICE));
          const ns: VpnSession = { id: this.st.id('VPN', 24), user, jar: new Map(), last: Date.now(), created: Date.now() };
          this.st.vpn.set(ns.id, ns);
          return redirect(VPN + '/', 302, [cookie(VPN_COOKIE, ns.id)]);
        }
        return s ? redirect(VPN + '/') : redirect('https://cas.jlu.edu.cn/tpass/login?service=' + encodeURIComponent(VPN_SERVICE));
      }
      return html('<!DOCTYPE html><html><head><meta charset="UTF-8"><title>WebVPN 登录</title></head><body><h3>统一身份认证登录</h3><form action="/do-login" method="post"><input name="username"/><input type="password" name="password"/></form><a href="/login?cas_login=true">统一身份认证登录</a></body></html>');
    }
    if (req.path === '/' || req.path === '/portal' || req.path === '/portal/') {
      if (!s) return redirect(VPN + '/login');
      return html('<!DOCTYPE html><html><head><meta charset="UTF-8"><title>吉林大学 WebVPN</title></head><body><div id="portal">欢迎使用 WebVPN 门户</div><ul><li>本科教务</li><li>学校 OA</li></ul></body></html>');
    }
    if (req.path === '/logout') { if (s) this.st.vpn.delete(s.id); return redirect(VPN + '/login'); }
    const d = vpnDecode(req.target);
    if (!d) return null;
    if (!s) return redirect(VPN + '/login');
    if (!PROXIED.has(d.host) && !d.host.endsWith('.jlu.edu.cn')) return html('<html><body>该资源不在 WebVPN 授权范围内</body></html>', 403);
    const jar = s.jar.get(d.host) ?? {};
    const u = new URL(d.url);
    const headers = { ...req.headers, host: d.host, cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') };
    const inner = { ...req, host: d.host, scheme: d.scheme as 'http' | 'https', target: d.path, path: d.path.split('?')[0]!, query: new URLSearchParams(u.search),
      headers, cookies: parseCookies(headers.cookie), url: d.url, viaVpn: s.id };
    const res = await this.dispatch(inner);
    if (!res) return null;
    const out: [string, string][] = [];
    for (const [k, v] of res.headers) {
      if (k === 'set-cookie') {
        const [nv] = v.split(';'); const i = nv!.indexOf('=');
        const name = nv!.slice(0, i).trim(), val = nv!.slice(i + 1).trim();
        if (/Max-Age=0/i.test(v)) delete jar[name]; else jar[name] = val;
        continue;
      }
      if (k === 'location') {
        const abs = new URL(v, d.url).toString();
        out.push([k, PROXIED.has(new URL(abs).hostname) ? vpnUrl(abs) : abs]);
        continue;
      }
      out.push([k, v]);
    }
    s.jar.set(d.host, jar);
    return { status: res.status, headers: out, body: res.body };
  }
}
