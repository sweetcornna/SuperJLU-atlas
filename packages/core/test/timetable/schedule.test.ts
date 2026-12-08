import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import fc from 'fast-check';
import { exportIcs } from '../../src/ics/index.ts';
import { applyAdjustments, attendance, defaultPeriods, parseWeeks, sessionsForWeek, slotFrom } from '../../src/timetable/index.ts';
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

test('旧课表备份可合并显式与无学期修改，并保留按周隐藏', () => {
  const original = slotFrom({ name: '数学|A', teacher: '张', place: '一教', weekday: 2, periods: [1, 2], weeks: [1, 2, 3], source: 'school', classId: 'A1' });
  const doc = readOverlay(JSON.stringify({ version: 2, terms: {
    '': { ops: [{ id: 'remove02', op: 'hide', target: '数学|A|2|1-2', jxbid: 'A1', weeks: [2], base: { weeks: [1, 2, 3], location: '一教', teacher: '张' } }] },
    T: [{ id: 'add00001', op: 'add', course: { name: '自习', weekday: 3, start: 1, end: 2, weeks: [1], teacher: '', location: '' } }],
  } }), 'T');
  let ops = doc.terms.T!;
  const result = applyOverlay([original], ops);
  assert.equal(result.applied, 2);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.slots.map(slot => slot.weeks), [[1, 3], [1]]);
  const custom = result.slots.find(slot => slot.source === 'user')!;
  ops = changeOverlay(ops, result.slots, { op: 'edit', id: custom.id, patch: { place: '二教' } }, 'change01');
  assert.equal(ops.length, 2);
  assert.equal(applyOverlay([original], ops).slots[1]?.place, '二教');
});

test('REV3-5/10：倒序连调只保留最终课次，日历 UID 沿用原课', () => {
  const original = slotFrom({ name: '数学', classId: 'A', teacher: '', place: '一教', weekday: 1, periods: [1, 2], weeks: [1, 2], source: 'school' });
  const [first, second] = ([1, 3, 5] as const).slice(0, 2).map((_, i) => {
    const day = [1, 3, 5] as const;
    return { id: String(i), course: '数学', classId: 'A', label: '调课', appliedAt: `2026-09-0${i + 1}`,
      old: { weekday: day[i]!, periods: original.periods, weeks: [1] },
      replacement: { weekday: day[i + 1]!, periods: original.periods, weeks: [1] } };
  });
  const term = { termId: 'T', termName: 'T', termStart: '2026-09-07', weeks: 2, source: 'school' as const };
  const uid = (slots: typeof original[]) => exportIcs(sessionsForWeek(slots, [], term, defaultPeriods, 1), new Date(), 0, 'T').match(/^UID:.+/m)?.[0];
  const expected = uid([original]);
  const edited = applyOverlay([original], changeOverlay([], [original], { op: 'edit', id: original.id, patch: { place: '三教' } }, 'edit')).slots;
  const updated = slotFrom({ ...original, id: undefined, place: '二教', teacher: '不同教师' });
  const adjusted = applyAdjustments([original], [second!, first!]).slots;
  assert.deepEqual(adjusted.map(slot => [slot.weekday, slot.weeks]), [[1, [2]], [5, [1]]]);
  assert.deepEqual([uid(edited), uid([updated]), uid(adjusted)], [expected, expected, expected]);
});

test('REV3-10：改周次沿用课次 UID，导出的修改仍使用 v1 能读取的操作', () => {
  const original = slotFrom({ name: '数学', classId: 'A', teacher: '', place: '一教', weekday: 1, periods: [1, 2], weeks: [1, 2], source: 'school' });
  const term = { termId: 'T', termName: 'T', termStart: '2026-09-07', weeks: 3, source: 'school' as const };
  const uid = (slots: typeof original[]) => exportIcs(sessionsForWeek(slots, [], term, defaultPeriods, 1), new Date(), 0, 'T').match(/^UID:.+/m)?.[0];
  const ops = changeOverlay([], [original], { op: 'edit', id: original.id, patch: { weeks: [1, 3], place: '二教' } }, 'edit');
  const document = readOverlay(JSON.stringify({ version: 2, terms: { T: ops } }), 'T');
  const updated = applyOverlay([original], document.terms.T!).slots;
  assert.deepEqual(ops.map(op => op.op), ['hide', 'add']);
  assert.deepEqual(updated.map(slot => slot.weeks), [[1, 3]]);
  assert.equal(uid(updated), uid([original]));
});
