import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { parseExam, examStatus } from '../../src/jwxt/rows.ts';

test('ui-B13/core-B32/B33：考试在结束前显示进行中，仅有日期时不伪造时间', () => {
  const exam = parseExam({ KCM: '数学', KSSJMS: '2026-09-08 10:10-12:10(星期二)' })!;
  assert.equal(examStatus(exam, '2026-09-08T11:00:00'), 'ongoing');
  assert.equal(examStatus(exam, '2026-09-08T12:10:00'), 'finished');
  const unscheduled = parseExam({ KCM: '数学', KSRQ: '2026-09-08' })!;
  assert.equal(unscheduled.date, '2026-09-08');
  assert.equal(unscheduled.start, null);
});
