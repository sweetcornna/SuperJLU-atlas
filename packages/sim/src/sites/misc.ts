// 其他：GitHub Releases（更新检查）、校园站点存活页（缴费/选课/学在吉大/图书馆/jwcidentity）。
import { html, json, redirect, type SimRequest, type SimResponse } from '../http.ts';
import type { SimState } from '../state.ts';
import type { CasSite } from './cas.ts';

export class MiscSite {
  hosts = ['api.github.com', 'github.com', 'ip.jlu.edu.cn', 'icourses.jlu.edu.cn', 'ilearntec.jlu.edu.cn', 'ilearn.jlu.edu.cn', 'lib.jlu.edu.cn', 'jwcidentity.jlu.edu.cn'];
  private st: SimState; private cas: CasSite;
  constructor(st: SimState, cas: CasSite) {
    this.st = st; this.cas = cas;}
  handle(req: SimRequest): SimResponse | null {
    const rel = this.st.world.release;
    if (req.host === 'api.github.com') {
      const m = /^\/repos\/([^/]+)\/([^/]+)\/releases\/latest$/.exec(req.path);
      if (!m) return json({ message: 'Not Found' }, 404);
      return json({ tag_name: rel.tag, name: rel.tag, draft: false, prerelease: false, published_at: rel.published, body: rel.body,
        html_url: `https://github.com/${m[1]}/${m[2]}/releases/tag/${rel.tag}`,
        assets: [{ name: `SuperJLU-${rel.tag}.apk`, size: 4_000_000, browser_download_url: `https://github.com/${m[1]}/${m[2]}/releases/download/${rel.tag}/SuperJLU-${rel.tag}.apk` }] });
    }
    if (req.host === 'github.com') {
      const m = /^\/([^/]+)\/([^/]+)\/releases\/latest$/.exec(req.path);
      if (m) return redirect(`https://github.com/${m[1]}/${m[2]}/releases/tag/${rel.tag}`);
      if (/\/releases\/tag\//.test(req.path)) return html(`<html><body><h1>${rel.tag}</h1></body></html>`);
      return null;
    }
    if (req.host === 'jwcidentity.jlu.edu.cn') {
      const t = req.query.get('ticket');
      if (t && this.cas.consume(t, req.url)) return redirect('https://ilearntec.jlu.edu.cn/coursecenter/main/index');
      return redirect('https://cas.jlu.edu.cn/tpass/login?service=' + encodeURIComponent('https://jwcidentity.jlu.edu.cn/iplat-pass-jlu/thirdLogin/jlu/login'));
    }
    if (req.host === 'lib.jlu.edu.cn') return html('<html><head><meta charset="utf-8"><title>吉林大学图书馆</title></head><body><script>var isLogin = false;</script></body></html>');
    if (req.host === 'ip.jlu.edu.cn') return html('<html><head><meta charset="utf-8"><title>缴费平台</title></head><body>请先登录<input name="pwd" type="password"/></body></html>');
    if (req.host === 'icourses.jlu.edu.cn') return req.path.includes('/web/now') ? json({ code: '401', msg: '未登录' }) : html('<html><body>选课系统</body></html>');
    if (req.host.startsWith('ilearn')) return redirect('https://cas.jlu.edu.cn/tpass/login?service=' + encodeURIComponent('https://jwcidentity.jlu.edu.cn/iplat-pass-jlu/thirdLogin/jlu/login'));
    return null;
  }
}
