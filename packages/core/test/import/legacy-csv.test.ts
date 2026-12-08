import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import { encodeCsv } from '../../src/import/csv-workflow.ts';
import { scheduleCsv } from '../../src/import/legacy-csv.ts';
import { slotFrom } from '../../src/timetable/index.ts';

test('R3-21：课表 CSV 保留引号、逗号、节次和周次', () => {
  fc.assert(fc.property(fc.array(fc.constantFrom('课', '"', ',', '周', '🙂'), { minLength: 1, maxLength: 30 }),
    fc.uniqueArray(fc.integer({ min: 1, max: 30 }), { minLength: 1 }), (parts, weeks) => {
      const original = slotFrom({ name: parts.join(''), teacher: '甲\n乙', place: '一教', weekday: 1, periods: [1, 2],
        source: 'school', weeks: weeks.sort((a, b) => a - b) });
      const decoded = scheduleCsv(encodeCsv('schedule', { schedule: [original], grades: [], exams: [] }));
      assert.deepEqual(decoded[0], { ...original, classId: undefined, code: undefined, note: undefined });
    }));
});
