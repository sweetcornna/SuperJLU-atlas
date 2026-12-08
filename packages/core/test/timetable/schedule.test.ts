import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import fc from 'fast-check';
import { attendance, defaultPeriods, parseWeeks, sessionsForWeek, slotFrom } from '../../src/timetable/index.ts';
import { applyOverlay, changeOverlay, readOverlay } from '../../src/timetable/overlay.ts';

test('core-B2：带周字的单双周仍按奇偶筛选', () => {
  assert.deepEqual(parseWeeks('第1-8单周、2-8（双周）'), [1, 2, 3, 4, 5, 6, 7, 8]);
  fc.assert(fc.property(fc.integer({ min: 1, max: 30 }), end => {
    assert.deepEqual(parseWeeks(`1-${end}单周`), Array.from({ length: Math.ceil(end / 2) }, (_, i) => i * 2 + 1));
  }));
});

test('ui-B1/ui-B16：空白格能在任意合法节次保存并恢复为具体课次', () => {
  const slot = slotFrom({ name: '实验', teacher: '', place: '', weekday: 3, periods: [13, 14], weeks: [2], source: 'user' });
  const op = changeOverlay([], [], { op: 'add', slot }, '00000001');
  const doc = readOverlay(JSON.stringify({ version: 2, terms: { term: op } }), 'term');
  const merged = applyOverlay([], doc.terms.term!);
  const days = sessionsForWeek(merged.slots, [], { termId: 'term', termName: 'term', termStart: '2026-09-07', weeks: 20, source: 'school' }, defaultPeriods, 2);
  assert.equal(days[0]?.date, '2026-09-16');
  assert.deepEqual(days[0]?.periods, [13, 14]);
  assert.ok(days[0]!.end > days[0]!.start);
  assert.deepEqual(attendance(days), days);
});
