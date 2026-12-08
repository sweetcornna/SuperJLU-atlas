// FakeApp：按 packages/core/src/api.ts 完整实现的内存版 SuperJLU，供前端开发、截图与 e2e。
// 不联网、不读写真实存储；登录流程可模拟图形码重试、微信码错误、网络错误等各步骤。
// 导出与真实核心同名的 createSuperJLU，构建时 '#core' 可在两者之间切换。
import type {
  AppState, CourseSlot, Exam, Grade, GpaRuleId, GpaRuleInfo, GradeTotals, HostBridge, LoginStep, ModuleId, ModuleStatus, NoticeDetail,
  NoticeItem, NoticeSource, OverlayOp, Prefs, Room, Scheme, Session, Subscription, SuperJLU, UserError, WidgetSnapshot, Adjustment,
} from '../types.ts';
import { createStore } from './store.ts';
import * as D from './data.ts';
import { addDays, diffDays, dayMs, shDate, shIso, weekdayOf, hm, isoMs } from '../app/time.ts';
import { COURSE_KEYS, widgetStrings, widgetTheme } from '../tokens.ts';

export type FakeSeed = 'student' | 'demo' | 'empty' | 'loading' | 'error' | 'noterm';
export interface FakeOptions { now?: () => Date; simulatorBase?: string; seed?: FakeSeed; latency?: number }

const MODULES: ModuleId[] = ['schedule', 'grades', 'exams', 'calendar', 'periods', 'officialGpa', 'completion', 'plan', 'adjustments', 'notices'];
const DEFAULT_PREFS: Prefs = {
  theme: 'system', route: 'direct', gpaRule: 'auto', cohort: 2024, defaultScheme: 'comprehensive', applyAdjustments: true,
  classReminderMinutes: 15, lockscreenNextClass: false, roomFavorites: [], noticeChannels: ['oa', 'college:cs'], updateChannel: 'stable',
};
const err = (code: UserError['code'], message: string): UserError => ({ code, message });

function slotsFrom(rows: typeof D.SCHOOL_ROWS, source: 'school' | 'user', prefix: string, colors: Map<string, string>): CourseSlot[] {
  return rows.map(([name, teacher, place, wd, a, b, weeks], i) => {
    if (!colors.has(name)) colors.set(name, COURSE_KEYS[colors.size % COURSE_KEYS.length]!);
    return { id: prefix + i, name, teacher, place, weekday: wd as CourseSlot['weekday'], periods: [a, b], weeks: [...weeks], color: colors.get(name)!, source };
  });
}

function gradeOf(term: string, name: string, credit: number, scoreText: string, nature: string, reported: number | null, i: number): Grade {
  const LEVEL: Record<string, number> = { 优秀: 95, 良好: 85, 中等: 75, 及格: 65, 不及格: 55 };
  const passFail = scoreText === '通过' || scoreText === '不通过';
  const score = passFail ? null : /^\d+(\.\d+)?$/.test(scoreText) ? +scoreText : LEVEL[scoreText] ?? null;
  const sport = /^(体育|军事)/.test(name), english = /英语/.test(name);
  return {
    key: JSON.stringify([term, name, nature, i]), legacyKey: term + '|' + name, term, name, nature, category: nature === '必修' ? '专业教育' : '通识教育',
    credit, scoreText, score, reportedPoint: reported, passFail, retake: null,
    builtin: { postgraduate: nature === '必修' && !sport && !/军事/.test(name), scholarship: nature === '必修' && !sport && !english, comprehensive: credit > 0 && !passFail },
  };
}
function point2016(g: Grade): number | null {
  if (g.passFail || g.score === null) return null;
  const LV: Record<string, number> = { 优秀: 4.0, 良好: 3.7, 中等: 2.7, 及格: 1.3, 不及格: 0 };
  if (g.scoreText in LV) return LV[g.scoreText]!;
  const s = g.score;
  return s >= 90 ? 4 : s >= 60 ? Math.round((1 + (s - 60) * 0.1) * 10) / 10 : 0;
}

export function createSuperJLU(host: HostBridge, opts: FakeOptions = {}): SuperJLU {
  const now = opts.now ?? (() => new Date());
  const seed: FakeSeed = opts.seed ?? 'student';
  const latency = opts.latency ?? 450;
  const wait = (ms = latency) => (ms === Infinity ? new Promise<never>(() => {}) : new Promise<void>(r => setTimeout(r, ms)));
  const colors = new Map<string, string>();
  const schoolSlots = slotsFrom(D.SCHOOL_ROWS, 'school', 's', colors);
  let overlayLog: OverlayOp[] = [];
  let history: CourseSlot[][] = [];
  let hidden = new Map<string, Set<number> | 'all'>();
  let loginAttempts = 0;
  const readIds = new Set<string>();

  const syncOk = (at: string | null): Record<ModuleId, ModuleStatus> => Object.fromEntries(MODULES.map(m => [m, { status: at ? 'ok' : 'idle', at }])) as Record<ModuleId, ModuleStatus>;
  const has = seed === 'student' || seed === 'demo' || seed === 'error' || seed === 'noterm';
  const syncedAt = '2026-10-27T07:42:00';
  const initial: AppState = {
    ready: false, demo: seed === 'demo',
    account: seed === 'empty' ? null : { username: 'zhangsan2124', studentId: '21240101', name: '张三' },
    savedAccounts: seed === 'empty' ? [] : ['zhangsan2124'],
    session: { jwxt: seed === 'empty' ? 'none' : seed === 'error' ? 'expired' : 'ok', vpn: 'none', checkedAt: seed === 'empty' ? null : syncedAt },
    login: { step: 'idle' }, vpnLogin: { step: 'idle' },
    network: { online: true, campus: false, lastCheck: null },
    prefs: { ...DEFAULT_PREFS },
    calendar: has ? (seed === 'noterm' ? { ...D.TERM, termStart: null, source: 'default' } : D.TERM) : null,
    periods: D.PERIODS,
    slots: has ? [...schoolSlots, ...slotsFrom(D.USER_ROWS, 'user', 'u', colors)] : [],
    adjustments: [], grades: has ? D.GRADE_ROWS.map((r, i) => gradeOf(...r, i)) : [], gradeSource: 'school',
    schemes: [
      { id: 'postgraduate', name: '保研加权', base: 'postgraduate', overrides: {}, builtin: true },
      { id: 'scholarship', name: '奖学金加权', base: 'scholarship', overrides: {}, builtin: true },
      { id: 'comprehensive', name: '所有课程', base: 'comprehensive', overrides: {}, builtin: true },
    ],
    exams: [], officialGpa: has ? D.OFFICIAL_GPA : null,
    completion: has ? { plan: '计算机科学与技术（示例）', totalRequired: 165, totalEarned: 51, groups: D.COMPLETION_GROUPS, fetchedAt: syncedAt } : null,
    notices: [], subscriptions: has ? [{ id: 'sub1', keyword: '推免', sources: 'all', createdAt: '2026-09-10T12:00:00' }] : [],
    sync: has ? syncOk(syncedAt) : syncOk(null), update: null,
  };
  if (seed === 'error') initial.sync = { ...initial.sync, schedule: { status: 'error', at: syncedAt, error: err('session-expired', '登录已过期，显示的是上次同步的课表') } };
  if (seed === 'loading') initial.sync = Object.fromEntries(MODULES.map(m => [m, { status: 'running', at: null }])) as AppState['sync'];
  const state = createStore(initial);
  const set = (patch: Partial<AppState>) => state.update(s => ({ ...s, ...patch }));
  const nowIso = () => shIso(now());

  // ---------- 课表计算 ----------
  const cal = () => state.get().calendar;
  const termStart = () => cal()?.termStart ?? null;
  const weekCount = () => cal()?.weeks ?? 16;
  const visibleSlots = () => state.get().slots;
  function rawSessions(n: number): Session[] {
    const ts = termStart();
    if (!ts || n < 1) return [];
    const out: Session[] = [];
    const P = state.get().periods;
    for (const s of visibleSlots()) {
      if (!s.weeks.includes(n)) continue;
      const date = addDays(ts, (n - 1) * 7 + s.weekday - 1);
      const p0 = P.find(p => p.n === s.periods[0]), p1 = P.find(p => p.n === s.periods[1]);
      out.push({ slotId: s.id, date, start: date + 'T' + (p0?.start ?? '00:00') + ':00', end: date + 'T' + (p1?.end ?? '00:00') + ':00', week: n, name: s.name, place: s.place, teacher: s.teacher, periods: [...s.periods], color: s.color });
    }
    return out;
  }
  function week(n: number): Session[] {
    let list = rawSessions(n);
    if (state.get().prefs.applyAdjustments && termStart()) {
      list = list.map(s => {
        if (D.HOLIDAYS[s.date]) return { ...s, adjusted: { kind: 'cancelled' as const, detail: D.HOLIDAYS[s.date]! } };
        const c = D.CANCELS.find(c => c.name === s.name && c.week === n && weekdayOf(s.date) === c.weekday);
        if (c) return { ...s, adjusted: { kind: 'cancelled' as const, detail: c.detail } };
        const m = D.MOVES.find(m => m.name === s.name && m.week === n && weekdayOf(s.date) === m.from[0] && s.periods[0] === m.from[1]);
        if (m) return { ...s, adjusted: { kind: 'cancelled' as const, detail: '已调走：' + m.detail } };
        return s;
      });
      for (const m of D.MOVES) {
        if (m.week !== n) continue;
        const orig = list.find(s => s.name === m.name && s.adjusted?.detail.startsWith('已调走'));
        if (!orig) continue;
        const date = addDays(termStart()!, (n - 1) * 7 + m.to[0] - 1), P = state.get().periods;
        list.push({ ...orig, date, periods: [m.to[1], m.to[2]], start: date + 'T' + P[m.to[1] - 1]!.start + ':00', end: date + 'T' + P[m.to[2] - 1]!.end + ':00', place: m.place ?? orig.place, adjusted: { kind: 'moved', detail: m.detail } });
      }
    }
    return list.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.name.localeCompare(b.name)));
  }
  const weekOf = (date: string) => { const ts = termStart(); return ts ? Math.floor(diffDays(date, ts) / 7) + 1 : 0; };
  const currentWeek = () => { const ts = termStart(); if (!ts) return null; const w = weekOf(shDate(now())); return w >= 1 && w <= weekCount() ? w : null; };
  function next(at?: string): Session | null {
    const t = at ? isoMs(at) : now().getTime();
    const ts = termStart();
    if (!ts) return null;
    const start = Math.max(1, weekOf(shDate(new Date(t))));
    for (let w = start; w <= weekCount(); w++) {
      const hit = week(w).filter(s => s.adjusted?.kind !== 'cancelled' && isoMs(s.end) > t);
      if (hit.length) return hit[0]!;
    }
    return null;
  }
  const adjustmentsList = (): Adjustment[] => [
    ...D.MOVES.map((m, i) => ({ id: 'adj-m' + i, kind: 'moved' as const, course: m.name, detail: m.detail })),
    ...D.CANCELS.map((c, i) => ({ id: 'adj-c' + i, kind: 'cancelled' as const, course: c.name, detail: c.detail })),
  ];

  // ---------- 课表修改（overlay） ----------
  async function overlay(op: OverlayOp) {
    const slots = state.get().slots;
    if (op.op === 'undo') {
      const prev = history.pop();
      if (!prev) throw err('internal', '没有可撤销的修改');
      overlayLog = overlayLog.slice(0, -1);
      set({ slots: prev });
    } else if (op.op === 'reset') {
      history.push(slots);
      overlayLog = [];
      hidden = new Map();
      set({ slots: [...schoolSlots] });
    } else {
      history.push(slots);
      overlayLog = [...overlayLog, op];
      if (op.op === 'add') {
        const id = 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        const name = op.slot.name.trim();
        if (!name) throw err('parse', '请填写课程名');
        if (!colors.has(name)) colors.set(name, COURSE_KEYS[colors.size % COURSE_KEYS.length]!);
        set({ slots: [...slots, { ...op.slot, name, id, source: 'user', color: op.slot.color ?? colors.get(name)! }] });
      } else if (op.op === 'edit') {
        set({ slots: slots.map(s => (s.id === op.id ? { ...s, ...op.patch } : s)) });
      } else if (op.op === 'hide') {
        const weeks = op.weeks;
        set({ slots: slots.flatMap(s => {
          if (s.id !== op.id) return [s];
          if (!weeks) return [];
          const left = s.weeks.filter(w => !weeks.includes(w));
          return left.length ? [{ ...s, weeks: left }] : [];
        }) });
      }
    }
    await host.widget.publish(buildSnapshot()).catch(() => {});
  }

  function buildSnapshot(): WidgetSnapshot {
    const today = shDate(now()), end = addDays(today, 14);
    const sessions: WidgetSnapshot['sessions'] = [];
    const w0 = Math.max(1, weekOf(today));
    for (let w = w0; w <= Math.min(weekCount(), w0 + 2); w++) for (const s of week(w)) {
      if (s.date < today || s.date >= end || s.adjusted?.kind === 'cancelled') continue;
      sessions.push({ start: s.start, end: s.end, title: s.name, place: s.place, teacher: s.teacher, periods: s.periods, color: s.color, week: s.week });
    }
    return {
      v: 2, generatedAt: nowIso(), timezone: 'Asia/Shanghai', termStart: termStart(), sessions,
      exams: state.get().exams.filter(e => e.date && e.start && e.end && e.status !== 'finished').map(e => ({ start: e.date + 'T' + e.start, end: e.date + 'T' + e.end, title: e.name, place: e.place })),
      theme: widgetTheme, strings: widgetStrings,
    };
  }

  // ---------- 成绩 ----------
  const RULES: GpaRuleInfo[] = [
    { id: 'jlu-2016', label: '吉大 2016 版', summary: '百分制 60 分 1.0、每分 +0.1、90 分以上 4.0；等级制 优 4.0 / 良 3.7 / 中 2.7 / 及格 1.3', cohorts: { to: 2024 }, verified: false },
    { id: 'jlu-new', label: '新版（待官方细则）', summary: '待官方细则', cohorts: { from: 2025 }, verified: false },
    { id: 'reported', label: '教务单科绩点', summary: '优先用教务给出的单科绩点，缺失时按年级规则估算', cohorts: null, verified: true },
  ];
  const effectiveRule = (): GpaRuleId => { const p = state.get().prefs; return p.gpaRule !== 'auto' ? p.gpaRule : (p.cohort ?? 2024) >= 2025 ? 'jlu-new' : 'jlu-2016'; };
  const pointOf = (g: Grade, rule: GpaRuleId) => (rule === 'reported' ? g.reportedPoint ?? point2016(g) : point2016(g));
  function compute(o: { scheme: string; rule?: GpaRuleId; terms?: string[] }): GradeTotals {
    const st = state.get(), rule = o.rule ?? effectiveRule();
    const sch = st.schemes.find(s => s.id === o.scheme) ?? st.schemes[2]!;
    const excluded: GradeTotals['excluded'] = [];
    let credits = 0, ws = 0, wp = 0, wpc = 0, courses = 0, est = 0;
    for (const g of st.grades) {
      if (o.terms && !o.terms.includes(g.term)) continue;
      const sel = g.key in sch.overrides ? sch.overrides[g.key]! : sch.base ? g.builtin[sch.base] : true;
      if (!sel) { excluded.push({ key: g.key, reason: 'not-selected' }); continue; }
      if (g.passFail) { excluded.push({ key: g.key, reason: 'pass-fail' }); continue; }
      if (!(g.credit > 0)) { excluded.push({ key: g.key, reason: 'zero-credit' }); continue; }
      if (g.score === null) { excluded.push({ key: g.key, reason: 'unparseable' }); continue; }
      courses++; credits += g.credit; ws += g.score * g.credit;
      const p = pointOf(g, rule);
      if (p !== null) { wp += p * g.credit; wpc += g.credit; if (rule !== 'reported' || g.reportedPoint === null) est++; }
    }
    return { rule, scheme: sch.id, terms: o.terms ?? 'all', credits, courses, weightedScore: credits ? Math.round((ws / credits) * 100) / 100 : null, gpa: wpc ? Math.round((wp / wpc) * 1000) / 1000 : null, excluded, estimatedPoints: est, warnings: rule === 'jlu-new' ? ['新版绩点规则未核实'] : [] };
  }

  // ---------- 通知 ----------
  const notices = (): NoticeItem[] => D.NOTICE_ROWS.map(([source, title, dept, at, pinned], i) => ({
    id: 'n' + i, source, title, dept, publishedAt: at, pinned, url: 'https://oa.example.invalid/notice/' + i, read: readIds.has('n' + i),
    matched: /推免/.test(title) ? ['推免'] : [],
  }));
  const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';

  // ---------- 登录 ----------
  function loginFlow(key: 'login' | 'vpnLogin') {
    let user = '', cancelled = false;
    const step = (s: LoginStep) => { if (!cancelled) set({ [key]: s } as Partial<AppState>); return s; };
    return {
      async start(username: string, password: string, _remember: boolean): Promise<LoginStep> {
        cancelled = false; user = username.trim(); loginAttempts = 0;
        step({ step: 'submitting' });
        await wait();
        if (!user || !password) return step({ step: 'error', error: err('wrong-password', '请输入账号和密码') });
        if (password === 'wrong') return step({ step: 'error', error: err('wrong-password', '账号或密码错误，请重新输入') });
        if (user === 'offline') return step({ step: 'error', error: err('offline', '连不上统一身份认证，请检查网络或切换到 WebVPN') });
        if (user === 'vpn') return step({ step: 'error', error: err('need-vpn', '校外网络无法直连教务，请改用 WebVPN 登录') });
        return step({ step: 'need-second-factor' });
      },
      async sendCode(): Promise<LoginStep> {
        step({ step: 'sending-code' });
        await wait();
        loginAttempts++;
        if (user.includes('captcha') && loginAttempts < 2) return step({ step: 'need-second-factor', retry: true, error: '图形验证码识别失败，请重新发送' });
        return step({ step: 'code-sent' });
      },
      async verify(code: string): Promise<LoginStep> {
        step({ step: 'verifying' });
        await wait();
        if (!/^\d{6}$/.test(code) || code === '000000') return step({ step: 'code-sent', error: '验证码不正确，请到「智慧吉大」查看最新的统一身份认证消息' });
        if (key === 'login') set({ account: { username: user, studentId: '21240101', name: '张三' }, savedAccounts: [...new Set([...state.get().savedAccounts, user])], session: { ...state.get().session, jwxt: 'ok', checkedAt: nowIso() } });
        else set({ session: { ...state.get().session, vpn: 'ok' } });
        const r = step({ step: 'success', username: user });
        if (key === 'login') void app.sync.all();
        return r;
      },
      cancel() { cancelled = true; set({ [key]: { step: 'idle' } } as Partial<AppState>); },
    };
  }
  const login = loginFlow('login'), vpn = loginFlow('vpnLogin');

  // ---------- 同步 ----------
  async function syncModule(m: ModuleId): Promise<ModuleStatus> {
    set({ sync: { ...state.get().sync, [m]: { status: 'running', at: state.get().sync[m].at } } });
    await wait(latency * (1 + MODULES.indexOf(m) * 0.15));
    if (!state.get().account) {
      const st: ModuleStatus = { status: 'error', at: null, error: err('session-expired', '请先登录') };
      set({ sync: { ...state.get().sync, [m]: st } });
      return st;
    }
    const patch: Partial<AppState> = {};
    if (m === 'schedule' && !state.get().slots.length) patch.slots = [...schoolSlots, ...slotsFrom(D.USER_ROWS, 'user', 'u', colors)];
    if (m === 'calendar' && !state.get().calendar) patch.calendar = D.TERM;
    if (m === 'grades' && !state.get().grades.length) patch.grades = D.GRADE_ROWS.map((r, i) => gradeOf(...r, i));
    if (m === 'exams') patch.exams = examsNow();
    if (m === 'adjustments') patch.adjustments = adjustmentsList();
    if (m === 'notices') patch.notices = notices();
    if (m === 'officialGpa') patch.officialGpa = D.OFFICIAL_GPA;
    const st: ModuleStatus = { status: 'ok', at: nowIso() };
    set({ ...patch, sync: { ...state.get().sync, [m]: st } });
    return st;
  }
  const examsNow = (): Exam[] => D.EXAM_ROWS.map(([name, s, e, place, seat, kind], i) => {
    const date = s ? s.slice(0, 10) : null, start = s ? s.slice(11, 16) : null, end = e ? e.slice(11, 16) : null;
    return { id: 'e' + i, name, date, start, end, place, ...(seat ? { seat } : {}), kind, status: D.EXAM_STATUS({ date, start, end }, nowIso()) };
  });

  const app: SuperJLU = {
    state,
    async init() {
      const theme = await host.prefs.get('theme').catch(() => null);
      const patch: Partial<AppState> = { ready: true };
      if (theme === 'light' || theme === 'dark' || theme === 'system') patch.prefs = { ...state.get().prefs, theme };
      if (has) { patch.exams = examsNow(); patch.notices = notices(); patch.adjustments = adjustmentsList(); }
      set(patch);
      if (seed === 'loading') void app.sync.all();
    },
    auth: {
      start: login.start, sendCode: login.sendCode, verify: login.verify, cancel: login.cancel,
      async logout(o) { set({ account: null, session: { jwxt: 'none', vpn: 'none', checkedAt: null }, ...(o?.forgetPassword ? { savedAccounts: [] } : {}) }); },
      async forgetAccount(u) { set({ savedAccounts: state.get().savedAccounts.filter(x => x !== u) }); },
      async check() { await wait(); const s = state.get().account ? 'ok' : 'none'; set({ session: { ...state.get().session, jwxt: s, checkedAt: nowIso() } }); return s; },
    },
    vpn: { start: vpn.start, sendCode: vpn.sendCode, verify: vpn.verify, cancel: vpn.cancel },
    sync: {
      async all() { const out = await Promise.all(MODULES.map(m => syncModule(m).then(s => [m, s] as const))); await host.widget.publish(buildSnapshot()).catch(() => {}); return Object.fromEntries(out) as Record<ModuleId, ModuleStatus>; },
      module: syncModule,
    },
    schedule: {
      weekOf, currentWeek, week, next,
      day(date) { return week(weekOf(date)).filter(s => s.date === date); },
      overlay,
      exportOverlay() { return JSON.stringify({ format: 'superjlu-schedule-edits', version: 2, ops: overlayLog }, null, 2); },
      async importOverlay(json) {
        let ops: OverlayOp[] = [];
        try { const j = JSON.parse(json); ops = Array.isArray(j?.ops) ? j.ops : []; } catch { return { applied: 0, issues: ['这不是课表修改备份'] }; }
        let applied = 0; const issues: string[] = [];
        for (const op of ops) { try { await overlay(op); applied++; } catch (e) { issues.push((e as UserError).message ?? String(e)); } }
        return { applied, issues };
      },
      async setTermStart(date) {
        const c = state.get().calendar ?? { ...D.TERM, termStart: null };
        set({ calendar: { ...c, termStart: date, source: date ? 'user' : 'default' } });
      },
      exportIcs(o) {
        const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//SuperJLU//Atlas FakeApp//ZH', 'X-WR-TIMEZONE:Asia/Shanghai'];
        const stamp = (iso: string) => iso.replace(/[-:]/g, '').slice(0, 15);
        for (let w = 1; w <= weekCount(); w++) for (const s of week(w)) {
          if (s.adjusted?.kind === 'cancelled') continue;
          lines.push('BEGIN:VEVENT', `UID:${s.slotId}-${s.date}@superjlu`, `DTSTART;TZID=Asia/Shanghai:${stamp(s.start)}`, `DTEND;TZID=Asia/Shanghai:${stamp(s.end)}`, `SUMMARY:${s.name}`, `LOCATION:${s.place}`);
          if (o?.reminderMinutes) lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `TRIGGER:-PT${o.reminderMinutes}M`, 'END:VALARM');
          lines.push('END:VEVENT');
        }
        lines.push('END:VCALENDAR');
        return lines.join('\r\n');
      },
    },
    grades: {
      rules: () => RULES, effectiveRule, compute, pointOf,
      async saveScheme(s) {
        const id = 'custom-' + (state.get().schemes.length + 1);
        const sel = new Set(s.selected);
        const overrides: Record<string, boolean> = {};
        for (const g of state.get().grades) { const base = s.base ? g.builtin[s.base] : true; if (base !== sel.has(g.key)) overrides[g.key] = sel.has(g.key); }
        const scheme: Scheme = { id, name: s.name, base: s.base, overrides, builtin: false };
        set({ schemes: [...state.get().schemes, scheme] });
        return scheme;
      },
      async deleteScheme(id) { set({ schemes: state.get().schemes.filter(s => s.id !== id || s.builtin) }); },
      async importFile(name, b64) {
        await wait();
        if (b64.length > 7_000_000) throw err('parse', '成绩单超过 5 MB');
        if (!/\.(csv|xlsx|xls)$/i.test(name)) throw err('parse', '请选择 .xlsx、.xls 或 .csv 成绩单');
        set({ gradeSource: 'import', importedFile: name });
        return { count: state.get().grades.length, notes: ['FakeApp：沿用演示成绩'] };
      },
      async useSource(s) { set({ gradeSource: s }); },
    },
    rooms: {
      async meta() { await wait(latency / 2); return D.ROOM_META; },
      async query(q) {
        await wait();
        const bs = D.ROOM_META.buildings.filter(b => b.campusId === q.campusId && (!q.buildingIds?.length || q.buildingIds.includes(b.id)));
        const rooms: Room[] = [];
        bs.forEach((b, bi) => { for (let f = 1; f <= 4; f++) for (let r = 1; r <= 3; r++) { const seats = 40 + ((f * 7 + r * 13 + bi * 5) % 6) * 20; if (q.minSeats && seats < q.minSeats) continue; if ((f + r + bi + q.periods[0]) % 3 === 0) continue; rooms.push({ id: `${b.id}-${f}0${r}`, name: `${b.name}${f}0${r}`, building: b.name, campusId: b.campusId, seats, type: f === 4 ? '机房' : '多媒体教室', freeUntilPeriod: Math.min(11, q.periods[1] + ((f + r) % 4)) }); } });
        return rooms;
      },
      async day(date, buildingId) {
        await wait();
        return Array.from({ length: 12 }, (_, i) => ({ roomId: `${buildingId}-${1 + (i % 4)}0${1 + (i % 3)}`, busy: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].filter(p => (p + i + dayMs(date) / 86400000) % 3 === 0) }));
      },
    },
    notices: {
      async refresh() { await wait(); set({ notices: notices(), sync: { ...state.get().sync, notices: { status: 'ok', at: nowIso() } } }); },
      search(q) { const k = q.trim(); return state.get().notices.filter(n => !k || n.title.includes(k) || n.dept.includes(k)); },
      async detail(id): Promise<NoticeDetail> {
        await wait(latency / 2);
        const n = state.get().notices.find(x => x.id === id) ?? notices().find(x => x.id === id);
        if (!n) throw err('internal', '找不到这条通知');
        const html = `<h2>${n.title}</h2><p>各学院、各单位：</p><p>现将有关事项通知如下。本条为演示数据，正文由核心清洗为白名单 HTML 后在沙箱 iframe 中显示。</p><p><img src="https://oa.example.invalid/img/1.png" alt="示意图"></p><ol><li>时间安排见附件。</li><li>如有疑问请联系${n.dept}。</li></ol><p><a href="https://oa.example.invalid/notice/${id}">查看原文</a></p>`;
        return { ...n, html, text: n.title, attachments: [{ name: '附件1：安排表.xlsx', url: 'https://oa.example.invalid/att/1' }], images: [{ id: id + '-img1', url: 'https://oa.example.invalid/img/1.png' }] };
      },
      async image() { await wait(latency / 3); return { mime: 'image/png', data: PIXEL }; },
      markRead(id) { readIds.add(id); set({ notices: state.get().notices.map(n => (n.id === id ? { ...n, read: true } : n)) }); },
      async subscribe(keyword, sources = 'all') { const s: Subscription = { id: 'sub' + Date.now(), keyword, sources, createdAt: nowIso() }; set({ subscriptions: [...state.get().subscriptions, s] }); return s; },
      async unsubscribe(id) { set({ subscriptions: state.get().subscriptions.filter(s => s.id !== id) }); },
      channels: () => [{ id: 'oa' as NoticeSource, name: '校内通知（OA）', group: '学校' }, { id: 'college:cs' as NoticeSource, name: '计算机科学与技术学院', group: '学院' }, { id: 'college:math' as NoticeSource, name: '数学学院', group: '学院' }],
    },
    academic: {
      async recalculate() { await wait(); return { jobId: 'job1' }; },
      async job() { await wait(latency / 2); return { state: 'done', progress: 1, message: '教务已重新计算' }; },
    },
    campus: { links: () => D.CAMPUS_LINKS, async jump(id) { const l = D.CAMPUS_LINKS.find(x => x.id === id); if (!l) throw err('internal', '未知入口'); return { url: l.url, viaVpn: false }; } },
    network: {
      async check() { await wait(); return { items: [{ name: '统一身份认证（演示）', ok: true, ms: 38, detail: 'FakeApp 不联网' }, { name: '本科教务（演示）', ok: false, ms: null, detail: '校外网络需 WebVPN' }] }; },
      async setRoute(r) { set({ prefs: { ...state.get().prefs, route: r } }); },
    },
    settings: {
      async set(k, v) {
        set({ prefs: { ...state.get().prefs, [k]: v } });
        if (k === 'theme') await host.prefs.set('theme', v).catch(() => {});
      },
    },
    demo: { async enter() { set({ demo: true, calendar: D.TERM, slots: [...schoolSlots, ...slotsFrom(D.USER_ROWS, 'user', 'u', colors)], grades: D.GRADE_ROWS.map((r, i) => gradeOf(...r, i)), exams: examsNow(), notices: notices(), sync: syncOk(nowIso()) }); }, async exit() { set({ demo: false, slots: [], grades: [], exams: [], notices: [], calendar: null, sync: syncOk(null) }); } },
    update: { async check() { await wait(); return null; } },
    widgets: { async publish() { await host.widget.publish(buildSnapshot()); } },
    mcp: {
      async handle(message) {
        const m = message as { id?: unknown; method?: string; params?: { name?: string } };
        const ok = (result: unknown) => ({ jsonrpc: '2.0', id: m.id ?? null, result });
        if (m.method === 'initialize') return ok({ protocolVersion: '2025-06-18', serverInfo: { name: 'superjlu-fake', version: '0' }, capabilities: { tools: {} } });
        if (m.method === 'tools/list') return ok({ tools: [{ name: 'schedule_today', description: '今天的课', inputSchema: { type: 'object', properties: {} } }] });
        if (m.method === 'tools/call' && m.params?.name === 'schedule_today') return ok({ content: [{ type: 'text', text: app.schedule.day(shDate(now())).map(s => `${hm(s.start)} ${s.name} ${s.place}`).join('\n') || '今天没有课' }] });
        return { jsonrpc: '2.0', id: m.id ?? null, error: { code: -32601, message: 'Method not found' } };
      },
    },
    cli: {
      async run(argv, io) {
        if (argv[0] === 'today') { for (const s of app.schedule.day(shDate(now()))) io.out(`${hm(s.start)}-${hm(s.end)} ${s.name} ${s.place}\n`); return 0; }
        io.out('用法：superjlu today\n');
        return argv.length ? 2 : 0;
      },
    },
  };
  return app;
}
