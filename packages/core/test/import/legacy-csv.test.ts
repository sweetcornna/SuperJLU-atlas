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

test('R3-10、R3-14、R3-15、R3-21：多周交集、考试和课表 CSV 与 v1 对照', async () => {
  const { spawnSync } = await import('node:child_process');
  const { mkdtempSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { examRows } = await import('../../src/jwxt/exams-view.ts');
  const { exportIcs } = await import('../../src/ics/index.ts');
  const { searchRooms } = await import('../../src/rooms/search.ts');
  const { defaultPeriods, termSessions } = await import('../../src/timetable/index.ts');
  const home = mkdtempSync(join(tmpdir(), 'superjlu-r3-diff-'));
  const first = '2026-09-07';
  const slots = [
    slotFrom({ name: '课,程', teacher: '教师', place: '第一教室', weekday: 1, periods: [1, 2], weeks: [1, 3], source: 'school' }),
    slotFrom({ name: '缺时间', teacher: '', place: '待定', weekday: 1, periods: [14, 15], weeks: [1], source: 'school' }),
  ];
  const exams = [
    { id: 'pending', name: '待定', date: null, start: null, end: null, place: '一教', status: 'unscheduled' },
    { id: 'future', name: '未来', date: '2026-09-12', start: '2026-09-12T08:00', end: '2026-09-12T10:00', place: '一教', status: 'upcoming' },
    { id: 'past', name: '过去', date: '2026-09-06', start: '2026-09-06T09:00', end: '2026-09-06T10:00', place: '一教', status: 'finished' },
  ];
  const data = { schedule: slots, grades: [], exams };
  const dates = { '2026-09-07': ['A', 'B'], '2026-09-21': ['A', 'C'] };
  const command = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-B', '-c', `
import datetime as dt, json, sys
from pathlib import Path
from unittest.mock import patch
from jlu_toolkit import core, exams, rooms
data = json.load(sys.stdin)
root = Path.home()
schedule = root / "schedule.csv"
schedule.write_text(data["schedule"], encoding="utf8")
examfile = root / "exams.csv"
examfile.write_text(data["exams"], encoding="utf8")
courses = core.load_courses(schedule)
def fake_rooms(client, query, *args):
    return [rooms.Room(name, building="一教") for name in data["dates"].get(query.date, [])], {}
with patch.object(rooms, "query_rooms", fake_rooms):
    found, _ = rooms.query_rooms_any(None, rooms.RoomQuery("01", "", 1, 2, mode="week", weeks="1,3", weekday=1), first_monday=data["first"])
print(json.dumps({
    "courses": [[c.name, c.location, c.weeks] for c in courses],
    "ics": [line for line in core.to_ics(courses, data["first"]).splitlines() if line.startswith("DTSTART;TZID=")],
    "exams": [e.name for e in exams.upcoming(exams.load_exams(examfile), dt.datetime(2026,9,7,8))],
    "rooms": [r.name for r in found],
}))
`], { cwd: new URL('../../../../', import.meta.url), input: JSON.stringify({ first, dates,
    schedule: encodeCsv('schedule', data), exams: encodeCsv('exams', data) }), encoding: 'utf8',
    env: { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home, JLU_TOOLKIT_NO_KEYRING: '1' } });
  assert.equal(command.status, 0, command.stderr);
  const expected = JSON.parse(command.stdout);
  const parsed = scheduleCsv(encodeCsv('schedule', data));
  assert.deepEqual(parsed.map(c => [c.name, c.place, c.weeks]), expected.courses);
  const calendar = { termId: '', termName: '', termStart: first, weeks: 20, source: 'user' };
  const timestamp = new Date('2026-09-07T00:00:00Z');
  const ics = exportIcs(termSessions(parsed, calendar, defaultPeriods), timestamp);
  assert.deepEqual(ics.split('\r\n').filter(line => line.startsWith('DTSTART;TZID=')), expected.ics);
  assert.deepEqual(examRows(exams, false, timestamp.getTime()).map(exam => exam.name), expected.exams);
  const result = await searchRooms({ query: async ({ date }) => dates[date].map(name => ({
    id: name, name, building: '一教', campusId: '01', seats: null, type: '',
  })) }, first, { weeks: '1,3', weekday: 1, campusId: '01', periods: [1, 2] });
  assert.deepEqual(result.items.map(room => room.name), expected.rooms);
});
