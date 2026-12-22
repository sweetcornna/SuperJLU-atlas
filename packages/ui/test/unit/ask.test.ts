// 搜索解析（app/ask.ts）：日期、节次、直接给数的问题、按名称匹配。全部按上海日期计算，三个时区各跑一遍（scripts/test.mjs）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ask, examples, parseDate, parsePeriods, score, type AskEnv } from '../../src/app/ask.ts';
import { addDays, diffDays } from '../../src/app/time.ts';
import type { AppState, Session } from '../../src/types.ts';

const TODAY = '2026-10-27'; // 周二，第 8 周
const START = '2026-09-07';
const NOW = new Date('2026-10-27T10:20:00+08:00');

test('日期：相对日、星期、月日、几号、第几周', () => {
  const d = (q: string) => parseDate(q, TODAY, START);
  for (const [q, want] of [['今天', TODAY], ['明天的课', '2026-10-28'], ['明晚', '2026-10-28'], ['后天', '2026-10-29'], ['大后天', '2026-10-30'], ['昨天', '2026-10-26'],
    ['周二', TODAY], ['周三下午', '2026-10-28'], ['星期天', '2026-11-01'], ['周一', '2026-11-02'], ['本周一', '2026-10-26'], ['下周一', '2026-11-02'], ['下下周三', '2026-11-11'], ['上周五', '2026-10-23'],
    ['12月25日', '2026-12-25'], ['12/25', '2026-12-25'], ['3月2日', '2027-03-02'], ['30号', '2026-10-30'], ['5号', '2026-11-05'],
    ['第9周周一', '2026-11-02'], ['第 1 周日', '2026-09-13'], ['数据结构', null], ['空教室 3-4节', null], ['13月40日', null]] as const) assert.equal(d(q), want, q);
});
test('日期性质：单说星期几总落在今天起 7 天内；带“下”的恰好在下一周', () => {
  for (let i = 0; i < 400; i++) {
    const today = addDays('2026-01-01', i);
    for (const w of '一二三四五六日') {
      const n = diffDays(parseDate('周' + w, today)!, today);
      assert.ok(n >= 0 && n < 7, today + ' 周' + w + ' ' + n);
      const m = diffDays(parseDate('下周' + w, today)!, today);
      assert.ok(m >= 1 && m <= 13, today + ' 下周' + w + ' ' + m);
    }
  }
});
test('节次：起止、单节；越界与颠倒不认', () => {
  assert.deepEqual(parsePeriods('空教室 3-4节'), [3, 4]);
  assert.deepEqual(parsePeriods('第5～8 节'), [5, 8]);
  assert.deepEqual(parsePeriods('第 9 节'), [9, 9]);
  for (const q of ['4-3节', '14-16节', '0节', '明天', '3-4']) assert.equal(parsePeriods(q), null, q);
});
test('匹配：每个词都要出现，名称开头 > 名称包含 > 其他字段；忽略空格与括号', () => {
  assert.ok(score(['数据'], '数据结构') > score(['结构'], '数据结构'));
  assert.ok(score(['结构'], '数据结构') > score(['李'], '数据结构', '李老师'));
  assert.equal(score(['数据', '王'], '数据结构', '李老师'), 0);
  assert.ok(score(['羽毛球'], '体育（羽毛球）') > 0);
});

const session = (over: Partial<Session>): Session => ({ slotId: 'a', date: '2026-10-28', start: '08:00', end: '09:40', week: 8, name: '数据库系统', place: '计算机楼204', teacher: '吴老师', periods: [1, 2], color: 'c9', ...over });
const idle = { status: 'idle', at: null } as const;
function env(over: Partial<AppState> = {}, day: Session[] = []): AskEnv {
  const state = {
    demo: false, account: { username: 'u' }, calendar: { termId: 't', termName: '', termStart: START, weeks: 18, source: 'school' }, periods: [],
    slots: [{ id: 'a', name: '数据库系统', teacher: '吴老师', place: '计算机楼204', weekday: 3, periods: [1, 2], weeks: [8], color: 'c9', source: 'school' }],
    exams: [], grades: [], notices: [], completion: null, prefs: { theme: 'light' }, sync: { schedule: idle }, ...over,
  } as unknown as AppState;
  return { now: NOW, state, day: () => day, next: () => day[0] ?? null, currentWeek: () => 8, gpa: () => null, ruleLabel: () => '吉大旧版', notices: () => [] };
}

test('某天的课：按上午 / 下午 / 节次过滤，停课的列出来但不计数', () => {
  const day = [session({ slotId: 'b', start: '18:30', end: '20:10', periods: [9, 10], name: '实验' }), session({}), session({ slotId: 'c', start: '15:30', end: '17:10', periods: [7, 8], name: '体育', adjusted: { kind: 'cancelled', detail: '' } })];
  const a = ask('明天', env({}, day)).answer!;
  assert.equal(a.title, '明天有 2 节课');
  assert.equal(a.kicker, '10月28日 周三 · 第 8 周');
  assert.deepEqual(a.rows.map(r => [r.title, r.value]), [['数据库系统', '08:00'], ['体育', '停课'], ['实验', '18:30']]);
  assert.deepEqual(a.act, { go: 'link', url: 'superjlu://schedule/day/2026-10-28' });
  assert.equal(ask('明天下午', env({}, day)).answer!.title, '明天下午没有课');
  assert.equal(ask('明天晚上', env({}, day)).answer!.title, '明天晚上有 1 节课');
  assert.equal(ask('明天 1-2节', env({}, day)).answer!.rows.length, 1);
  const far = ask('周五下午', env({}, [session({ date: '2026-10-30', start: '15:30', end: '17:10', periods: [7, 8] })])).answer!;
  assert.deepEqual([far.kicker, far.title], ['10月30日 周五 · 第 8 周', '周五下午有 1 节课'], '日期不重复写');
});
test('空教室：带日期与节次打开教室页；不写节次时有默认值；从不在搜索里联网', () => {
  const act = (q: string) => (ask(q, env()).answer!.act as { url: string }).url;
  assert.equal(act('空教室 3-4节'), 'superjlu://rooms/find/2026-10-27/3-4');
  assert.equal(act('明天下午空教室'), 'superjlu://rooms/find/2026-10-28/5-8');
  assert.match(act('自习'), /^superjlu:\/\/rooms\/find\/2026-10-27\/\d+-\d+$/);
});
test('绩点、学分、考试：有数据才回答，没有就退回普通匹配', () => {
  assert.equal(ask('绩点', env()).answer, null);
  const gpa = { ...env(), gpa: () => ({ gpa: 3.5331, weightedScore: 86.4, credits: 78, courses: 29 }) as never };
  assert.equal(ask('我的绩点', gpa).answer!.title, '3.533');
  assert.equal(ask('学分', env()).answer, null);
  const c = { plan: '', totalRequired: 165, totalEarned: 51, fetchedAt: '', groups: [{ code: 'g', name: '通识', required: 21, earned: 12, inProgress: 0, courses: [], children: [] }, { code: 'h', name: '满', required: 2, earned: 2, inProgress: 0, courses: [], children: [] }] };
  const r = ask('学分', env({ completion: c })).answer!;
  assert.equal(r.title, '51 / 165');
  assert.deepEqual(r.rows.map(x => x.value), ['还差 9']);
  assert.equal(ask('考试', env()).answer, null);
  const exams = [{ id: '2', name: '后考', date: '2026-12-01', start: '08:00', end: '10:00', place: 'B', status: 'upcoming' }, { id: '1', name: '先考', date: '2026-11-03', start: '08:00', end: '10:00', place: 'A', status: 'upcoming' }, { id: '0', name: '考过', date: '2026-10-01', start: '08:00', end: '10:00', place: 'A', status: 'finished' }];
  const x = ask('下一场考试', env({ exams: exams as never })).answer!;
  assert.equal(x.title, '先考');
  assert.equal(x.kicker, '下一场考试 · 7 天后');
  assert.deepEqual(x.rows.map(e => e.title), ['后考']);
});
test('按名称、教师、地点找课；操作按关键词找，并跟随登录状态与当前外观', () => {
  for (const q of ['数据库', '吴老师', '计算机楼204']) assert.equal(ask(q, env()).groups.find(g => g.label === '课程')?.rows[0]?.title, '数据库系统', q);
  const cmd = (q: string, e = env()) => ask(q, e).groups.find(g => g.label === '操作')?.rows.map(r => r.title) ?? [];
  assert.deepEqual(cmd('夜间'), ['切换到深色外观']);
  assert.deepEqual(cmd('同步'), ['同步教务数据']);
  assert.deepEqual(cmd('同步', env({ account: null })), []);
  assert.ok(cmd('登录', env({ account: null })).includes('登录'));
  assert.ok(!cmd('登录').includes('登录'));
});
test('空输入：先列接下来的课；示例只给当下答得出来的', () => {
  const r = ask('  ', env({}, [session({})]));
  assert.equal(r.answer, null);
  assert.equal(r.groups[0]!.rows[0]!.title, '数据库系统');
  assert.deepEqual(examples(env().state), ['明天', '周五下午', '空教室 5-6节']);
  assert.deepEqual(examples(env({ slots: [], account: null }).state), []);
});
test('模糊：任意输入不抛异常；内部链接只含允许的字符', () => {
  const words = ['明天', '空教室', '3-4节', '第99周', '周八', '13月', '%', '\u0000', '(', '[', '🎓', '绩点', '下午', '-', '节', '0', '考试', '学分', ' '];
  let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let i = 0; i < 3000; i++) {
    const q = Array.from({ length: 1 + Math.floor(rnd() * 5) }, () => words[Math.floor(rnd() * words.length)]).join('');
    const r = ask(q, env({}, [session({})]));
    for (const a of [r.answer?.act, ...(r.answer?.rows ?? []).map(x => x.act)]) if (a?.go === 'link') assert.match(a.url, /^superjlu:\/\/[a-z]+(\/[a-z0-9-]+)*(\?q=[^\s]*)?$/, q);
  }
});
