// 课表纯逻辑：node --test（Node 类型剥离直接跑 .ts）。v1 向量移植自 tests/js_swipe_widget_test.js 与 tests/js_schedule_edit_test.js。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blankSeed, clampWeek, courseKey, dragAxis, maxPeriod, nowInfo, nowLine, occupied, periodsText, placeSessions, pageDecision, timeRange, weekCount, weekDates, weekOfDate, weeksText } from '../../src/pages/schedule/logic.ts';
import type { Period, Session } from '../../src/types.ts';
import { rng } from './prng.ts';

const PERIODS: Period[] = [['08:00', '08:45'], ['08:55', '09:40'], ['10:00', '10:45'], ['10:55', '11:40'], ['13:30', '14:15'], ['14:25', '15:10'], ['15:30', '16:15'], ['16:25', '17:10'], ['18:30', '19:15'], ['19:25', '20:10'], ['20:20', '21:05']].map(([start, end], i) => ({ n: i + 1, start: start!, end: end! }));
const S = (o: Partial<Session> & { date: string; periods: [number, number] }): Session => ({ slotId: 'x', start: '', end: '', week: 8, name: '课', place: '', teacher: '', color: 'c0', ...o });

// 2026-12 重设计：跟手分页。拖过一半就翻（任意速度）；没过一半时沿用 v1 kbSwipe 的快划阈值（≥ 120px 且 ≥ 35% 宽、≥ 0.3 px/ms）
test('翻周判定（跟手分页）：过半即翻；快划沿用 v1 阈值；斜划、竖滑、轻扫回弹', () => {
  assert.equal(pageDecision(-200, 10, -300, 400), 1); // 过半
  assert.equal(pageDecision(200, -10, 0, 400), -1); // 过半后停住再松手也翻
  assert.equal(pageDecision(-150, 0, -800, 400), 1); // 没过半，但够远够快
  assert.equal(pageDecision(-150, 0, -200, 400), 0); // 没过半且慢
  assert.equal(pageDecision(-150, 0, 800, 400), 0); // 甩回去了
  assert.equal(pageDecision(-90, 0, -3000, 400), 0); // 轻扫：再快也不够远
  assert.equal(pageDecision(-130, 0, -900, 400), 0); // < 35% × 400
  assert.equal(pageDecision(-200, 100, -900, 400), 0); // 斜划
  assert.equal(pageDecision(-10, -300, 0, 400), 0); // 竖滑
  assert.equal(pageDecision(0, 0, 0, 400), 0);
  assert.equal(pageDecision(-125, 0, -900, 0), 0);
  assert.equal(pageDecision(-130, 0, -900, 0), 1);
});

test('翻周判定性质：竖向为主、短距离永不翻周；没过半的慢拖不翻；翻周方向与 dx 相反', () => {
  const r = rng(7);
  for (let i = 0; i < 20000; i++) {
    const w = 200 + r() * 1200, dx = (r() - 0.5) * 2 * w, dy = (r() - 0.5) * 2 * w, v = (r() - 0.5) * 4000;
    const d = pageDecision(dx, dy, v, w), ax = Math.abs(dx);
    if (Math.abs(dy) * 2.5 >= ax || ax < Math.min(w / 2, Math.max(120, 0.35 * w))) assert.equal(d, 0, JSON.stringify({ dx, dy, v, w }));
    if (ax < w / 2 && Math.abs(v) < 300) assert.equal(d, 0, JSON.stringify({ dx, dy, v, w }));
    if (ax >= w / 2 && Math.abs(dy) * 2.5 < ax) assert.notEqual(d, 0);
    if (d !== 0) assert.equal(d, dx < 0 ? 1 : -1);
  }
});

test('拖动轴判定：10px 内不判定，水平需明显占优', () => {
  assert.equal(dragAxis(5, 5), null);
  assert.equal(dragAxis(30, 10), 'x');
  assert.equal(dragAxis(12, 10), 'y');
  assert.equal(dragAxis(0, 40), 'y');
});

test('空白格种子：v1 kbBlankSeed 向量（ui-B1 的逻辑部分）', () => {
  const occ = occupied([S({ date: '2026-10-28', periods: [1, 2] }), S({ date: '2026-10-28', periods: [5, 5] })]); // 2026-10-28 是周三
  assert.deepEqual(blankSeed(3, 3, occ, 6, 11), { weekday: 3, periods: [3, 4], weeks: [6] });
  assert.deepEqual(blankSeed(3, 4, occ, 6, 11), { weekday: 3, periods: [3, 4], weeks: [6] });
  assert.equal(blankSeed(3, 1, occ, 6, 11), null);
  assert.equal(blankSeed(3, 5, occ, 6, 11), null);
  assert.deepEqual(blankSeed(3, 6, occ, 6, 11), { weekday: 3, periods: [6, 6], weeks: [6] });
  assert.deepEqual(blankSeed(1, 11, occ, 6, 11), { weekday: 1, periods: [11, 11], weeks: [6] });
  assert.equal(blankSeed(0, 1, occ, 6, 11), null);
  assert.equal(blankSeed(1, 1, occ, 0, 11), null);
  assert.equal(blankSeed(NaN, 1, occ, 1, 11), null, 'v1 的 B1 正是 NaN 静默返回 null');
});

test('停课的课不占格子', () => {
  const occ = occupied([S({ date: '2026-10-26', periods: [1, 2], adjusted: { kind: 'cancelled', detail: '' } })]);
  assert.equal(occ.size, 0);
});

test('周次文案：v1 kbWeeks 向量', () => {
  assert.equal(weeksText([5, 1, 2, 3, 8, 9, 12]), '第1-3、5、8-9、12周');
  assert.equal(weeksText([]), '');
  assert.equal(weeksText([1, 3, 5, 7]), '第1-7周（单周）');
  assert.equal(weeksText([2, 4, 6]), '第2-6周（双周）');
  assert.equal(weeksText([1, 3]), '第1、3周');
  assert.equal(periodsText([1, 2]), '第1-2节');
  assert.equal(periodsText([5, 5]), '第5节');
  assert.equal(timeRange(PERIODS, [3, 4]), '10:00–11:40');
});

test('周次与日期：按上海日期计算，不受设备时区影响', () => {
  assert.deepEqual(weekDates('2026-09-07', 8).slice(0, 2), ['2026-10-26', '2026-10-27']);
  assert.equal(weekDates('2026-09-07', 8)[6], '2026-11-01');
  assert.equal(weekOfDate('2026-09-07', '2026-10-27'), 8);
  assert.equal(weekOfDate('2026-09-07', '2026-09-06'), 0);
  assert.equal(weekCount({ termId: 't', termName: 'n', termStart: '2026-09-07', weeks: 20, source: 'school' }, []), 20);
  assert.equal(weekCount(null, []), 16);
  assert.equal(clampWeek(0, 20), 1);
  assert.equal(clampWeek(25, 20), 20);
});

test('重叠的课并排分列，不重叠的各占整格', () => {
  const p = placeSessions([
    S({ name: 'A', date: '2026-10-26', periods: [1, 2] }),
    S({ name: 'B', date: '2026-10-26', periods: [2, 3] }),
    S({ name: 'C', date: '2026-10-26', periods: [5, 6] }),
    S({ name: 'D', date: '2026-10-27', periods: [1, 2] }),
  ]);
  const by = Object.fromEntries(p.map(x => [x.s.name, x]));
  assert.deepEqual([by.A!.col, by.A!.cols, by.B!.col, by.B!.cols], [0, 2, 1, 2]);
  assert.deepEqual([by.C!.cols, by.D!.cols, by.D!.weekday], [1, 1, 2]);
});

test('重叠分列性质：同列的课时间不相交', () => {
  const r = rng(11);
  for (let n = 0; n < 300; n++) {
    const list = Array.from({ length: 1 + Math.floor(r() * 12) }, (_, i) => { const a = 1 + Math.floor(r() * 11); return S({ name: 'k' + i, date: '2026-10-26', periods: [a, Math.min(12, a + Math.floor(r() * 3))] }); });
    const placed = placeSessions(list);
    assert.equal(placed.length, list.length);
    for (const a of placed) for (const b of placed) if (a !== b && a.col === b.col) assert.ok(a.to < b.from || b.to < a.from);
    for (const a of placed) assert.ok(a.col < a.cols);
  }
});

test('正在上 / 下一节文案（上海时间，与 v1 nextClassLabel 一致）', () => {
  const now = new Date('2026-10-27T10:20:00+08:00'); // 周二 10:20
  const cur = S({ name: '概率论与数理统计', place: '经信楼D402', date: '2026-10-27', start: '2026-10-27T10:00:00', end: '2026-10-27T11:40:00', periods: [3, 4] });
  const a = nowInfo(cur, now, 8);
  assert.equal(a.kind, 'now');
  assert.equal(a.sub, '第3-4节 · 经信楼D402 · 还剩 80 分钟');
  assert.ok(Math.abs(a.progress - 0.2) < 1e-9);
  const tomorrow = nowInfo(S({ name: '数据库系统', date: '2026-10-28', start: '08:00', end: '09:40', periods: [1, 2] }), now, 8);
  assert.equal(tomorrow.sub, '明天 08:00 · 第1-2节');
  const later = nowInfo(S({ name: 'X', date: '2026-10-30', start: '08:00', end: '09:40', periods: [1, 2], place: 'P' }), now, 8);
  assert.equal(later.sub, '周五 08:00 · 第1-2节 · P');
  const nextWeek = nowInfo(S({ name: 'X', date: '2026-11-02', start: '08:00', end: '09:40', periods: [1, 2], week: 9 }), now, 8);
  assert.equal(nextWeek.sub, '第9周 周一 08:00 · 第1-2节');
  assert.equal(nowInfo(null, now, 8).title, '本学期没有更多课程');
});

test('当前时间线位置', () => {
  assert.equal(nowLine(PERIODS, 7 * 60), null);
  assert.equal(nowLine(PERIODS, 8 * 60), 0);
  assert.ok(Math.abs(nowLine(PERIODS, 10 * 60 + 20)! - (2 + 20 / 45)) < 1e-9);
  assert.equal(nowLine(PERIODS, 9 * 60 + 50), 2, '课间对齐到下一节开头');
  assert.equal(nowLine(PERIODS, 22 * 60), null);
  assert.equal(maxPeriod(PERIODS, []), 11);
  assert.equal(maxPeriod(PERIODS, [S({ date: '2026-10-26', periods: [12, 13] })]), 13);
});

test('课程色映射：键原样保留、hex 映射到最近色相、任意字符串稳定哈希', () => {
  assert.equal(courseKey('c7'), 'c7');
  assert.equal(courseKey('c12', 'x').startsWith('c'), true);
  assert.equal(courseKey('#4E82C3'), 'c0'); // 蓝 255°
  assert.equal(courseKey('#9b503f'), courseKey('#9b503f'));
  // 核心默认的 7 个自动配色视为“未指定”：按课程名分散到 12 色，不再按色相挤在暖色几个键上
  const names = ['数据结构', '计算机网络', '数据库系统', '大学英语', '马克思主义基本原理', '概率论与数理统计', '操作系统', '创新实践', '软件工程', '算法设计与分析', '体育（羽毛球）', '形势与政策'];
  const auto = ['#9b503f', '#566f5d', '#615995', '#906822', '#466d8b', '#9b516f', '#845e41'];
  const byName = new Set(names.map((n, i) => courseKey(auto[i % auto.length], n)));
  const byHue = new Set(auto.map(h => courseKey(h)));
  assert.ok(byName.size >= 8, '12 门课分到 ' + byName.size + ' 种颜色');
  assert.ok(byName.size > byHue.size);
  assert.equal(courseKey('#9B503F', '高数'), courseKey('#9b503f', '高数'));
  assert.match(courseKey('#888888', '高数'), /^c\d+$/);
  assert.equal(courseKey('', '高数'), courseKey('', '高数'));
  const r = rng(3);
  for (let i = 0; i < 2000; i++) {
    const hex = '#' + Math.floor(r() * 0xffffff).toString(16).padStart(6, '0');
    assert.match(courseKey(hex), /^c(\d|1[01])$/);
  }
});
