// 本科教务 iedu.jlu.edu.cn（金智 EMAP）：CAS 票据回调建会话、进入应用发 _WEU、modules/*.do 数据接口、元数据与字典、学业重算。
// 路由按原始路径匹配：modules*cjcx 与 modules%2Acjcx 是两个不同的键（v1 两种都会试）。
import { html, json, redirect, cookie, respond, type SimRequest, type SimResponse } from '../http.ts';
import type { SimState, IeduSession } from '../state.ts';
import type { CasSite } from './cas.ts';
import type { Row } from '../world.ts';
import { rng } from '../rng.ts';

const BASE = 'https://iedu.jlu.edu.cn';
const PORTAL = '/jwapp/sys/emaphome/portal/index.do';
const CAMPUS_DICT = '/jwapp/code/83a986fc-e677-400e-99a4-c7bb39c2ca35.do';
const BUILDING_DICT = '/jwapp/code/82101c45-a7d3-414d-988b-24744db9f5ea.do';
const TYPE_DICT = '/jwapp/code/5c3a6b1e-0f1d-4a7e-9b8e-jaslx000001.do';

function page(rows: Row[], f: URLSearchParams, defSize = 1000) {
  const size = Math.max(1, Number(f.get('pageSize')) || defSize), n = Math.max(1, Number(f.get('pageNumber')) || 1);
  return { totalSize: rows.length, pageSize: size, pageNumber: n, rows: rows.slice((n - 1) * size, n * size) };
}
const datas = (key: string, block: object) => ({ code: '0', datas: { [key]: block } });
function qsValue(f: URLSearchParams, name: string): string | undefined {
  const raw = f.get('querySetting'); if (!raw) return undefined;
  try { const arr = JSON.parse(raw) as { name: string; value: unknown }[]; const hit = Array.isArray(arr) ? arr.find(x => x && x.name === name) : undefined; return hit ? String(hit.value) : undefined; } catch { return undefined; }
}
function hash01(...parts: (string | number)[]): number {   // 确定性"忙/闲"
  let h = 2166136261; for (const ch of parts.join('|')) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return ((h >>> 0) % 10000) / 10000;
}

type Ep = (f: URLSearchParams, s: IeduSession, req: SimRequest) => SimResponse | object;

export class IeduSite {
  hosts = ['iedu.jlu.edu.cn'];
  private eps = new Map<string, Ep>();
  private st: SimState; private cas: CasSite;
  constructor(st: SimState, cas: CasSite) {
    this.st = st; this.cas = cas; this.register(); }

  private register() {
    const w = this.st.world, e = (p: string, fn: Ep) => this.eps.set(p, fn);
    const mine = (f: URLSearchParams) => (!f.get('XH') || f.get('XH') === w.student.XH) && (!f.get('PYFADM') || f.get('PYFADM') === w.student.PYFADM);
    // wdkb 我的课表
    e('/jwapp/sys/wdkb/modules/jshkcb/dqxnxq.do', () => datas('dqxnxq', { totalSize: 1, rows: [{ DM: w.term, MC: '2026-2027学年第一学期', XNDM: '2026-2027', XQDM: '1' }] }));
    e('/jwapp/sys/wdkb/modules/xskcb/cxxszhxqkb.do', f => datas('cxxszhxqkb', page(f.get('XNXQDM') === w.term ? w.schedule : [], f)));
    e('/jwapp/sys/wdkb/modules/xskcb/cxxljc.do', f => datas('cxxljc', { totalSize: 1, rows: f.get('XN') === w.calendar.XN && f.get('XQ') === w.calendar.XQ ? [w.calendar] : [] }));
    e('/jwapp/sys/wdkb/modules/jshkcb/jc.do', () => datas('jc', { totalSize: w.periods.length, rows: w.periods }));
    e('/jwapp/sys/wdkb/modules/xskcb/xsdkkc.do', f => datas('xsdkkc', page(f.get('XNXQDM') === w.term ? w.adjustments : [], f)));
    e('/jwapp/sys/wdkb/modules/jshkcb/dqzc.do', () => datas('dqzc', { totalSize: 1, rows: [{ ZC: Math.floor((Date.parse(w.today) - Date.parse(w.termStart)) / 6048e5) + 1 }] }));
    e('/jwapp/sys/wdkb/modules/jshkcb/cxztdkjl.do', f => datas('cxztdkjl', page([], f)));
    // cjcx 成绩
    e('/jwapp/sys/cjcx/modules/cjcx/xscjcx.do', f => datas('xscjcx', page(w.grades, f)));
    const gpa: Ep = f => datas('rxylgpacxcx', page([w.officialGpa], f, 10));
    e('/jwapp/sys/cjcx/modules*cjcx/rxylgpacx/rxylgpacxcx.do', gpa);
    e('/jwapp/sys/cjcx/modules%2Acjcx/rxylgpacx/rxylgpacxcx.do', gpa);
    const gpaMeta: Ep = () => ({ code: '0', models: [{ name: 'rxylgpacxcx', url: '/jwapp/sys/cjcx/modules/rxylgpacx/rxylgpacxcx.do', controls: [
      ['ZGCJGPA', '最高成绩GPA'], ['CJDPM', '成绩点排名'], ['XZNJ', '行政年级'], ['YXDM', '院系'], ['ZYDM', '专业'], ['BJDM', '班级'], ['XM', '姓名'], ['XH', '学号']].map(([name, caption]) => ({ name, caption, xtype: 'text' })) }] });
    e('/jwapp/sys/cjcx/modules*cjcx/rxylgpacx.do', gpaMeta);
    e('/jwapp/sys/cjcx/modules%2Acjcx/rxylgpacx.do', gpaMeta);
    // 考试
    const exams = (key: string): Ep => f => {
      let term = f.get('XNXQDM');
      if (f.get('requestParamStr')) { try { term = (JSON.parse(f.get('requestParamStr')!) as { XNXQDM?: string }).XNXQDM ?? null; } catch { term = null; } }
      return datas(key, page(term === w.term ? w.exams : [], f, 100));
    };
    e('/jwapp/sys/studentWdksapApp/WdksapController/cxxsksap.do', exams('cxxsksap'));
    e('/jwapp/sys/studentWdksapApp/modules/wdksap/wdksap.do', exams('wdksap'));
    e('/jwapp/sys/studentWdksapApp/modules/wdksap/dqxnxq.do', () => datas('dqxnxq', { totalSize: 1, rows: [{ DM: w.term }] }));
    // 培养方案 / 学业完成
    e('/jwapp/sys/xsfacx/modules/pyfacxepg/grpyfacx.do', () => datas('grpyfacx', { totalSize: 1, rows: [w.planRow] }));
    e('/jwapp/sys/xywccx/modules/xywccx/grpyfacx.do', () => datas('grpyfacx', { totalSize: 1, rows: [w.planRow] }));
    e('/jwapp/sys/xsfacx/modules/pyfacxepg/kzcx.do', f => datas('kzcx', page(qsValue(f, 'PYFADM') === w.student.PYFADM ? w.planTree : [], f, 200)));
    e('/jwapp/sys/xywccx/modules/xywccx/cxxsscfa.do', (_f, s) => datas('cxxsscfa', { totalSize: 1, rows: [{ ...w.completion, CZSJ: this.st.completionCzsj.get(s.user) ?? w.completion.CZSJ }] }));
    e('/jwapp/sys/xywccx/modules/xywccx/cxscfakz.do', f => datas('cxscfakz', page(f.get('XH') && f.get('PYFADM') && mine(f) ? w.completionGroups : [], f, 200)));
    e('/jwapp/sys/xywccx/modules/xywccx/cxxsjbxx.do', f => datas('cxxsjbxx', page([{ XH: w.student.XH, XM: w.student.XM, PYFADM: w.student.PYFADM, BYNJDM: w.student.BYNJDM }], f, 10)));
    e('/jwapp/sys/xywccx/modules/xywccx/cxscfa.do', f => datas('cxscfa', page([{ XH: w.student.XH, PYFADM: w.student.PYFADM, SCLBDM: '04', PYFAMC: w.student.PYFAMC }], f, 10)));
    e('/jwapp/sys/xywccx/modules/xywccx/cxscfakzkc.do', f => datas('cxscfakzkc', page(f.get('XH') && f.get('PYFADM') && mine(f) ? w.planCourses : [], f, 200)));
    e('/jwapp/sys/jwpubapp/modules/pyfa/kzkccx.do', f => datas('kzkccx', page(f.get('PYFADM') === w.student.PYFADM
      ? w.planCourses.map(c => ({ KCH: c.KCH, KCM: c.KCM, XF: c.XF, KZH: c.KZH, KCXZDM_DISPLAY: c.KCXZDM_DISPLAY, PYFADM: c.PYFADM })) : [], f, 500)));
    // 学业重算（唯一写操作）：bysc.do 提交，byscjd.do 轮询进度
    e('/jwapp/sys/xywccx/modules/xywccx/bysc.do', (f, s) => {
      if (!(f.get('XH') === w.student.XH && f.get('PYFADM') === w.student.PYFADM)) return { code: '-1', msg: '参数错误' };
      this.st.bysc.set(s.user, { user: s.user, started: Date.now(), total: 100, prevCzsj: this.st.completionCzsj.get(s.user) ?? String(w.completion.CZSJ) });
      return { code: '0', msg: '操作成功' };
    });
    e('/jwapp/sys/xywccx/modules/xywccx/byscjd.do', (_f, s) => {
      const job = this.st.bysc.get(s.user);
      if (!job) return datas('byscjd', { totalSize: 0, rows: [] });
      const done = Math.min(job.total, Math.floor((Date.now() - job.started) / this.st.opts.bysc.durationMs * job.total));
      if (done >= job.total) this.st.completionCzsj.set(s.user, new Date().toISOString().replace('T', ' ').slice(0, 19));
      return datas('byscjd', { totalSize: 1, rows: [{ ZS: job.total, YWCS: done }] });
    });
    // 空教室 kxjas
    e('/jwapp/sys/kxjas/modules/kxjscx/cxkxjs.do', f => datas('cxkxjs', page(this.freeRooms(f), f, 200)));
    const roomMeta: Ep = () => ({ code: '0', models: [{ name: 'cxkxjs', url: '/jwapp/sys/kxjas/modules/kxjscx/cxkxjs.do', controls: [
      { name: 'XXXQDM', caption: '学校校区', xtype: 'select', url: CAMPUS_DICT, search: true, 'search.builder': 'equal' },
      { name: 'KXRQ', caption: '空闲日期', xtype: 'date-local', search: true },
      { name: 'KSJC', caption: '开始节次', xtype: 'select', search: true },
      { name: 'JSJC', caption: '结束节次', xtype: 'select', search: true },
      { name: 'JXLDM', caption: '教学楼', xtype: 'select', url: BUILDING_DICT, search: true, 'search.builder': 'equal' },
      { name: 'JASLXDM', caption: '教室类型', xtype: 'select', url: TYPE_DICT, search: true, 'search.builder': 'equal' },
      { name: 'SKZWS', caption: '上课座位数', xtype: 'number', search: true, 'search.builder': 'moreEqual' },
      { name: 'KSZWS', caption: '考试座位数', xtype: 'number' },
      { name: 'XNXQDM', caption: '学年学期', xtype: 'select' },
      { name: 'JASDM', caption: '教室代码' }, { name: 'JASMC', caption: '教室名称' }, { name: 'KXJC', caption: '空闲节次' }, { name: 'KXSJ', caption: '空闲时间' }] }] });
    e('/jwapp/sys/kxjas/modules/kxjscx.do', roomMeta);
    const dict = (rows: { id: string; name: string; campus?: string }[]): Ep => f => {
      const parent = f.get('XXXQDM') ?? f.get('pId') ?? f.get('XQDM') ?? f.get('XXXQ');
      const list = parent ? rows.filter(r => !r.campus || r.campus === parent) : rows;
      return datas('code', { rows: list.map(r => ({ id: r.id, name: r.name, DM: r.id, MC: r.name, ...(r.campus ? { pId: r.campus } : {}) })) });
    };
    e(CAMPUS_DICT, dict(w.rooms.campuses));
    e(BUILDING_DICT, dict(w.rooms.buildings));
    e(TYPE_DICT, dict(w.rooms.types));
  }

  private freeRooms(f: URLSearchParams): Row[] {
    const w = this.st.world;
    const get = (...ks: string[]) => { for (const k of ks) { const v = f.get(k) ?? qsValue(f, k); if (v) return v; } return undefined; };
    let rp: Record<string, unknown> = {};
    if (f.get('requestParamStr')) { try { rp = JSON.parse(f.get('requestParamStr')!) as Record<string, unknown>; } catch { /* ignore */ } }
    const val = (...ks: string[]) => { for (const k of ks) { if (rp[k] !== undefined && rp[k] !== '') return String(rp[k]); } return get(...ks); };
    const campus = val('XXXQDM', 'XQDM', 'XXXQ', 'SZXQ');
    let date = val('KXRQ', 'RQ', 'CXRQ');
    const zc = val('ZC', 'SKZC', 'KXZC'), xq = val('XQ', 'XQJ', 'SKXQ');
    if (!date && zc && xq) { const d = new Date(w.termStart + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + (Number(zc.split(',')[0]) - 1) * 7 + Number(xq) - 1); date = d.toISOString().slice(0, 10); }
    date ??= w.today;
    let ks = Number(val('KSJC', 'QSJC')), js = Number(val('JSJC', 'ZZJC'));
    const jc = val('JC', 'KXJC', 'JCS');
    if ((!ks || !js) && jc) { const ns = jc.split(/[,-]/).map(Number).filter(Boolean); ks = Math.min(...ns); js = Math.max(...ns); }
    if (!ks || !js) { ks = 1; js = 2; }
    const building = val('JXLDM', 'JZWDM', 'LH'), type = val('JASLXDM', 'JSLXDM', 'JASLX');
    const minSeats = Number(f.get('SKZWS_MIN') ?? qsValue(f, 'SKZWS') ?? 0);
    const periods = w.periods.filter(p => p.XXXQ === '02');
    const time = (n: number, k: 'KSSJ' | 'JSSJ') => String(periods.find(p => Number(p.DM) === n)?.[k] ?? '');
    return w.rooms.list.filter(r => (!campus || r.XXXQDM === campus) && (!building || building.split(',').includes(String(r.JXLDM))) && (!type || r.JASLXDM === type) && Number(r.SKZWS) >= minSeats)
      .filter(r => { for (let p = ks; p <= js; p++) if (hash01(w.seed, String(r.JASDM), date!, p) < 0.45) return false; return true; })
      .map(r => ({ ...r, KXRQ: date, KXJC: `${ks}-${js}`, KXSJ: `${time(ks, 'KSSJ')}-${time(js, 'JSSJ')}`, XNXQDM: w.term }));
  }

  private session(req: SimRequest): IeduSession | null {
    const id = req.cookies['MOD_AUTH_CAS'];
    const s = id ? this.st.iedu.get(id) : undefined;
    if (!s) return null;
    if (Date.now() - s.last > this.st.opts.sessionTtlMs) { this.st.iedu.delete(id!); return null; }
    s.last = Date.now();
    return s;
  }
  private appOf(path: string): string | null { const m = /^\/jwapp\/sys\/([A-Za-z0-9_]+)/.exec(path); return m ? m[1]! : null; }

  handle(req: SimRequest): SimResponse | null {
    const url = BASE + req.target;
    const ticket = req.method === 'GET' ? req.query.get('ticket') : null;
    if (ticket) {
      const user = this.cas.consume(ticket, url);
      const clean = url.replace(/([?&])ticket=[^&]*(&?)/, (_m, a, b) => (b ? a : '')).replace(/[?&]$/, '');
      if (!user) return redirect('https://cas.jlu.edu.cn/tpass/login?service=' + encodeURIComponent(clean));
      const s: IeduSession = { id: this.st.id('MAC'), user, apps: new Set(), last: Date.now(), created: Date.now() };
      this.st.iedu.set(s.id, s);
      return redirect(clean, 302, [cookie('MOD_AUTH_CAS', s.id), cookie('JSESSIONID', this.st.id('JS'), { path: '/jwapp' })]);
    }
    const s = this.session(req);
    if (!s) {
      const app = this.appOf(req.path);
      const service = req.method === 'GET' ? url : app ? `${BASE}/jwapp/sys/${app}/*default/index.do` : BASE + PORTAL;
      return redirect('https://cas.jlu.edu.cn/tpass/login?service=' + encodeURIComponent(service));
    }
    if (req.path === '/' || req.path === '') return redirect(BASE + PORTAL);
    if (req.path === PORTAL) return html('<!DOCTYPE html><html><head><meta charset="UTF-8"><title>本科教务服务门户</title></head><body><div id="app">教务服务门户</div></body></html>');
    const m = /^\/jwapp\/sys\/([A-Za-z0-9_]+)\/\*default\/index\.do$/.exec(req.path);
    if (m && req.method === 'GET') {
      s.apps.add(m[1]!);
      return html(`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>${m[1]}</title><script src="/jwapp/sys/${m[1]}/public/js/main.js"></script></head><body><main id="${m[1]}"></main></body></html>`, 200,
        [cookie('_WEU', this.st.id('WEU', 40))]);
    }
    let path = req.path;
    const isMeta = req.query.get('*json') === '1' || req.form.get('*json') === '1';
    const ep = this.eps.get(path);
    if (!ep) return null;
    const app = this.appOf(path);
    if (app && app !== 'jwpubapp' && !s.apps.has(app) && !path.startsWith('/jwapp/code/')) return respond(403, '<html><body><h1>403 Forbidden</h1></body></html>', 'text/html;charset=UTF-8');
    if (req.method === 'GET' && !isMeta && !path.endsWith('kxjscx.do') && !path.includes('rxylgpacx.do')) return respond(405, 'Method Not Allowed', 'text/plain');
    void path;
    const out = ep(req.form.size ? req.form : req.query, s, req);
    return 'status' in (out as SimResponse) && 'body' in (out as SimResponse) ? out as SimResponse : json(out);
  }
}
export const _test = { hash01, rng };
