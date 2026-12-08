import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import fc from 'fast-check';
import { parseAdjustment, parseCampusAdjustment, parseCalendar, parseCourse, parseExam, parseGrades, parsePeriods, examStatus } from '../../src/jwxt/rows.ts';

test('ui-B13/core-B32/B33：考试在结束前显示进行中，仅有日期时不伪造时间', () => {
  const exam = parseExam({ KCM: '数学', KSSJMS: '2026-09-08 10:10-12:10(星期二)' })!;
  assert.equal(examStatus(exam, '2026-09-08T11:00:00'), 'ongoing');
  assert.equal(examStatus(exam, '2026-09-08T12:10:00'), 'finished');
  const unscheduled = parseExam({ KCM: '数学', KSRQ: '2026-09-08' })!;
  assert.equal(unscheduled.date, '2026-09-08');
  assert.equal(unscheduled.start, null);
});

test('教务字段类型混合时，各行解析器接受任意 JSON 输入行', () => {
  fc.assert(fc.property(fc.dictionary(fc.constantFrom('KCM', 'SKZC', 'XSKZC', 'XSKXQ', 'KSJC', 'SKXQ', 'JSJC', 'XF', 'ZCJ', 'KSSJMS', 'KSRQ', 'XQKSRQ', 'KSSJ', 'JSSJ'), fc.jsonValue()), row => {
    parseCourse(row);
    parseGrades([row]);
    parseExam(row);
    parseAdjustment(row);
    const campus = parseCampusAdjustment(row);
    if (campus?.campus) assert.equal(campus.old?.weeks.length, campus.replacement?.weeks.length);
    parseCalendar(row, 'T');
    parsePeriods([row]);
  }));
});

test('R4-UI P3-8：缺少考试任务号时，有教学班的考试改期保持 ID', () => {
  const row = { KCM: '数学', KCH: 'math', JXBID: 'class-a', XNXQDM: '2026-2027-1',
    KSMC: '期末', KSSJMS: '2026-09-08 10:10-12:10', JASMC: '一教', ZWH: '1' };
  const original = parseExam(row)!;
  const moved = parseExam({ ...row, KSSJMS: '2026-09-09 13:00-15:00', JASMC: '二教', ZWH: '2' })!;
  assert.notEqual(original.start, moved.start);
  assert.equal(original.id, moved.id);
  assert.notEqual(original.id, parseExam({ ...row, JXBID: 'class-b' })?.id);
  assert.notEqual(original.id, parseExam({ ...row, KSMC: '补考' })?.id);
  assert.equal(parseExam({ ...row, KSRWID: 'school-id' })?.id, 'school-id');
});
