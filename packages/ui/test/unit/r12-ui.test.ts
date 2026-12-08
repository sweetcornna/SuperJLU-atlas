// R12 前端审查的纯逻辑回归（三个时区各跑一遍）：
//   R12-UI4 只公布了日期、还没公布时段的考试，日期是今天或以后就计入待考（与核心 jwxt/exam-status.ts 的 pendingExam 同口径），
//           阶段仍是「时间待定」（不倒计时、不导出日历）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { examStatus, pendingExam } from '../../../core/src/jwxt/exam-status.ts';
import { examView, pendingExams } from '../../src/pages/exams/logic.ts';
import type { Exam } from '../../src/types.ts';

const X = (o: Partial<Exam>): Exam => ({ id: 'x', name: '数据结构', date: '2026-11-03', start: '2026-11-03T08:00', end: '2026-11-03T10:00', place: '逸夫楼A101', status: 'upcoming', ...o });
const tbd = (id: string, date: string | null) => X({ id, date, start: null, end: null, status: 'unscheduled' });
const at = (iso: string) => new Date(iso + '+08:00');
const list = [X({ id: 'timed' }), tbd('tbd-future', '2026-11-10'), tbd('tbd-today', '2026-11-03'), tbd('tbd-past', '2026-11-02'), tbd('no-date', null)];
const ids = (now: string) => pendingExams(list, at(now)).map(e => e.id);

test('R12-UI4 只公布日期的考试：今天或以后计入待考，已过日期、没有日期的不计入', () => {
  assert.deepEqual(ids('2026-11-03T07:50'), ['timed', 'tbd-future', 'tbd-today']);
  assert.deepEqual(ids('2026-11-03T00:10'), ['timed', 'tbd-future', 'tbd-today'], '按上海日期算「今天」（UTC 仍是 11 月 2 日）');
  assert.deepEqual(ids('2026-11-03T23:50'), ['tbd-future', 'tbd-today'], '有时段的按结束时间；只有日期的当天都算');
  assert.deepEqual(ids('2026-11-04T00:10'), ['tbd-future']);
});

test('R12-UI4 待考口径与核心 pendingExam 一致；阶段仍是「时间待定」，不倒计时', () => {
  for (const now of ['2026-11-03T07:50', '2026-11-03T09:00', '2026-11-03T23:50', '2026-11-04T00:10']) {
    const core = list.filter(e => pendingExam(examStatus(e, now), e.date, now.slice(0, 10))).map(e => e.id);
    assert.deepEqual(ids(now), core, now);
  }
  const v = examView(tbd('tbd-future', '2026-11-10'), at('2026-11-03T07:50'));
  assert.deepEqual([v.phase, v.big, v.unit, v.when], ['unscheduled', '待定', '时间未公布', '11月10日 周二 · 时间待定']);
});
