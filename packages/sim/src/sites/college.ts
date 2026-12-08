// 学院官网（博达站群 <id>.jlu.edu.cn）与三所附属医院：列表第 1 页与正文。
// csw / ccst 列表、csw 正文、三家医院正文用 tests/fixtures/college 原样返回；其余合成，结构对应 v1 的 boda/eyou/content/divli 解析器。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { html, respond, esc, type SimRequest, type SimResponse } from '../http.ts';
import type { SimState } from '../state.ts';
import { rng } from '../rng.ts';

interface College { id: string; name: string; host: string; parser?: string; cols: Record<string, [string, string]> }
const SCHOOL_HOSTS = new Set(['cas.jlu.edu.cn', 'iedu.jlu.edu.cn', 'vpn.jlu.edu.cn', 'vpns.jlu.edu.cn', 'webvpn.jlu.edu.cn', 'oa.jlu.edu.cn', 'ip.jlu.edu.cn', 'icourses.jlu.edu.cn', 'ilearntec.jlu.edu.cn', 'ilearn.jlu.edu.cn', 'lib.jlu.edu.cn', 'jwcidentity.jlu.edu.cn']);

export class CollegeSite {
  private byHost = new Map<string, College>();
  private fx: Record<string, Buffer> = {};
  private st: SimState;
  constructor(st: SimState, fixtures: string, repoRoot: string) {
    this.st = st;
    const cat = JSON.parse(readFileSync(join(repoRoot, 'jlu_toolkit/data/college_catalog.json'), 'utf8')) as { categories: { colleges: College[] }[] };
    for (const c of cat.categories.flatMap(x => x.colleges)) this.byHost.set(c.host, c);
    for (const f of ['csw_xytz', 'ccst_xytz', 'csw_detail', 'jdyy_detail', 'jdey_detail', 'zrlyyy_detail']) this.fx[f] = readFileSync(join(fixtures, `college/${f}.html`));
  }
  hosts = (h: string) => this.byHost.has(h) || (h.endsWith('.jlu.edu.cn') && !SCHOOL_HOSTS.has(h));
  handle(req: SimRequest): SimResponse | null {
    const c = this.byHost.get(req.host);
    const path = req.path.replace(/^\//, '');
    if (!c) return req.path === '/' ? html(`<html><body><h1>${esc(req.host)}</h1></body></html>`) : null;
    if (req.path === '/' || req.path === '/index.htm') return html(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(c.name)}</title></head><body><h1>${esc(c.name)}</h1></body></html>`);
    const r = rng(this.st.opts.seed ^ [...c.id].reduce((a, ch) => a * 31 + ch.charCodeAt(0), 7));
    const titles = (n: number) => Array.from({ length: n }, (_, i) => ({ title: `${c.name}关于${r.pick(['开展', '举办', '组织', '公布'])}${r.pick(['学术讲座', '奖学金评审', '期末考试', '实习实训', '党团活动', '研究生招生'])}工作的通知（${i + 1}）`, date: `2026-${String(12 - Math.floor(i / 8)).padStart(2, '0')}-${String(28 - (i * 3) % 27).padStart(2, '0')}`, id: 9000 - i * 7 }));
    // 栏目列表
    const col = Object.entries(c.cols).find(([, v]) => v[1].replace(/^\//, '') === decodeURIComponent(path) || decodeURIComponent(path + (req.target.includes('?') ? req.target.slice(req.target.indexOf('?')) : '')).endsWith(v[1]));
    if (col) {
      if (c.id === 'csw' && col[0] === 'xytz') return respond(200, this.fx.csw_xytz!, 'text/html;charset=UTF-8');
      if (c.id === 'ccst' && col[0] === 'xytz') return respond(200, this.fx.ccst_xytz!, 'text/html;charset=UTF-8');
      const items = titles(20);
      if (c.parser === 'eyou') return html(`<html><body><ul class="list">${items.map(it => `<li><a href="/index.php?m=home&amp;c=View&amp;a=index&amp;aid=${it.id}" target="_blank">${esc(it.title)}</a><span>${it.date}</span></li>`).join('\n')}</ul></body></html>`);
      if (c.parser === 'content') { const base = '/' + col[1][1].replace(/^\/|\/$/g, '') + '/'; return html(`<html><body><ul>${items.map(it => `<li><a href="${base}content_${it.id}.html">${esc(it.title)}</a><span>${it.date}</span></li>`).join('\n')}</ul></body></html>`); }
      if (c.parser === 'divli') return html(`<html><body>${items.map(it => `<div class="li"><a href="/wujiaquery_detail_${it.id}/${it.id}.html"><div class="p">${esc(it.title)}</div><div class="y">${it.date}</div></a></div>`).join('\n')}</body></html>`);
      const colId = 1000 + Object.keys(c.cols).indexOf(col[0]);
      return html(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(col[1][0])}-${esc(c.name)}</title></head><body><div class="list"><ul>
${items.map(it => `<li><a href="../info/${colId}/${it.id}.htm" title="${esc(it.title)}">${esc(it.title)}</a><span>${it.date}</span></li>`).join('\n')}
</ul></div></body></html>`);
    }
    // 正文
    if (/info\/\d+\/\d+\.htm$/.test(path)) {
      if (c.id === 'csw') return respond(200, this.fx.csw_detail!, 'text/html;charset=UTF-8');
      return html(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>通知</title></head><body><div class="v_news_content"><p>${esc(c.name)}通知正文（模拟器合成）。</p><p>请各位同学按时参加。</p></div></body></html>`);
    }
    if (c.parser === 'eyou' && /c=View/.test(req.target)) return respond(200, this.fx.jdyy_detail!, 'text/html;charset=UTF-8');
    if (c.parser === 'content' && /content_\d+\.html$/.test(path)) return respond(200, this.fx.jdey_detail!, 'text/html;charset=UTF-8');
    if (c.parser === 'divli' && /\.html$/.test(path)) return respond(200, this.fx.zrlyyy_detail!, 'text/html;charset=UTF-8');
    return null;
  }
}
