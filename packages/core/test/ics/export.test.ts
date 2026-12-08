import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import fc from 'fast-check';
import { exportIcs } from '../../src/ics/index.ts';

test('core-B4/B5/B6：导出内容可更新，中文按字节折行，高节次保留', () => {
  const session = {
    slotId: 'stable', date: '2026-09-07', start: '2026-09-07T21:15', end: '2026-09-07T22:50',
    week: 1, name: '课,程;\\\n' + '中文'.repeat(25), place: '实验室', teacher: '教师',
    periods: [12, 13] as [number, number], color: '#000000',
  };
  const a = exportIcs([session], new Date('2026-09-01'), 0, 'term');
  const b = exportIcs([session], new Date('2026-09-02'), 10, 'term');
  assert.equal(a.match(/^UID:.+/m)?.[0], b.match(/^UID:.+/m)?.[0]);
  assert.match(a, /BEGIN:VTIMEZONE/);
  assert.match(a, /SUMMARY:课\\,程\\;\\\\\\n/);
  assert.match(a, /DTEND;TZID=Asia\/Shanghai:20260907T225000/);
  assert.match(b, /TRIGGER:-PT10M/);
  assert.doesNotMatch(a, /VALARM/);
  assert.ok(a.split('\r\n').every(line => Buffer.byteLength(line) <= 75));
});

test('F-5：ICS 文本去除控制字符，保留制表、转义换行和 UTF-8 折行', () => {
  const check = (input: string) => {
    const text = exportIcs([{
      slotId: 'test', date: '2026-09-07', start: '2026-09-07T08:00', end: '2026-09-07T08:45',
      week: 1, name: input, place: '一教\u001b', teacher: '\u0000' + input, periods: [1, 1], color: 'c0',
    }], new Date('2026-09-01'), 0);
    const lines = text.split('\r\n');
    assert.ok(lines.every(line => !/[\x00-\x08\x0a-\x1f\x7f-\x9f]/.test(line) && Buffer.byteLength(line) <= 75));
    assert.equal(lines.filter(line => line === 'BEGIN:VEVENT').length, 1);
    return text.replace(/\r\n /g, '');
  };
  assert.match(check('甲\t乙\r\n丙\u000b\u007f\u009b丁'), /SUMMARY:甲\t乙\\n丙丁/);
  fc.assert(fc.property(fc.array(fc.oneof(fc.integer({ min: 0, max: 159 }).map(n => String.fromCharCode(n)),
    fc.constant('🙂'), fc.constant('\r\nBEGIN:VEVENT')), { maxLength: 120 }), parts => { check(parts.join('')); }),
  { seed: 9398, numRuns: 150 });
});

test('R3-14：缺节次时间只跳过该课次', () => {
  const session = { slotId: 'a', date: '2026-09-07', start: '2026-09-07T21:15', end: '2026-09-07T22:50',
    week: 1, name: '正常课程', place: '', teacher: '', periods: [12, 13] as [number, number], color: 'c0' };
  const skipped: string[] = [];
  const result = exportIcs([session, { ...session, name: '缺时刻课程', end: '' }], new Date('2026-09-01'), 0, '', item => skipped.push(item.name));
  assert.match(result, /SUMMARY:正常课程/);
  assert.deepEqual(skipped, ['缺时刻课程']);
});
