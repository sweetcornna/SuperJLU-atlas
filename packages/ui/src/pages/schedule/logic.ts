// 课表页纯逻辑（无 DOM、无 JSX）：node --test 直接跑。
import type { Calendar, CourseSlot, Period, Session } from '../../types.ts';
import { COURSE_KEYS, COURSE_HUES, type CourseKey } from '../../tokens.ts';
import { addDays, diffDays, hm, isoMs, shDate, toMinutes, weekdayLabel, weekdayOf } from '../../app/time.ts';

// ---------- 翻周手势 ----------
/** 阈值沿用 v1 kbSwipe：明确的水平手势（横向 > 纵向 2.5 倍）；快划要够远（≥ 120px 且 ≥ 35% 宽）、够快（≥ 0.3 px/ms）。 */
export const SWIPE = { minPx: 120, minFrac: 0.35, ratio: 2.5, minSpeed: 300 } as const;
/**
 * 跟手分页松手时的判定（2026-12 重设计）：1 = 下一周（向左），-1 = 上一周（向右），0 = 回弹。
 * 拖过一半就翻（任意速度，和系统分页一样）；没过一半时只有够远够快的快划才翻；斜向、竖向、轻扫都回弹。
 * dx / dy：从按下到松手的总位移；v：松手时的横向速度（px/s）；width：课表宽度。
 */
export function pageDecision(dx: number, dy: number, v: number, width: number): -1 | 0 | 1 {
  const w = width > 0 ? width : 360, ax = Math.abs(dx), ay = Math.abs(dy);
  if (!(ax > SWIPE.ratio * ay)) return 0;
  const dir = dx < 0 ? 1 : -1;
  if (ax >= w / 2) return dir;
  if (ax >= Math.max(SWIPE.minPx, w * SWIPE.minFrac) && Math.abs(v) >= SWIPE.minSpeed && Math.sign(v) === Math.sign(dx)) return dir;
  return 0;
}
/** 拖动中是否已能判定为水平手势（用于跟手反馈与取消长按）；竖向优先交给浏览器滚动。 */
export function dragAxis(dx: number, dy: number): 'x' | 'y' | null {
  const ax = Math.abs(dx), ay = Math.abs(dy);
  if (ax < 10 && ay < 10) return null;
  return ax > 1.5 * ay ? 'x' : 'y';
}

// ---------- 周次 ----------
export function weekCount(cal: Calendar | null, slots: readonly CourseSlot[]): number {
  if (cal && cal.weeks > 0) return Math.min(cal.weeks, 30);
  let max = 0;
  for (const s of slots) for (const w of s.weeks) if (w > max) max = w;
  return Math.min(Math.max(max, 16), 30);
}
export function clampWeek(n: number, total: number): number { return Math.min(Math.max(1, Math.round(n) || 1), Math.max(1, total)); }
/** 第 week 周周一起的 7 天日期 */
export function weekDates(termStart: string, week: number): string[] {
  const mon = addDays(termStart, (week - 1) * 7);
  return Array.from({ length: 7 }, (_, i) => addDays(mon, i));
}
/** 今天是第几周（可能 ≤ 0 或 > 总周数，调用方决定如何显示） */
export function weekOfDate(termStart: string, date: string): number { return Math.floor(diffDays(date, termStart) / 7) + 1; }

// ---------- 网格 ----------
export const cellKey = (weekday: number, period: number) => weekday + '-' + period;
export function sessionWeekday(s: Session): number { return weekdayOf(s.date); }
export const isCancelled = (s: Session) => s.adjusted?.kind === 'cancelled';
/** 已被（未停课的）课占用的格子 */
export function occupied(sessions: readonly Session[]): Set<string> {
  const occ = new Set<string>();
  for (const s of sessions) {
    if (isCancelled(s)) continue;
    const wd = sessionWeekday(s);
    for (let p = s.periods[0]; p <= s.periods[1]; p++) occ.add(cellKey(wd, p));
  }
  return occ;
}
export interface BlankSeed { weekday: 1 | 2 | 3 | 4 | 5 | 6 | 7; periods: [number, number]; weeks: number[] }
/**
 * 空白格加课种子（v1 kbBlankSeed 的语义，修 ui-B1 的交互层见 WeekGrid）：
 * 点到的格子被占则返回 null；奇数节与下一节、偶数节与上一节配成两节，相邻格被占就只占一节。
 */
export function blankSeed(weekday: number, period: number, occ: ReadonlySet<string>, week: number, maxP: number): BlankSeed | null {
  if (!(Number.isInteger(weekday) && weekday >= 1 && weekday <= 7 && Number.isInteger(period) && period >= 1 && Number.isInteger(week) && week >= 1)) return null;
  const max = maxP >= period ? maxP : period;
  if (occ.has(cellKey(weekday, period))) return null;
  let a = period, b = period;
  const mate = period % 2 ? period + 1 : period - 1;
  if (mate >= 1 && mate <= max && !occ.has(cellKey(weekday, mate))) { a = Math.min(period, mate); b = Math.max(period, mate); }
  return { weekday: weekday as BlankSeed['weekday'], periods: [a, b], weeks: [week] };
}
export interface Placed { s: Session; weekday: number; from: number; to: number; col: number; cols: number }
/** 同一天时间重叠的课并排放：贪心分列，同一重叠簇内列数一致。 */
export function placeSessions(sessions: readonly Session[]): Placed[] {
  const byDay = new Map<number, Placed[]>();
  for (const s of sessions) {
    const wd = sessionWeekday(s);
    if (!(wd >= 1 && wd <= 7)) continue;
    const p: Placed = { s, weekday: wd, from: s.periods[0], to: Math.max(s.periods[0], s.periods[1]), col: 0, cols: 1 };
    (byDay.get(wd) ?? byDay.set(wd, []).get(wd)!).push(p);
  }
  const out: Placed[] = [];
  for (const list of byDay.values()) {
    list.sort((a, b) => a.from - b.from || b.to - a.to || a.s.name.localeCompare(b.s.name));
    let cluster: Placed[] = [], end = -1;
    const flush = () => { const n = Math.max(1, ...cluster.map(c => c.col + 1)); for (const c of cluster) c.cols = n; out.push(...cluster); cluster = []; };
    for (const p of list) {
      if (p.from > end && cluster.length) flush();
      const used = new Set(cluster.filter(c => c.to >= p.from).map(c => c.col));
      let col = 0; while (used.has(col)) col++;
      p.col = col; cluster.push(p); end = Math.max(end, p.to);
    }
    if (cluster.length) flush();
  }
  return out;
}
export function maxPeriod(periods: readonly Period[], sessions: readonly Session[]): number {
  let m = Math.max(11, periods.length);
  for (const s of sessions) m = Math.max(m, s.periods[1]);
  return Math.min(m, 16);
}

// ---------- 文案 ----------
/** v1 kbWeeks：连续区间合并，≥3 个且全单/双周时写成"（单周）/（双周）"。 */
export function weeksText(input: readonly number[]): string {
  const ws = [...new Set(input)].filter(n => Number.isInteger(n) && n > 0).sort((a, b) => a - b);
  if (!ws.length) return '';
  if (ws.length >= 3 && ws.every((w, i) => !i || w - ws[i - 1]! === 2)) return `第${ws[0]}-${ws[ws.length - 1]}周（${ws[0]! % 2 ? '单' : '双'}周）`;
  const out: string[] = [];
  let a = ws[0]!, p = ws[0]!;
  for (const w of [...ws.slice(1), NaN]) {
    if (w === p + 1) { p = w; continue; }
    out.push(a === p ? String(a) : a + '-' + p);
    a = p = w;
  }
  return '第' + out.join('、') + '周';
}
export function periodsText([a, b]: readonly [number, number]): string { return '第' + a + (b !== a ? '-' + b : '') + '节'; }
export function timeRange(periods: readonly Period[], [a, b]: readonly [number, number]): string {
  const s = periods.find(p => p.n === a), e = periods.find(p => p.n === b);
  return s && e ? `${s.start}–${e.end}` : '';
}

// ---------- 正在上 / 下一节 ----------
export interface NowInfo { kind: 'now' | 'next' | 'none'; label: string; title: string; sub: string; minutes: number; progress: number; session: Session | null }
/** v1 nextClassLabel 的语义；时间全部按上海时间。currentWeek 用于区分"本周"与"第 N 周"。 */
export function nowInfo(next: Session | null, now: Date, currentWeek: number | null): NowInfo {
  if (!next) return { kind: 'none', label: '课表', title: '本学期没有更多课程', sub: '', minutes: 0, progress: 0, session: null };
  const st = isoMs(next.date + 'T' + hm(next.start)), en = isoMs(next.date + 'T' + hm(next.end)), t = now.getTime();
  const per = periodsText(next.periods), tail = per + (next.place ? ' · ' + next.place : '');
  if (st <= t && t < en) {
    const left = Math.ceil((en - t) / 60000);
    return { kind: 'now', label: '正在上', title: next.name || '未命名课程', sub: tail + (left > 0 ? ` · 还剩 ${left} 分钟` : ''), minutes: left, progress: (t - st) / (en - st), session: next };
  }
  const today = shDate(now), wd = weekdayLabel(weekdayOf(next.date)), time = hm(next.start);
  let when = wd + ' ' + time;
  if (next.date === today) when = '今天 ' + time;
  else if (next.date === addDays(today, 1)) when = '明天 ' + time;
  else if (currentWeek !== null && next.week !== currentWeek) when = `第${next.week}周 ${wd} ${time}`;
  return { kind: 'next', label: '下一节', title: next.name || '未命名课程', sub: when + ' · ' + tail, minutes: Math.max(0, Math.round((st - t) / 60000)), progress: 0, session: next };
}
/** 一节课相对“现在”：上过了 / 正在上 / 还没上。 */
export function phaseOf(s: Session, now: number): 'past' | 'now' | 'next' {
  const a = isoMs(s.date + 'T' + hm(s.start)), b = isoMs(s.date + 'T' + hm(s.end));
  return now >= b ? 'past' : now >= a ? 'now' : 'next';
}
/** 倒计时的大字：60 分钟内按分钟，一天内按小时，再远不显示（日期已经说清楚了）。 */
export function countdown(minutes: number): { n: number; unit: string } | null {
  return minutes < 60 ? { n: Math.max(1, minutes), unit: '分钟' } : minutes < 1440 ? { n: Math.floor(minutes / 60), unit: '小时' } : null;
}
/** 时长文案：45 分钟 / 2 小时 / 1 小时 40 分钟 */
export function spanText(minutes: number): string {
  const h = Math.floor(minutes / 60), m = minutes % 60;
  return [h ? h + ' 小时' : '', m ? m + ' 分钟' : ''].filter(Boolean).join(' ');
}
export type AgendaItem = { kind: 'class'; s: Session } | { kind: 'gap'; from: number; to: number; minutes: number };
/** 一天的日程：课按时间排，中间空出整节（且 ≥ 45 分钟）时插入空档。停课的课照样列出，但不算占用。 */
export function agenda(sessions: readonly Session[]): AgendaItem[] {
  const list = [...sessions].sort((a, b) => a.periods[0] - b.periods[0] || a.periods[1] - b.periods[1]), out: AgendaItem[] = [];
  let last: Session | null = null;
  for (const s of list) {
    if (!isCancelled(s)) {
      const minutes = last ? toMinutes(s.start) - toMinutes(last.end) : 0;
      if (last && s.periods[0] > last.periods[1] + 1 && minutes >= 45) out.push({ kind: 'gap', from: last.periods[1] + 1, to: s.periods[0] - 1, minutes });
      if (!last || s.periods[1] >= last.periods[1]) last = s;
    }
    out.push({ kind: 'class', s });
  }
  return out;
}
/** 当前时刻在节次网格中的位置（0 起的小数行号）；不在任何节次范围内返回 null。课间按下一节开头处理。 */
export function nowLine(periods: readonly Period[], minutes: number): number | null {
  const ps = [...periods].sort((a, b) => a.n - b.n);
  for (let i = 0; i < ps.length; i++) {
    const s = toMinutes(ps[i]!.start), e = toMinutes(ps[i]!.end);
    if (minutes < s) return i === 0 ? null : i;
    if (minutes <= e) return i + (minutes - s) / Math.max(1, e - s);
  }
  return null;
}

// ---------- 课程色 ----------
function oklabHue(hex: string): { h: number; c: number } | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1]!, 16), ch = [n >> 16, (n >> 8) & 255, n & 255].map(v => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  const [r, g, b] = ch as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), mm = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const A = 1.9779984951 * l - 2.428592205 * mm + 0.4505937099 * s, B = 0.0259040371 * l + 0.7827717662 * mm - 0.808675766 * s;
  return { h: ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360, c: Math.hypot(A, B) };
}
/** 按课名取色：课表里有这门课就用它的颜色（含用户自选的），没有就按课名哈希——同一门课在课表、考试、搜索里始终同色。 */
export function colorOf(slots: readonly CourseSlot[], name: string): CourseKey { return courseKey(slots.find(s => s.name === name)?.color, name); }
export function hashIndex(text: string, n: number): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) % n;
}
/**
 * 把核心给的课程色映射到设计色板键 c0…c11（保证两种模式都达 AA）。
 * 约定首选键名本身；收到 #RRGGBB 时取 OKLab 色相最近的一档（灰色按字符串哈希）；其它字符串按哈希。
 */
/**
 * 核心 timetable/index.ts 的默认自动配色（沿用 v1 的 7 个 hex，按课程名哈希挑选），不是用户选的颜色。
 * 按色相映射会让其中 4 个暖色挤进 2–3 个键、满屏橙棕；视为“未指定”，按课程名哈希到 12 色（与 FakeApp 一致）。
 * 核心改为直接给 c0–c11 键之后此表可删。
 */
const CORE_AUTO = new Set(['#9b503f', '#566f5d', '#615995', '#906822', '#466d8b', '#9b516f', '#845e41']);

/** 离某个色相最近的一档。 */
function nearestKey(hue: number): CourseKey {
  let best = 0, bd = 999;
  COURSE_HUES.forEach((h, i) => { const d = Math.min(Math.abs(h - hue), 360 - Math.abs(h - hue)); if (d < bd) { bd = d; best = i; } });
  return COURSE_KEYS[best]!;
}
/** 课程色的 CSS 变量：块底、块内字、饱和色，以及“此刻”渐变里的邻近色相（+60°）。 */
export function courseVars(key: CourseKey): Record<string, string> {
  return { '--c': `var(--${key})`, '--c-ink': `var(--${key}-ink)`, '--c-bar': `var(--${key}-bar)` };
}

export function courseKey(color: string | undefined | null, fallback = ''): CourseKey {
  const c = (color ?? '').trim();
  const m = /^c(\d{1,2})$/.exec(c);
  if (m && +m[1]! < COURSE_KEYS.length) return c as CourseKey;
  if (fallback && CORE_AUTO.has(c.toLowerCase())) return COURSE_KEYS[hashIndex(fallback, COURSE_KEYS.length)]!;
  const hue = oklabHue(c);
  if (hue && hue.c > 0.03) return nearestKey(hue.h);
  return COURSE_KEYS[hashIndex(c || fallback, COURSE_KEYS.length)]!;
}
