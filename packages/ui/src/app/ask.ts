// 搜索的纯逻辑（node --test 可测）：把一句话解析成“答案 + 匹配项”。全部是本机规则与字符串匹配，不联网、不猜。
//   明天 / 周三下午 / 12月25日 / 第 9 周周一 → 那天的课与考试；空教室 明天 3-4节 → 带条件打开教室页；
//   绩点 / 下一场考试 / 学分 / 下一节 → 直接给数；其余按名称、教师、地点匹配课程、成绩、考试、通知与操作。
import type { AppState, Exam, GradeTotals, NoticeItem, Session } from '../types.ts';
import type { CourseKey, IconName } from '../tokens.ts';
import type { Route, TabId } from './router.ts';
import { addDays, diffDays, hm, monthDay, shDate, shMinutes, weekdayLabel, weekdayOf } from './time.ts';
import { colorOf, courseKey, isCancelled, nowInfo, periodsText, weekOfDate } from '../pages/schedule/logic.ts';
import { examView, pendingExams, sortExams } from '../pages/exams/logic.ts';
import { defaultPeriods, presets, runs } from '../pages/rooms/logic.ts';

export type AskAct =
  | { go: 'tab'; tab: TabId }
  | { go: 'push'; tab: TabId; route: Route }
  | { go: 'link'; url: string }
  | { go: 'session'; s: Session }
  | { go: 'course'; name: string }
  | { go: 'cmd'; cmd: 'sync' | 'login' | 'add-course' | 'theme:system' | 'theme:light' | 'theme:dark' };
export interface AskRow { key: string; title: string; sub?: string; value?: string; icon?: IconName; color?: CourseKey; act: AskAct }
export interface AskAnswer { kicker: string; title: string; sub?: string; color?: CourseKey; big?: boolean; act?: AskAct; rows: AskRow[] }
export interface AskGroup { label: string; rows: AskRow[] }
export interface AskResult { answer: AskAnswer | null; groups: AskGroup[] }
export interface AskEnv {
  now: Date; state: AppState; /** 现在实际显示的是不是深色 */ dark?: boolean;
  day(date: string): Session[]; next(): Session | null; currentWeek(): number | null;
  gpa(): GradeTotals | null; ruleLabel(): string; notices(q: string): NoticeItem[];
}

const CN: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 };
const iso = (y: number, m: number, d: number) => { const t = new Date(Date.UTC(y, m - 1, d)); return t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null; };

/** 句子里的日期 → YYYY-MM-DD；没有就是 null。单说“周三”指从今天起最近的那个周三。 */
export function parseDate(q: string, today: string, termStart?: string | null): string | null {
  for (const [re, n] of [[/大后天/, 3], [/后天/, 2], [/明[天日早晚]/, 1], [/今[天日早晚]/, 0], [/昨天/, -1]] as const) if (re.test(q)) return addDays(today, n);
  const mon = addDays(today, 1 - weekdayOf(today));
  const wk = /第?\s*(\d{1,2})\s*周\s*(?:周|星期|礼拜)?([一二三四五六日天])/.exec(q);
  if (wk && termStart) return addDays(termStart, (+wk[1]! - 1) * 7 + CN[wk[2]!]! - 1);
  const wd = /(下下|下|上|本|这)?个?(?:周|星期|礼拜)([一二三四五六日天])/.exec(q);
  if (wd) {
    const d = CN[wd[2]!]! - 1, p = wd[1];
    if (p) return addDays(mon, d + (p === '下下' ? 14 : p === '下' ? 7 : p === '上' ? -7 : 0));
    const hit = addDays(mon, d);
    return hit < today ? addDays(hit, 7) : hit;
  }
  const y = +today.slice(0, 4), md = /(\d{1,2})\s*(?:月|\/)\s*(\d{1,2})/.exec(q);
  if (md) { const d = iso(y, +md[1]!, +md[2]!); return d && diffDays(today, d) > 180 ? iso(y + 1, +md[1]!, +md[2]!) : d; }
  const dd = /(\d{1,2})\s*[号日]/.exec(q);
  if (dd) { const m = +today.slice(5, 7), d = iso(y, m, +dd[1]!); return d && d < today ? iso(m === 12 ? y + 1 : y, m === 12 ? 1 : m + 1, +dd[1]!) : d; }
  return null;
}
/** “3-4节” “第5节” → 起止节次（1–14）；没有就是 null。 */
export function parsePeriods(q: string): [number, number] | null {
  const m = /(\d{1,2})(?:\s*[-–—~～到至]\s*(\d{1,2}))?\s*节/.exec(q);
  if (!m) return null;
  const a = +m[1]!, b = m[2] ? +m[2] : a;
  return a >= 1 && b <= 14 && a <= b ? [a, b] : null;
}
const PART = [[/上午|早上|今早|明早/, 'am', '上午'], [/下午/, 'pm', '下午'], [/晚上|今晚|明晚|傍晚/, 'ev', '晚上']] as const;
const partOf = (q: string) => PART.find(([re]) => re.test(q));

export function dayLabel(date: string, today: string): string {
  const n = diffDays(date, today);
  return n === 0 ? '今天' : n === 1 ? '明天' : n === 2 ? '后天' : n === -1 ? '昨天' : `${monthDay(date)} ${weekdayLabel(weekdayOf(date))}`;
}

const sessionRow = (s: Session): AskRow => ({ key: 's' + s.slotId + s.date, title: s.name, sub: [periodsText(s.periods), s.place].filter(Boolean).join(' · '), value: isCancelled(s) ? '停课' : hm(s.start), color: courseKey(s.color, s.name), act: { go: 'session', s } });
const examRow = (e: Exam, now: Date): AskRow => { const v = examView(e, now); return { key: 'e' + e.id, icon: 'exams', title: e.name, sub: [v.when, e.place].filter(Boolean).join(' · '), value: v.phase === 'upcoming' ? v.big + (v.big === '明天' ? ' ' : ' ') + v.unit : v.big, act: { go: 'tab', tab: 'exams' } }; };

function dayAnswer(q: string, date: string, env: AskEnv): AskAnswer {
  const today = shDate(env.now), st = env.state, part = partOf(q), ps = parsePeriods(q);
  const inPart = (s: Session) => { const t = hm(s.start); return (!part || (part[1] === 'am' ? t < '12:00' : part[1] === 'pm' ? t >= '12:00' && t < '18:00' : t >= '18:00')) && (!ps || (s.periods[0] <= ps[1] && s.periods[1] >= ps[0])); };
  const all = env.day(date).filter(inPart).sort((a, b) => a.periods[0] - b.periods[0]), live = all.filter(s => !isCancelled(s));
  const exams = st.exams.filter(e => e.date === date && !part && !ps);
  const wk = st.calendar?.termStart ? weekOfDate(st.calendar.termStart, date) : null;
  // 日期已经写在上一行：不是今明后天时标题只说星期几，不重复
  const n = diffDays(date, today), what = (n >= -1 && n <= 2 ? dayLabel(date, today) : weekdayLabel(weekdayOf(date))) + (part ? part[2] : '') + (ps ? periodsText(ps) : '');
  return {
    kicker: [`${monthDay(date)} ${weekdayLabel(weekdayOf(date))}`, wk && wk >= 1 && wk <= (st.calendar?.weeks ?? 30) ? `第 ${wk} 周` : ''].filter(Boolean).join(' · '),
    title: live.length ? `${what}有 ${live.length} 节课` : `${what}没有课`,
    ...(live.length ? { sub: `${hm(live[0]!.start)} – ${live.map(s => hm(s.end)).sort().at(-1)}` } : {}),
    act: { go: 'link', url: 'superjlu://schedule/day/' + date },
    rows: [...exams.map(e => examRow(e, env.now)), ...all.map(sessionRow)],
  };
}
function roomAnswer(q: string, env: AskEnv): AskAnswer {
  const today = shDate(env.now), date = parseDate(q, today, env.state.calendar?.termStart) ?? today, part = partOf(q);
  const ps = env.state.periods, sel = parsePeriods(q) ?? (part ? runs(presets(ps).find(p => p.id === part[1])!.periods)[0] : undefined) ?? runs(defaultPeriods(ps, shMinutes(env.now), date === today))[0]!;
  return { kicker: '空教室', title: dayLabel(date, today) + ' ' + periodsText(sel), sub: '在教室页按这个时间查询', act: { go: 'link', url: `superjlu://rooms/find/${date}/${sel[0]}-${sel[1]}` }, rows: [] };
}
function gpaAnswer(env: AskEnv): AskAnswer | null {
  const t = env.gpa();
  if (!t || (t.gpa === null && t.weightedScore === null)) return null;
  return { kicker: '平均学分绩点 · ' + env.ruleLabel(), title: t.gpa === null ? '—' : t.gpa.toFixed(3), big: true, sub: [t.weightedScore === null ? '' : '加权平均分 ' + t.weightedScore.toFixed(2), `${t.credits} 学分`, `${t.courses} 门`].filter(Boolean).join(' · '), act: { go: 'tab', tab: 'grades' }, rows: [] };
}
function examAnswer(env: AskEnv): AskAnswer | null {
  const vs = sortExams(pendingExams(env.state.exams, env.now).map(e => examView(e, env.now))), v = vs[0];
  if (!v) return env.state.exams.length ? { kicker: '考试', title: '没有待考的考试', act: { go: 'tab', tab: 'exams' }, rows: [] } : null;
  return { kicker: '下一场考试 · ' + (v.phase === 'unscheduled' ? '时间待定' : v.big + ' ' + v.unit), title: v.exam.name, sub: [v.when, v.exam.place, v.exam.seat ? '座位 ' + v.exam.seat : ''].filter(Boolean).join(' · '), color: colorOf(env.state.slots, v.exam.name), act: { go: 'tab', tab: 'exams' }, rows: vs.slice(1, 5).map(x => examRow(x.exam, env.now)) };
}
function creditAnswer(env: AskEnv): AskAnswer | null {
  const c = env.state.completion;
  if (!c) return null;
  const left = Math.max(0, +(c.totalRequired - c.totalEarned).toFixed(1));
  return { kicker: '已修学分', title: `${c.totalEarned} / ${c.totalRequired}`, big: true, sub: left ? `还差 ${left} 学分` : '已修满', act: { go: 'tab', tab: 'academic' },
    rows: c.groups.filter(g => g.required > g.earned).slice(0, 4).map(g => ({ key: 'g' + g.code, icon: 'academic', title: g.name, sub: `${g.earned} / ${g.required} 学分`, value: '还差 ' + +(g.required - g.earned).toFixed(1), act: { go: 'tab', tab: 'academic' } })) };
}
function nowAnswer(env: AskEnv): AskAnswer | null {
  if (!env.state.slots.length) return null;
  const i = nowInfo(env.next(), env.now, env.currentWeek());
  return { kicker: i.label, title: i.title, ...(i.sub ? { sub: i.sub } : {}), ...(i.session ? { color: courseKey(i.session.color, i.session.name), act: { go: 'session', s: i.session } as AskAct } : {}), rows: [] };
}

/** 操作与页面：[标题, 关键词, 图标, 动作]；按登录状态与当前外观取舍。 */
function commands(st: AppState): AskRow[] {
  const link = (p: string): AskAct => ({ go: 'link', url: 'superjlu://' + p }), tab = (t: TabId): AskAct => ({ go: 'tab', tab: t }), cmd = (c: Extract<AskAct, { go: 'cmd' }>['cmd']): AskAct => ({ go: 'cmd', cmd: c });
  const all: [string, string, IconName, AskAct, boolean?][] = [
    ['课表', '课程表 上课 kebiao schedule', 'schedule', tab('schedule')], ['成绩', '绩点 分数 chengji gpa', 'grades', tab('grades')], ['考试', '考场 kaoshi exam', 'exams', tab('exams')],
    ['学业', '学分 毕业 培养方案 xueye', 'academic', tab('academic')], ['教室', '空教室 自习 jiaoshi', 'rooms', tab('rooms')], ['通知', '公告 oa tongzhi', 'notices', tab('notices')], ['更多与设置', '设置 账号 字号 提醒 上课提醒 导入 shezhi settings', 'more', tab('more')],
    ['同步教务数据', '刷新 更新 tongbu sync', 'sync', cmd('sync'), !!st.account], ['登录', '账号 denglu login', 'user', cmd('login'), !st.account],
    ['添加课程', '加课 新增 自定义', 'plus', cmd('add-course')], ['通知频道与订阅', '关键词 学院 频道', 'sliders', { go: 'push', tab: 'notices', route: { name: 'manage' } }],
    ['切换到深色外观', '主题 夜间 暗色 黑色 dark', 'moon', cmd('theme:dark'), st.prefs.theme !== 'dark'], ['切换到浅色外观', '主题 白天 亮色 light', 'sun', cmd('theme:light'), st.prefs.theme !== 'light'], ['外观跟随系统', '主题 自动 auto', 'monitor', cmd('theme:system'), st.prefs.theme !== 'system'],
    ['检测连接', '网络 vpn 校园网 连不上', 'globe', link('more/network')], ['小组件', '桌面 锁屏 widget', 'pin', link('more/widgets')], ['关于', '版本 更新 许可', 'info', link('more/about')], ['隐私说明', '数据 权限', 'lock', link('more/privacy')],
  ];
  return all.filter(c => c[4] !== false).map(([title, kw, icon, act]) => ({ key: 'x' + title, title, sub: kw, icon, act }));
}

const norm = (s: string) => s.toLowerCase().replace(/[\s·（）()【】\[\]《》「」]/g, '');
/** 每个词都要出现；名称开头 > 名称包含 > 其他字段。0 = 不匹配。 */
export function score(words: readonly string[], name: string, rest = ''): number {
  const n = norm(name), r = norm(rest);
  let s = 0;
  for (const w of words) { const k = n.startsWith(w) ? 3 : n.includes(w) ? 2 : r.includes(w) ? 1 : 0; if (!k) return 0; s += k; }
  return s;
}
const top = <T,>(xs: readonly T[], f: (x: T) => number, n: number) => xs.map(x => [x, f(x)] as const).filter(x => x[1] > 0).sort((a, b) => b[1] - a[1]).slice(0, n).map(x => x[0]);

function search(q: string, env: AskEnv): AskGroup[] {
  const words = q.split(/\s+/).map(norm).filter(Boolean), st = env.state;
  if (!words.length) return [];
  const names = new Map<string, typeof st.slots>();
  for (const s of st.slots) (names.get(s.name) ?? names.set(s.name, []).get(s.name)!).push(s);
  const courses = top([...names], ([n, ss]) => score(words, n, ss.map(s => s.teacher + ' ' + s.place).join(' ')), 5).map(([n, ss]): AskRow => ({ key: 'c' + n, title: n, sub: [...new Set(ss.map(s => `${weekdayLabel(s.weekday)} ${periodsText(s.periods)}${s.place ? ' ' + s.place : ''}`))].slice(0, 2).join('，'), ...(ss[0]!.teacher ? { value: ss[0]!.teacher } : {}), color: courseKey(ss[0]!.color, n), act: { go: 'course', name: n } }));
  const exams = top(st.exams, e => score(words, e.name, e.place), 3).map(e => examRow(e, env.now));
  const grades = top(st.grades, g => score(words, g.name, g.term), 4).map((g): AskRow => ({ key: 'g' + g.key, icon: 'grades', title: g.name, sub: `${g.term} · ${g.credit} 学分`, value: g.scoreText, act: { go: 'link', url: 'superjlu://grades/find?q=' + encodeURIComponent(g.name) } }));
  const notices = env.notices(q.trim()).slice(0, 4).map((n): AskRow => ({ key: 'n' + n.id, icon: 'notices', title: n.title, sub: [n.dept, n.publishedAt ? monthDay(n.publishedAt) : ''].filter(Boolean).join(' · '), act: { go: 'push', tab: 'notices', route: { name: 'detail', params: { id: n.id } } } }));
  const cmds = top(commands(st), c => score(words, c.title, c.sub), 4).map(({ sub: _, ...c }): AskRow => c);
  return [{ label: '课程', rows: courses }, { label: '考试', rows: exams }, { label: '成绩', rows: grades }, { label: '通知', rows: notices }, { label: '操作', rows: cmds }].filter(g => g.rows.length);
}

export function ask(raw: string, env: AskEnv): AskResult {
  const q = raw.trim().slice(0, 80), st = env.state;
  if (!q) {
    const now = nowAnswer(env), exam = pendingExams(st.exams, env.now).length ? examAnswer(env) : null;
    const rows = [now, exam].flatMap((a, i): AskRow[] => (a?.act ? [{ key: 'h' + i, title: a.title, sub: [a.kicker, a.sub].filter(Boolean).join(' · '), ...(a.color && !i ? { color: a.color } : { icon: 'exams' as const }), act: a.act }] : []));
    const quick = commands(st).filter(c => c.act.go === 'cmd' && c.act.cmd !== 'theme:system' && c.act.cmd !== (env.dark ? 'theme:dark' : 'theme:light')).slice(0, 3).map(({ sub: _, ...c }): AskRow => c);
    return { answer: null, groups: [{ label: '接下来', rows }, { label: '操作', rows: quick }].filter(g => g.rows.length) };
  }
  const today = shDate(env.now), date = parseDate(q, today, st.calendar?.termStart), hits = search(q, env);
  const answer = /教室|自习/.test(q) ? roomAnswer(q, env)
    : /绩点|均分|平均分|加权|gpa/i.test(q) ? gpaAnswer(env)
    : /考试|考场|待考/.test(q) && !date ? examAnswer(env)
    : /学分|毕业/.test(q) ? creditAnswer(env)
    : /下一?节|下课|正在|现在|接下来/.test(q) ? nowAnswer(env)
    : st.slots.length && (date || partOf(q) || parsePeriods(q)) ? dayAnswer(q, date ?? today, env) : null;
  return { answer, groups: hits };
}

/** 空输入时的示例：只列当下答得出来的。 */
export function examples(st: AppState): string[] {
  return [st.slots.length ? '明天' : '', st.slots.length ? '周五下午' : '', st.account && !st.demo ? '空教室 5-6节' : '', st.grades.length ? '绩点' : '', st.exams.length ? '考试' : '', st.completion ? '学分' : ''].filter(Boolean);
}
