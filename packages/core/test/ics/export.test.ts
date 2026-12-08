import { strict as assert } from 'node:assert';
import { test } from 'node:test';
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
