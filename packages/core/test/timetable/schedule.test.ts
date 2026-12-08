import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import fc from 'fast-check';
import { exportIcs } from '../../src/ics/index.ts';
import { applyAdjustments, attendance, defaultPeriods, parseWeeks, sessionsForWeek, slotFrom } from '../../src/timetable/index.ts';
import { changeOverlay } from '../../src/timetable/edit.ts';
import { applyOverlay, readOverlay } from '../../src/timetable/overlay.ts';
import { createSuperJLU } from '../../src/app.ts';
import { blankSaved, STATE_KEY } from '../../src/state.ts';
import { makeHost } from '../app/fake.ts';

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

test('C8-3：按课程身份隐藏的备份往返后只命中原教学班', () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 30 }), fc.integer({ min: 1, max: 7 }), (week, day) => {
    const weekday = day as 1 | 2 | 3 | 4 | 5 | 6 | 7;
    const course = { name: '数学', teacher: '', place: '一教', weekday, periods: [1, 2] as [number, number], weeks: [week] };
    const first = slotFrom({ ...course, source: 'school', classId: 'A' });
    const second = slotFrom({ ...course, source: 'school', classId: 'B' });
    const base = [first, second];
    const added = changeOverlay([], base, { op: 'add', slot: { ...course, place: '自习室' } }, 'personal');
    const edited = changeOverlay(added, applyOverlay(base, added).slots, { op: 'hide', id: first.id, weeks: [week] }, 'hide');
    const updated = slotFrom({ ...course, name: '高等数学', place: '二教', source: 'school', classId: 'A' });
    const { terms } = readOverlay(JSON.stringify({ version: 2, terms: { T: edited } }), 'T');
    assert.deepEqual(applyOverlay([updated, second], terms.T!).slots.map(slot => slot.id), [second.id, 'user:personal']);
  }));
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

const backupCourse = { name: '个人课', teacher: '老师', location: '一教', weekday: 1, start: 1, end: 2, weeks: [1] };
const backupAdd = { id: 'a', op: 'add', course: backupCourse };
const backupTarget = { id: 'e', target: '数学|1|1-2', weeks: null };

test('F-3：任一学期含非法备份字段时拒绝整个导入，不改已有课表或存档', async () => {
  const { host, values } = makeHost();
  const app = createSuperJLU(host);
  await app.schedule.importOverlay(JSON.stringify({ version: 1, ops: [backupAdd] }));
  const before = app.schedule.exportOverlay();
  const saved = structuredClone(values.get(STATE_KEY));
  for (const [field, invalid] of [
    ['颜色', { ...backupAdd, course: { name: '个人课', weekday: 1, start: 1, end: 2, weeks: [1], color: 123 } }],
    ['颜色', { ...backupAdd, course: { ...backupCourse, color: 'c12' } }],
    ['课程名', { ...backupAdd, course: { ...backupCourse, name: '课'.repeat(61) } }],
    ['星期', { ...backupAdd, course: { ...backupCourse, weekday: '1' } }],
    ['周次', { ...backupAdd, course: { ...backupCourse, weeks: [1, 31] } }],
    ['节次', { ...backupAdd, course: { ...backupCourse, end: 21 } }],
    ['备注', { ...backupAdd, course: { ...backupCourse, note: {} } }],
    ['课次', { ...backupAdd, origins: { 31: 'origin' } }],
    ['周次', { ...backupTarget, op: 'hide', weeks: [] }],
    ['教学班', { ...backupTarget, op: 'hide', jxbid: {} }],
    ['节次', { ...backupTarget, op: 'edit', set: { start: 2, end: 1 } }],
    ['教室', { ...backupTarget, op: 'edit', set: { location: 7 } }],
    ['字段', { ...backupTarget, op: 'edit', set: { unrelated: true } }],
  ] as const) {
    await assert.rejects(app.schedule.importOverlay(JSON.stringify({ terms: { T: [backupAdd, invalid] } })), new RegExp('第 2 条.*' + field));
    assert.equal(app.schedule.exportOverlay(), before);
    assert.deepEqual(values.get(STATE_KEY), saved);
  }
});

test('F-3：启动跳过缓存中损坏的修改并保留有效邻项', async () => {
  const { host, values } = makeHost();
  const valid = { ...backupAdd, id: 'valid', course: { ...backupCourse, color: 'c11' } };
  const bad = { ...backupAdd, id: 'bad', course: { ...backupCourse, color: 123 } };
  values.set(STATE_KEY, { ...blankSaved(), term: 'T', termStarts: { T: '2026-09-07' },
    overlay: { version: 2, terms: { T: [bad, valid] } } });
  const app = createSuperJLU(host);
  await app.init();
  assert.deepEqual(app.schedule.week(1).map(s => [s.slotId, s.color]), [['user:valid', 'c11']]);
  // 主 Agent 接线：normalizeSaved 清洗后，备份导出也不再含损坏项
  const exported = app.schedule.exportOverlay();
  assert.ok(!String(typeof exported === 'string' ? exported : JSON.stringify(exported)).includes('"bad"'));
});

test('R4-11：连续的整体调课依次移动同一课次并保留原标识', () => {
  const original = slotFrom({ name: '数学', classId: 'A', teacher: '', place: '一教', weekday: 1, periods: [1, 2], weeks: [1], source: 'school' });
  const pattern = (weekday: 1 | 6 | 7) => ({ weekday, periods: original.periods, weeks: [1] });
  const changes = [
    { id: 'saturday', course: '', campus: true as const, label: '整体调课', appliedAt: '2026-09-02', old: pattern(7), replacement: pattern(6) },
    { id: 'sunday', course: '', campus: true as const, label: '整体调课', appliedAt: '2026-09-01', old: pattern(1), replacement: pattern(7) },
  ];
  const adjusted = applyAdjustments([original], changes).slots;
  assert.deepEqual(adjusted.map(slot => slot.weekday), [6]);
  const term = { termId: 'T', termName: 'T', termStart: '2026-09-07', weeks: 1, source: 'school' as const };
  const uid = (slots: typeof adjusted) => exportIcs(sessionsForWeek(slots, [], term, defaultPeriods, 1), new Date(), 0, 'T').match(/^UID:.+/m)?.[0];
  assert.equal(uid(adjusted), uid([original]));
});
