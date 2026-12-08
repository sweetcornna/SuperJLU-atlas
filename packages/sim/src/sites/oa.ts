// 学校 OA（oa.jlu.edu.cn/defaultroot，万户 ezOFFICE，公开只读）：栏目页、列表（分页 + searchId 跨栏目搜索）、详情、附件、图片。
// 两条真实详情页 fixture（tests/fixtures/oa/detail_*.html）原样返回；其余为合成页面，结构与真实页一致。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { html, respond, redirect, esc, type SimRequest, type SimResponse } from '../http.ts';
import { oaAttachDecode } from '../codec.ts';
import type { SimState } from '../state.ts';
import type { Notice } from '../world.ts';

const BASE = '/defaultroot';
const PNG_1x1 = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360f8cfc0f01f0005000201e2a5e1d40000000049454e44ae426082', 'hex');

export class OaSite {
  hosts = ['oa.jlu.edu.cn'];
  private notices: Notice[];
  private real = new Map<string, Buffer>();
  private st: SimState;
  constructor(st: SimState, fixtures: string) {
    this.st = st;
    this.notices = st.world.notices.slice();
    for (const id of ['71711774', '71736581']) {
      const buf = readFileSync(join(fixtures, `oa/detail_${id}.html`));
      this.real.set(id, buf);
      const title = /class="content_t"[^>]*>([^<]+)/.exec(buf.toString('utf8'))?.[1]?.trim() ?? '真实通知';
      const time = /class="content_time"[^>]*>(\d{4})年(\d{2})月(\d{2})日/.exec(buf.toString('utf8'));
      // 替换列表里第 5、6 条（非置顶）为真实 fixture 的标题与 id
      const slot = id === '71711774' ? 4 : 5;
      this.notices[slot] = { ...this.notices[slot]!, id, title, time: time ? `${time[1]}-${time[2]}-${time[3]}` : this.notices[slot]!.time, attachments: [], images: 0 };
    }
  }
  handle(req: SimRequest): SimResponse | null {
    const p = req.path;
    if (p === '/' || p === BASE || p === BASE + '/') return html('<!DOCTYPE html><html><head><meta charset="UTF-8"><title>吉林大学 OA</title></head><body><a href="/defaultroot/login.jsp?access=oa">校内门户</a></body></html>');
    if (p === BASE + '/login.jsp') return html(`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>吉林大学校内门户</title><script src="/defaultroot/js/jldx_left.js"></script></head><body>
${this.st.world.oaChannels.map(c => `<a href="/defaultroot/PortalInformation!jldxList.action?channelId=${c.id}">${c.name}</a>`).join('\n')}
<form><input type="text" name="userName"/></form></body></html>`);
    if (p === BASE + '/js/jldx_left.js') return respond(200, this.st.world.oaChannels.map(c => `addChannel("${c.id}","${c.name}");`).join('\n'), 'application/javascript;charset=UTF-8');
    if (p === BASE + '/PortalInformation!jldxList.action') return this.list(req);
    if (p === BASE + '/PortalInformation!getInformation.action') return this.detail(req);
    if (p === BASE + '/rd/download/attachdownload.jsp') {
      const d = oaAttachDecode(req.query.get('res') ?? '');
      if (!d) return html('<html><body>文件不存在</body></html>', 404);
      const body = Buffer.concat([Buffer.from('%PDF-1.4\n% SuperJLU simulator attachment\n'), Buffer.from(`${d.title} (${d.infoId})\n`), Buffer.alloc(2048, 0x20), Buffer.from('\n%%EOF\n')]);
      return respond(200, body, 'application/octet-stream', [['content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(d.title)}`]]);
    }
    if (p.startsWith(BASE + '/upload/') || p.startsWith(BASE + '/rd/') || p.startsWith(BASE + '/images/')) return respond(200, PNG_1x1, 'image/png');
    return null;
  }
  private list(req: SimRequest): SimResponse {
    const kw = req.query.get('searchId') ?? '';
    const ch = req.query.get('channelId') ?? '';
    let items = this.notices;
    if (kw && !ch) items = items.filter(n => n.title.includes(kw) || n.dept.includes(kw));
    else if (ch) items = items.filter(n => n.channel === ch);
    const size = this.st.opts.oaPageSize, pages = Math.max(1, Math.ceil(items.length / size));
    const n = Math.min(pages, Math.max(1, Number(req.query.get('startPage')) || 1));
    const rows = items.slice((n - 1) * size, n * size).map(it => `<DIV class="li rel"><I></I>
  <A class="font14" href="PortalInformation!getInformation.action?id=${it.id}&channelId=${it.channel}">${it.pinned ? "<font class='red'>[置顶]</font>" : ''}${esc(it.title)}</A>
  <A class="column" href="/defaultroot/PortalInformation!jldxList.action?channelId=${it.channel}&orgname=${esc(it.dept)}">${esc(it.dept)}</A>
  <SPAN class="time" style='color:gray'>${it.time}</SPAN>
</DIV>`).join('\n');
    const q = (k: number) => `PortalInformation!jldxList.action?${ch ? 'channelId=' + ch + '&' : ''}${kw ? 'searchId=' + encodeURIComponent(kw) + '&' : ''}startPage=${k}`;
    const pager = Array.from({ length: Math.min(pages, 10) }, (_, i) => `<a href="${q(i + 1)}">${i + 1}</a>`).join(' ');
    return html(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>校内通知</title></head><body>
<div class="channel"><a href="/defaultroot/PortalInformation!jldxList.action?channelId=179577">校内通知</a></div>
<div id="itemContainer">${rows}</div><div class="page">共 ${pages} 页 ${pager}</div></body></html>`);
  }
  private detail(req: SimRequest): SimResponse {
    const id = req.query.get('id') ?? '';
    const real = this.real.get(id);
    if (real) return respond(200, real, 'text/html;charset=UTF-8');
    const it = this.notices.find(n => n.id === id);
    if (!it) return html('<html><body>信息不存在或已删除</body></html>', 200);
    const imgs = Array.from({ length: it.images }, (_, k) => `<p style="text-align:center"><img src="/defaultroot/upload/information/${it.id}_${k + 1}.png" alt=""/></p>`).join('');
    const atts = it.attachments.map(a => `<span id="${a.saveName}" title="${esc(a.title)}" onclick="downloadthis(this)" style="cursor:pointer">${esc(a.title)}</span><br/>`).join('\n');
    return html(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(it.title)}</title>
<script>var informationId = '${it.id}';</script></head><body><div class="main">
<div class="content_t" style="width:625px">${esc(it.title)}</div>
<div class="content_time" style="width:625px">${it.time.replace(/&nbsp;/g, ' ')}&nbsp;&nbsp;${esc(it.dept)}</div>
<div class="content_font">${it.body}${imgs}</div>
${atts ? `<div class="fujian">附件：<br/>${atts}</div>` : ''}
</div></body></html>`);
  }
}
void redirect;
