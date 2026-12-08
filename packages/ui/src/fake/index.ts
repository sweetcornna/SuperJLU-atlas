// FakeApp：按 packages/core/src/api.ts 完整实现的内存版 SuperJLU，供前端开发、截图与 e2e。
// 不联网、不读写真实存储；登录流程可模拟图形码重试、微信码错误、网络错误等各步骤。
// 导出与真实核心同名的 createSuperJLU，构建时 '#core' 可在两者之间切换。
import type {
  AppState, CourseSlot, Exam, Grade, GpaRuleId, GradeTotals, HostBridge, ModuleId, ModuleStatus,
  OverlayOp, Prefs, Scheme, Session, SuperJLU, UserError, WidgetSnapshot, Adjustment,
} from '../types.ts';
import { createStore } from './store.ts';
import { createPagesB } from './pages-b.ts';
import * as D from './data.ts';
import { addDays, diffDays, shDate, shIso, weekdayOf, hm, isoMs } from '../app/time.ts';
import { COURSE_KEYS, widgetStrings, widgetTheme } from '../tokens.ts';
import { builtinSchemes, computeGrades, createGradeRules, makeGrades, saveScheme as buildScheme } from '../../../core/src/grades/index.ts';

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

/** 演示成绩 → Grade（性质归类、内置方案归属、键都由核心 makeGrades 生成）。 */
function gradesFrom(rows: typeof D.GRADE_ROWS): Grade[] {
  return makeGrades(rows.map(([term, name, credit, scoreText, nature, reportedPoint, retake]) => ({ term, name, credit, scoreText, nature, reportedPoint, ...(retake ? { retake } : {}) })));
}

/**
 * 测试/截图旋钮（只在 FakeApp 里有效）：页面加载前设置 globalThis.__SJ_FAKE__（Playwright addInitScript）。
 *   grades: N      用 N 门合成成绩替换演示成绩（长列表性能）
 *   academic: 'ok' | 'unknown' | 'fail' | 'refresh-fail'   学业重算任务的结局（默认 ok；unknown = 已提交但无法确认结果；refresh-fail = 教务算完但刷新学业数据失败）
 *   exams: 'none'  已登录但教务没有考试安排；'slash' 第 3 场考试的课程名带 /（C/C++程序设计，UI4-P2-1）
 *   adjustments: 'late'   启动时还没有调课数据（AppState.adjustments 为空），同步后才生效（UI4-P3-5）
 *   crash: 'exams'   读考试名时抛异常，页面渲染失败（错误边界，UI4-P2-3）
 *   errors: { 模块: 错误码 }   启动时这些模块处于同步失败
 *   persistence: 'error' | 'pending'   AppState.persistence（写盘失败 / 待写）
 *   init: 'fail'   app.init() 拒绝（模拟本机存储无法解密），用来看启动失败页与 ui.failed
 *   offline: true  启动即离线（AppState.network.online = false）
 *   storageReset: 'key-missing' | 'corrupt'   宿主发现本机数据无法解密并已重置（契约 v1.3）：FakeApp 以空数据启动（同 seed=empty），
 *                  mock 宿主在 ui.ready 之后派发 storageReset 事件（bridge/mock.ts）；FakeApp 与核心一样收到事件后置 AppState.storageReset，
 *                  经 host.prefs('fake_storage_reset') 持久化，notices.dismissStorageReset() 清掉
 */
export interface FakeKnobs { grades?: number; academic?: 'ok' | 'unknown' | 'fail' | 'refresh-fail'; exams?: 'none' | 'slash'; adjustments?: 'late'; crash?: 'exams'; errors?: Partial<Record<ModuleId, UserError['code']>>; persistence?: 'error' | 'pending'; init?: 'fail'; offline?: true; storageReset?: 'key-missing' | 'corrupt' }
const knobs = (): FakeKnobs => ((globalThis as { __SJ_FAKE__?: FakeKnobs }).__SJ_FAKE__ ?? {});

/** FakeApp 的极简 CSV 导入（逗号分隔、UTF-8、无引号转义）：只为前端开发看导入报告；真实解析见 packages/core/src/import。 */
function fakeCsv(b64: string): { grades: Grade[]; notes: string[] } {
  const text = new TextDecoder().decode(Uint8Array.from(atob(b64), c => c.charCodeAt(0))).replace(/^\uFEFF/, '');
  const rows = text.split(/\r?\n/).map(l => l.split(',').map(c => c.trim())).filter(r => r.some(Boolean));
  const find = (h: string[], words: string[]) => h.findIndex(c => words.includes(c));
  const hi = rows.findIndex(r => find(r, ['课程名', '课程名称', '课程']) >= 0);
  if (hi < 0) throw err('parse', '没有找到「课程名」列。请确认表头包含课程名、成绩、学分');
  const h = rows[hi]!;
  const col = { name: find(h, ['课程名', '课程名称', '课程']), score: find(h, ['总成绩', '成绩', '分数']), credit: find(h, ['学分']), term: find(h, ['学年学期', '学期']), nature: find(h, ['课程性质', '性质']), point: find(h, ['绩点']) };
  if (col.score < 0 || col.credit < 0) throw err('parse', '没有找到「' + (col.score < 0 ? '成绩' : '学分') + '」列。请确认表头包含课程名、成绩、学分');
  const notes = ['识别到的列：' + Object.entries(col).filter(([, i]) => i >= 0).map(([, i]) => h[i]).join('、')];
  if (col.term < 0) notes.push('没有「学期」列：全部课程记为“未标注学期”');
  if (col.nature < 0) notes.push('没有「课程性质」列：保研/奖学金方案的计入范围请手动核对');
  if (col.point < 0) notes.push('没有「绩点」列：绩点按所选规则换算');
  let skipped = 0;
  const out: Parameters<typeof makeGrades>[0] = [];
  for (const r of rows.slice(hi + 1)) {
    const name = r[col.name] ?? '', credit = Number(r[col.credit]);
    if (!name || !Number.isFinite(credit)) { skipped++; continue; }
    const p = col.point >= 0 ? Number(r[col.point]) : NaN;
    out.push({ term: col.term >= 0 ? r[col.term] || '未标注学期' : '未标注学期', name, credit, scoreText: r[col.score] ?? '', nature: col.nature >= 0 ? r[col.nature] ?? '' : '', reportedPoint: r[col.point] && Number.isFinite(p) ? p : null });
  }
  if (skipped) notes.push(skipped + ' 行缺少课程名或学分，已跳过');
  if (!out.length) throw err('parse', '成绩单里没有可识别的课程行');
  return { grades: makeGrades(out), notes };
}

/** 合成 n 门成绩：8 个学期、混合百分制/等级制/通过制/重修/0 学分/无法换算，确定性（不随机）。 */
export function syntheticGrades(n: number): Grade[] {
  const terms = ['2022-2023-1', '2022-2023-2', '2023-2024-1', '2023-2024-2', '2024-2025-1', '2024-2025-2', '2025-2026-1', '2025-2026-2'];
  const natures = ['必修', '必修', '必修', '选修', '限选', '必修'];
  const levels = ['优秀', '良好', '中等', '及格', '不及格'];
  const rows: typeof D.GRADE_ROWS = [];
  for (let i = 0; i < n; i++) {
    const k = (i * 37 + 11) % 100;
    const scoreText = i % 29 === 7 ? '通过' : i % 41 === 3 ? '缓考' : i % 9 === 4 ? levels[i % 5]! : String(55 + (k % 46));
    const credit = i % 31 === 5 ? 0 : [1, 1.5, 2, 2, 3, 3, 4, 5][i % 8]!;
    const num = Number(scoreText);
    const reported = Number.isFinite(num) && i % 5 !== 0 ? (num < 60 ? 0 : Math.min(4, Math.round((1 + (num - 60) * 0.1) * 10) / 10)) : null;
    rows.push([terms[i % terms.length]!, `专业课程 ${String(i + 1).padStart(3, '0')}`, credit, scoreText, natures[i % natures.length]!, reported, i % 23 === 9 ? 'failed-retake' : null]);
  }
  return gradesFrom(rows);
}

export function createSuperJLU(host: HostBridge, opts: FakeOptions = {}): SuperJLU {
  const now = opts.now ?? (() => new Date());
  const seed: FakeSeed = knobs().storageReset ? 'empty' : opts.seed ?? 'student'; // 宿主已重置本机数据：核心读到的是空存储
  const latency = opts.latency ?? 450;
  const wait = (ms = latency) => (ms === Infinity ? new Promise<never>(() => {}) : new Promise<void>(r => setTimeout(r, ms)));
  const colors = new Map<string, string>();
  const schoolSlots = slotsFrom(D.SCHOOL_ROWS, 'school', 's', colors);
  let overlayLog: OverlayOp[] = [];
  let history: CourseSlot[][] = [];
  let hidden = new Map<string, Set<number> | 'all'>();
  let otherTerms: Record<string, unknown[]> = {}; // 非当前学期的课表修改（导入备份写入，原样导出；FakeApp 不展示其他学期的课表）
  let importUndo: { log: OverlayOp[]; slots: CourseSlot[]; hidden: typeof hidden; otherTerms: typeof otherTerms } | null = null; // 与核心 overlayUndo 一致：导入后可整体撤销一次（含其他学期）
  let importing = false;
  const readIds = new Set<string>();

  const knob = knobs();
  const demoGrades = () => (knob.grades ? syntheticGrades(knob.grades) : gradesFrom(D.GRADE_ROWS));
  let imported: { name: string; grades: Grade[] } | null = null;
  const academicJobs = new Map<string, number>();
  const syncOk = (at: string | null): Record<ModuleId, ModuleStatus> => Object.fromEntries(MODULES.map(m => [m, { status: at ? 'ok' : 'idle', at }])) as Record<ModuleId, ModuleStatus>;
  const has = seed === 'student' || seed === 'demo' || seed === 'error' || seed === 'noterm';
  const syncedAt = '2026-10-27T07:42:00';
  const initial: AppState = {
    ready: false, demo: seed === 'demo',
    account: seed === 'empty' ? null : { username: 'zhangsan2124', studentId: '2024010101', name: '张三' },
    savedAccounts: seed === 'empty' ? [] : ['zhangsan2124'],
    session: { jwxt: seed === 'empty' ? 'none' : seed === 'error' ? 'expired' : 'ok', vpn: 'none', checkedAt: seed === 'empty' ? null : syncedAt },
    login: { step: 'idle' }, vpnLogin: { step: 'idle' },
    network: { online: true, campus: false, lastCheck: null },
    prefs: { ...DEFAULT_PREFS },
    calendar: has ? (seed === 'noterm' ? { ...D.TERM, termStart: null, source: 'default' } : D.TERM) : null,
    periods: D.PERIODS,
    slots: has ? [...schoolSlots, ...slotsFrom(D.USER_ROWS, 'user', 'u', colors)] : [],
    adjustments: [], grades: has ? demoGrades() : [], gradeSource: 'school',
    schemes: [...builtinSchemes],
    exams: [], officialGpa: has ? D.OFFICIAL_GPA : null,
    completion: has ? { plan: '计算机科学与技术（示例）', totalRequired: 165, totalEarned: 51, groups: D.COMPLETION_GROUPS, fetchedAt: syncedAt } : null,
    notices: [], subscriptions: has ? [{ id: 'sub1', keyword: '推免', sources: 'all', createdAt: '2026-09-10T12:00:00' }] : [],
    sync: has ? syncOk(syncedAt) : syncOk(null), update: null,
  };
  if (seed === 'error') initial.sync = { ...initial.sync, schedule: { status: 'error', at: syncedAt, error: err('session-expired', '登录已过期，显示的是上次同步的课表') } };
  if (seed === 'loading') initial.sync = Object.fromEntries(MODULES.map(m => [m, { status: 'running', at: null }])) as AppState['sync'];
  for (const [m, code] of Object.entries(knob.errors ?? {}) as [ModuleId, UserError['code']][]) {
    initial.sync = { ...initial.sync, [m]: { status: 'error', at: syncedAt, error: err(code, code === 'offline' ? '网络不可用，显示的是上次同步的数据' : code === 'session-expired' ? '登录已过期，显示的是上次同步的数据' : '教务暂时无法访问，请稍后重试') } };
  }
  if (knob.offline) initial.network = { ...initial.network, online: false };
  if (knob.persistence) initial.persistence = { state: knob.persistence, ...(knob.persistence === 'error' ? { message: '磁盘空间不足（FakeApp 模拟）' } : {}) };
  const state = createStore(initial);
  let schoolGrades = initial.grades;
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
      // 与真实核心一致：调课/停课来自已同步的 AppState.adjustments（还没同步到的不生效）；法定假日来自校历
      const have = new Set(state.get().adjustments.map(a => a.id));
      const cancels = D.CANCELS.filter((_, i) => have.has('adj-c' + i)), moves = D.MOVES.filter((_, i) => have.has('adj-m' + i));
      list = list.map(s => {
        if (D.HOLIDAYS[s.date]) return { ...s, adjusted: { kind: 'cancelled' as const, detail: D.HOLIDAYS[s.date]! } };
        const c = cancels.find(c => c.name === s.name && c.week === n && weekdayOf(s.date) === c.weekday);
        if (c) return { ...s, adjusted: { kind: 'cancelled' as const, detail: c.detail } };
        const m = moves.find(m => m.name === s.name && m.week === n && weekdayOf(s.date) === m.from[0] && s.periods[0] === m.from[1]);
        if (m) return { ...s, adjusted: { kind: 'cancelled' as const, detail: '已调走：' + m.detail } };
        return s;
      });
      for (const m of moves) {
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
    if (op.op !== 'undo' && !importing) importUndo = null;
    if (op.op === 'undo' && importUndo) {
      overlayLog = importUndo.log; hidden = importUndo.hidden; otherTerms = importUndo.otherTerms;
      set({ slots: importUndo.slots });
      importUndo = null;
    } else if (op.op === 'undo') {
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
      } else if (op.op === 'edit' && op.week !== undefined) {
        // 只改这一周（契约：同一次提交里隐藏该周并添加该周的副本；history 已压栈，一次 undo 即还原）
        const week = op.week, src = slots.find(s => s.id === op.id);
        if (!src) throw err('parse', '找不到这门课');
        const id = 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        set({ slots: [...slots.flatMap(s => {
          if (s.id !== op.id) return [s];
          const left = s.weeks.filter(w => w !== week);
          return left.length ? [{ ...s, weeks: left }] : [];
        }), { ...src, ...op.patch, id, source: 'user', weeks: [week] }] });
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
      exams: state.get().exams.filter(e => e.start && e.end && e.status !== 'finished').map(e => ({ start: e.start!, end: e.end!, title: e.name, place: e.place })),
      theme: widgetTheme, strings: widgetStrings,
    };
  }

  // ---------- 成绩 ----------
  // 换算、方案、汇总直接复用真实核心的纯函数（packages/core/src/grades），FakeApp 与真实核心口径一致（jlu-new 默认停用等）。
  const rules = createGradeRules();
  const effectiveRule = (): GpaRuleId => rules.effective(state.get().prefs.gpaRule, state.get().prefs.cohort);
  const pointOf = (g: Grade, rule: GpaRuleId) => rules.pointOf(g, rule, state.get().prefs.cohort);
  function compute(o: { scheme: string; rule?: GpaRuleId; terms?: string[] }): GradeTotals {
    const st = state.get();
    const sch = st.schemes.find(s => s.id === o.scheme);
    if (!sch) throw new Error('找不到所选成绩方案');
    return computeGrades(st.grades, sch, o.rule ?? effectiveRule(), rules, st.prefs.cohort, o.terms);
  }

  // ---------- 通知（实现在 pages-b.ts）----------
  const B = createPagesB({ host, state, set, wait, latency, nowIso, readIds, exitDemo: () => app.demo.exit() });
  const notices = () => B.baseNotices();

  // ---------- 登录（实现在 pages-b.ts，与核心 auth/flow.ts 的步骤一致；登录成功后由界面显式调用 sync.all，与真实核心一致）----------
  const login = B.loginFlow('login'), vpn = B.loginFlow('vpnLogin');

  // ---------- 同步 ----------
  const ownerNow = () => (state.get().demo ? 'demo' : state.get().account?.username ?? '');
  async function syncModule(m: ModuleId): Promise<ModuleStatus> {
    const owner = ownerNow();
    set({ sync: { ...state.get().sync, [m]: { status: 'running', at: state.get().sync[m].at } } });
    await wait(latency * (1 + MODULES.indexOf(m) * 0.15));
    if (ownerNow() !== owner) return { status: 'stale', at: nowIso() }; // 与核心一致：同步途中换了档案（退出登录、换账号），旧任务作废、不写状态
    if (!state.get().account) {
      const st: ModuleStatus = { status: 'error', at: null, error: err('session-expired', '请先登录') };
      set({ sync: { ...state.get().sync, [m]: st } });
      return st;
    }
    // 与真实核心一致：离线时每个模块都是 error/offline；失败也记 at（失败时刻）
    const code = state.get().network.online ? (await B.faults()).sync?.[m] : 'offline';
    if (code) {
      const st: ModuleStatus = { status: 'error', at: nowIso(), error: err(code, code === 'offline' ? '网络不可用，请检查网络连接' : '教务暂时无法访问，请稍后重试') };
      set({ sync: { ...state.get().sync, [m]: st } });
      return st;
    }
    const patch: Partial<AppState> = {};
    if (m === 'schedule' && !state.get().slots.length) patch.slots = [...schoolSlots, ...slotsFrom(D.USER_ROWS, 'user', 'u', colors)];
    if (m === 'calendar' && !state.get().calendar) patch.calendar = D.TERM;
    if (m === 'grades' && !state.get().grades.length && state.get().gradeSource === 'school') patch.grades = demoGrades();
    if (m === 'exams') patch.exams = examsNow();
    if (m === 'completion' && !state.get().completion) patch.completion = demoCompletion();
    if (m === 'adjustments') patch.adjustments = adjustmentsList();
    if (m === 'notices') patch.notices = notices();
    if (m === 'officialGpa') patch.officialGpa = D.OFFICIAL_GPA;
    const st: ModuleStatus = { status: 'ok', at: nowIso() };
    set({ ...patch, sync: { ...state.get().sync, [m]: st } });
    return st;
  }
  const demoCompletion = () => ({ plan: '计算机科学与技术（示例）', totalRequired: 165, totalEarned: 51, groups: D.COMPLETION_GROUPS, fetchedAt: syncedAt });
  const examsNow = (): Exam[] => knob.exams === 'none' ? [] : D.EXAM_ROWS.map(([name, s, e, place, seat, kind], i) => {
    // 与真实核心（jwxt/rows.ts parseExam）一致：start/end 是完整的上海本地日期时间 YYYY-MM-DDTHH:MM；没有时间时为 null，地点缺省“待定”
    const date = s ? s.slice(0, 10) : null, start = s || null, end = e || null;
    const exam: Exam = { id: 'e' + i, name: knob.exams === 'slash' && i === 2 ? 'C/C++程序设计' : name, date, start, end, place: place || '待定', ...(seat ? { seat } : {}), kind, status: D.EXAM_STATUS({ date, start, end }, nowIso()) };
    // crash: 'exams'：读考试名时抛异常（模拟数据异常导致页面渲染失败），用来测错误边界；测试把 __SJ_FAKE__.crash 清掉后恢复
    if (knob.crash === 'exams') Object.defineProperty(exam, 'name', { enumerable: true, get() { if (knobs().crash === 'exams') throw new Error('FakeApp 模拟渲染异常'); return name; } });
    return exam;
  });

  // 契约 v1.3：宿主报告本机数据无法解密、已重置（storageReset 事件）→ 与核心一致：清空档案、置 AppState.storageReset（经宿主持久化，等 UI 确认）
  function resetStorage(reason: NonNullable<AppState['storageReset']>['reason']) {
    const storageReset = { reason, at: nowIso() };
    set({
      account: null, savedAccounts: [], session: { jwxt: 'none', vpn: 'none', checkedAt: null }, login: { step: 'idle' }, vpnLogin: { step: 'idle' },
      slots: [], calendar: null, grades: [], completion: null, officialGpa: null, exams: [], adjustments: [], notices: [], storageReset,
    });
    void host.prefs.set('fake_storage_reset', storageReset).catch(() => {});
  }
  host.on(e => { if (e.type === 'storageReset') resetStorage(e.reason); });

  const app: SuperJLU = {
    state,
    async init() {
      if (knob.init === 'fail') throw err('internal', '本机数据无法解密（FakeApp 模拟）');
      const [theme, savedPrefs, f, savedReset] = await Promise.all([host.prefs.get('theme').catch(() => null), B.restorePrefs(), B.faults(), host.prefs.get('fake_storage_reset').catch(() => null)]);
      const patch: Partial<AppState> = { ready: true };
      if (f.legacyLogin && !state.get().account) patch.legacyLoginNeedsConfirmation = true;
      if (f.reminderThrough !== undefined) patch.classReminderCoveredThrough = f.reminderThrough;
      if (savedReset && typeof savedReset === 'object') patch.storageReset = savedReset as AppState['storageReset']; // 上次的重置提示还没确认
      if (savedPrefs) patch.prefs = { ...state.get().prefs, ...savedPrefs };
      if (theme === 'light' || theme === 'dark' || theme === 'system') patch.prefs = { ...(patch.prefs ?? state.get().prefs), theme };
      if (has) { patch.exams = examsNow(); patch.notices = notices(); if (knob.adjustments !== 'late') patch.adjustments = adjustmentsList(); }
      set(patch);
      if (seed === 'loading') void app.sync.all();
    },
    auth: {
      start: login.start, captcha: login.captcha, sendCode: login.sendCode, verify: login.verify, cancel: login.cancel,
      async logout(o) {
        const u = state.get().account?.username;
        const sync = Object.fromEntries(Object.entries(state.get().sync).map(([m, s]) => [m, s.status === 'running' ? { status: 'stale', at: nowIso() } : s])) as AppState['sync']; // 与核心 restoreStatuses 一致
        set({ account: null, login: { step: 'idle' }, vpnLogin: { step: 'idle' }, session: { jwxt: 'none', vpn: 'none', checkedAt: null }, sync, ...(o?.forgetPassword && u ? { savedAccounts: state.get().savedAccounts.filter(x => x !== u) } : {}) });
      },
      async forgetAccount(u) { set({ savedAccounts: state.get().savedAccounts.filter(x => x !== u) }); },
      async check() { await wait(); const s = state.get().account ? 'ok' : 'none'; set({ session: { ...state.get().session, jwxt: s, checkedAt: nowIso() } }); return s; },
    },
    vpn: { start: vpn.start, captcha: vpn.captcha, sendCode: vpn.sendCode, verify: vpn.verify, cancel: vpn.cancel },
    sync: {
      async all() { const out = await Promise.all(MODULES.map(m => syncModule(m).then(s => [m, s] as const))); await host.widget.publish(buildSnapshot()).catch(() => {}); return Object.fromEntries(out) as Record<ModuleId, ModuleStatus>; },
      module: syncModule,
    },
    schedule: {
      weekOf, currentWeek, week, next,
      day(date) { return week(weekOf(date)).filter(s => s.date === date); },
      overlay,
      // 格式与核心一致：{version: 2, terms: {学期: ops}}（FakeApp 的 ops 用 API 形状；导入另外接受 v1 的 {op, course/target} 形状）
      exportOverlay() { const t = state.get().calendar?.termId ?? D.TERM.termId; return JSON.stringify({ version: 2, terms: { ...otherTerms, ...(overlayLog.length ? { [t]: overlayLog } : {}) } }, null, 2); },
      async importOverlay(json) {
        let j: Record<string, unknown>;
        try { j = JSON.parse(json); } catch { throw err('parse', '课表修改备份文件不是有效的 JSON'); }
        const bad = () => err('parse', '这不是 SuperJLU 课表修改备份文件');
        if (!j || typeof j !== 'object' || (j.version !== undefined && j.version !== 1 && j.version !== 2)) throw bad();
        const term = state.get().calendar?.termId ?? D.TERM.termId;
        const terms = j.terms && typeof j.terms === 'object' ? j.terms as Record<string, unknown> : Array.isArray(j.ops) ? { [term]: j.ops } : null;
        if (!terms) throw bad();
        // 与核心 importOverlay 一致（契约 v1.4）：'' 键归当前学期；空学期跳过；备份里有的学期整体替换（其他学期不动），
        // written 按学期记写入的全部条数（含暂未生效、列在 issues 里的）；applied / issues 只算当前学期
        const byTerm = new Map<string, Record<string, any>[]>();
        for (const [k, raw] of Object.entries(terms)) {
          const list = (Array.isArray(raw) ? raw : (raw as { ops?: unknown[] } | undefined)?.ops ?? []) as Record<string, any>[];
          if (list.length) byTerm.set(k || term, [...(byTerm.get(k || term) ?? []), ...list]);
        }
        const written = [...byTerm].map(([t, list]) => ({ term: t, count: list.length }));
        const snap = { log: overlayLog, slots: state.get().slots, hidden, otherTerms };
        otherTerms = { ...otherTerms, ...Object.fromEntries([...byTerm].filter(([t]) => t !== term)) };
        const ops = byTerm.get(term) ?? [];
        // 当前学期在备份里：先回到教务原始课表，再逐条应用
        if (byTerm.has(term)) { overlayLog = []; hidden = new Map(); set({ slots: [...schoolSlots] }); }
        let applied = 0; const issues: string[] = [];
        importing = true;
        try {
          for (const [i, o] of ops.entries()) {
            try {
              let op: OverlayOp;
              if (o.op === 'add' && o.course) op = { op: 'add', slot: { name: String(o.course.name ?? ''), teacher: String(o.course.teacher ?? ''), place: String(o.course.location ?? ''), weekday: o.course.weekday, periods: [o.course.start, o.course.end], weeks: o.course.weeks ?? [] } };
              else if ((o.op === 'edit' || o.op === 'hide') && typeof o.target === 'string') {
                const hit = state.get().slots.find(s => `${s.name}|${s.weekday}|${s.periods.join('-')}` === o.target);
                if (!hit) throw new Error('找不到对应的课程「' + o.target.split('|')[0] + '」');
                op = o.op === 'hide' ? { op: 'hide', id: hit.id, ...(o.weeks?.length ? { weeks: o.weeks } : {}) } : { op: 'edit', id: hit.id, patch: { ...(o.set?.location ? { place: o.set.location } : {}), ...(o.set?.teacher ? { teacher: o.set.teacher } : {}), ...(o.set?.name ? { name: o.set.name } : {}) } };
              } else op = o as OverlayOp;
              await overlay(op); applied++;
            } catch (e) { issues.push(`第 ${i + 1} 条课表修改：` + ((e as Error).message || String(e))); }
          }
        } finally { importing = false; }
        importUndo = snap;
        return { applied, issues, written };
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
      rules: () => rules.info, effectiveRule, compute, pointOf,
      async saveScheme(s) {
        await wait(latency / 3);
        const st = state.get();
        const scheme = buildScheme(st.schemes.find(x => !x.builtin && x.name === s.name.trim().slice(0, 40)), st.grades, s.name, s.base, s.selected);
        set({ schemes: [...st.schemes.filter(x => x.id !== scheme.id), scheme] });
        return scheme;
      },
      async deleteScheme(id) {
        const st = state.get();
        set({ schemes: st.schemes.filter(s => s.id !== id || s.builtin), ...(st.prefs.defaultScheme === id ? { prefs: { ...st.prefs, defaultScheme: 'comprehensive' } } : {}) });
      },
      async importFile(name, b64) {
        await wait();
        if (b64.length > 7_000_000) throw err('parse', '成绩单超过 5 MB');
        if (!/\.(csv|xlsx|xls)$/i.test(name)) throw err('parse', '请选择 .xlsx、.xls 或 .csv 成绩单');
        const r = /\.csv$/i.test(name) ? fakeCsv(b64) : { grades: gradesFrom(D.GRADE_ROWS), notes: ['FakeApp 不解析 Excel，沿用演示成绩（真实核心会读取 .xlsx/.xls）'] };
        imported = { name, grades: r.grades };
        set({ gradeSource: 'import', importedFile: name, grades: r.grades });
        return { count: r.grades.length, notes: r.notes };
      },
      async useSource(s) {
        if (s === 'import' && !imported) throw err('parse', '请先导入成绩单');
        if (s === state.get().gradeSource) return;
        if (s === 'import') { schoolGrades = state.get().grades; set({ gradeSource: 'import', grades: imported!.grades }); }
        else set({ gradeSource: 'school', grades: schoolGrades });
      },
    },
    rooms: B.rooms,
    notices: { ...B.notices, async dismissStorageReset() { set({ storageReset: undefined }); await host.prefs.set('fake_storage_reset', null).catch(() => {}); } },
    academic: {
      // 与真实核心同语义：recalculate 立即返回任务号，后台"提交 → 轮询进度"；progress 为 0–100；
      // 已提交但确认不了结果时 state=error + "尚未确认…"（UI 必须按"结果未知"处理，不能当普通失败重试）。
      async recalculate(confirm) {
        if (confirm !== true) throw err('parse', '请确认请求教务重新计算学业');
        if (state.get().demo) throw err('internal', '请退出演示模式后使用这项服务');
        await wait(latency / 3);
        const id = 'job' + (academicJobs.size + 1);
        academicJobs.set(id, 0);
        return { jobId: id };
      },
      async job(id) {
        await wait(latency / 3);
        const polls = academicJobs.get(id);
        if (polls === undefined) return { state: 'error', message: '本地没有这次重算任务' };
        academicJobs.set(id, polls + 1);
        const outcome = knob.academic ?? 'ok';
        if (outcome === 'fail') return { state: 'error', message: '暂时无法请求计算，请检查登录与网络。' };
        if (polls < 3) return { state: 'running', progress: polls * 30, message: polls ? '教务正在重新计算，请稍候。' : '正在请求教务重新计算。' };
        if (outcome === 'unknown') return { state: 'error', progress: 60, message: '尚未确认教务计算完成。请稍后从教务更新，或到教务网站查看。' };
        if (outcome === 'refresh-fail') return { state: 'error', progress: 100, message: '教务已重新计算。学业资料刷新中断，请从教务重新同步。' };
        const c = state.get().completion ?? demoCompletion();
        set({ completion: { ...c, fetchedAt: nowIso() }, sync: { ...state.get().sync, completion: { status: 'ok', at: nowIso() }, plan: { status: 'ok', at: nowIso() } } });
        return { state: 'done', progress: 100, message: '教务已重新计算。' };
      },
    },
    campus: B.campus,
    network: B.network,
    settings: {
      async set(k, v) {
        // 与核心 setSetting 一致：入学年级校验；设为 null 表示"按学号推断"
        if (k === 'cohort' && v !== null && (!Number.isInteger(v) || Number(v) < 1900 || Number(v) > 2099)) throw new Error('请填写四位入学年份');
        if (k === 'cohort' && v === null) { const a = state.get().account, m = /^(19\d{2}|20\d{2})\d+$/.exec(a?.studentId ?? a?.username ?? ''); v = (m ? Number(m[1]) : null) as typeof v; }
        await B.setPref(k, v);
        if (k === 'theme') await host.prefs.set('theme', v).catch(() => {});
      },
    },
    demo: { async enter() { set({ demo: true, calendar: D.TERM, slots: [...schoolSlots, ...slotsFrom(D.USER_ROWS, 'user', 'u', colors)], grades: gradesFrom(D.GRADE_ROWS), completion: demoCompletion(), officialGpa: D.OFFICIAL_GPA, exams: examsNow(), notices: notices(), adjustments: adjustmentsList(), sync: syncOk(nowIso()) }); }, async exit() { set({ demo: false, slots: [], grades: [], completion: null, officialGpa: null, exams: [], notices: [], adjustments: [], calendar: null, sync: syncOk(null) }); } },
    update: B.update,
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
