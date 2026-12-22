// 日视图与此刻面板的纯逻辑：空档、阶段、倒计时、配色。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agenda, colorOf, countdown, courseKey, courseVars, phaseOf, spanText } from '../../src/pages/schedule/logic.ts';
import type { CourseSlot, Session } from '../../src/types.ts';

const T: Record<number, [string, string]> = { 1: ['08:00', '08:45'], 2: ['08:55', '09:40'], 3: ['10:00', '10:45'], 4: ['10:55', '11:40'], 5: ['13:30', '14:15'], 6: ['14:25', '15:10'], 7: ['15:30', '16:15'], 8: ['16:25', '17:10'] };
const s = (a: number, b: number, cancelled = false): Session => ({ slotId: a + '-' + b, date: '2026-10-27', start: T[a]![0], end: T[b]![1], week: 8, name: '课' + a, place: '', teacher: '', periods: [a, b], color: '', ...(cancelled ? { adjusted: { kind: 'cancelled' as const, detail: '' } } : {}) });
const shape = (xs: Session[]) => agenda(xs).map(x => (x.kind === 'gap' ? `空${x.from}-${x.to}` : x.s.slotId));

test('空档：空出整节才算；午休（节次相邻）不算；停课的课时间算空出来', () => {
  assert.deepEqual(shape([s(7, 8), s(1, 2)]), ['1-2', '空3-6', '7-8']);
  assert.deepEqual(shape([s(3, 4), s(5, 6)]), ['3-4', '5-6']);
  assert.deepEqual(shape([s(1, 2), s(3, 4, true), s(5, 6)]), ['1-2', '3-4', '空3-4', '5-6']);
  assert.deepEqual(shape([s(1, 4), s(2, 3), s(7, 8)]), ['1-4', '2-3', '空5-6', '7-8']);
  assert.deepEqual(shape([]), []);
});
test('阶段：开始前 / 上课中 / 结束后（按上海时间）', () => {
  const at = (t: string) => phaseOf(s(3, 4), Date.parse('2026-10-27T' + t + ':00+08:00'));
  assert.deepEqual([at('09:59'), at('10:00'), at('11:39'), at('11:40')], ['next', 'now', 'now', 'past']);
});
test('倒计时与时长文案', () => {
  assert.deepEqual([countdown(0), countdown(59), countdown(60), countdown(1439), countdown(1440)], [{ n: 1, unit: '分钟' }, { n: 59, unit: '分钟' }, { n: 1, unit: '小时' }, { n: 23, unit: '小时' }, null]);
  assert.deepEqual([spanText(45), spanText(120), spanText(230)], ['45 分钟', '2 小时', '3 小时 50 分钟']);
});
test('配色：同一门课处处同色；底、字、圆点取自同一个色键', () => {
  const slots = [{ name: '数据结构', color: 'c4' }] as unknown as CourseSlot[];
  assert.equal(colorOf(slots, '数据结构'), 'c4');
  assert.equal(colorOf([], '数据结构'), courseKey('', '数据结构'));
  for (let i = 0; i < 12; i++) assert.deepEqual(courseVars(('c' + i) as 'c0'), { '--c': `var(--c${i})`, '--c-ink': `var(--c${i}-ink)`, '--c-bar': `var(--c${i}-bar)` });
});
