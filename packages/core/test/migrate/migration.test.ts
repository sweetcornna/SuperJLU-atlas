import { strict as assert } from 'node:assert';
import { createSuperJLU } from '../../src/index.ts';
import { makeHost, makeSchool } from '../app/fake.ts';
import { test } from 'node:test';
import { migrateLegacy } from '../../src/migrate/index.ts';
import { STATE_KEY } from '../../src/state.ts';

test('迁移加密原始数据、账户、课表编辑与成绩，二次执行不再读取旧目录', async () => {
  const files = new Map(Object.entries({
    'data/schedule.csv': '课程,教师,地点,星期,开始节,结束节,周次\n数学,李,一教,1,1,2,1-4单周',
    'data/grades.csv': '课程,学分,成绩,学期,教务绩点,课程性质\n数学,4,88,2026-2027-1,3.8,必修',
    'data/calendar.json': '{"term":"2026-2027-1","first_monday":"2026-09-07","total_weeks":20}',
    'data/gpa_endpoint.txt': '/jwapp/sys/cjcx/modules%2Acjcx/rxylgpacx/rxylgpacxcx.do',
    'data/settings.json': '{"first_monday":"2026-09-14","apply_adjustments":false}',
    'data/official_gpa.enc': '{"items":[{"key":"GPA","value":"3.8","label":"绩点"}]}',
    'data/schemes.json': '{"自定":["2026-2027-1|数学"]}',
    'credentials.enc': '{"username":"2026001","password":"fake-pass"}',
    'session.enc': '{"cookies":[]}',
  }));
  let lists = 0;
  const legacy = { list: async () => { lists++; return [...files.keys()]; }, read: async (path: string) => Buffer.from(files.get(path)!).toString('base64') };
  const saved = new Map<string, unknown>();
  const persist = { get: async (key: string) => saved.get(key) ?? null, set: async (key: string, value: unknown) => { saved.set(key, value); }, delete: async (key: string) => { saved.delete(key); } };
  const now = '2026-10-01T09:00:00';
  const result = await migrateLegacy(legacy, persist, now);
  assert.equal(result?.state.account?.username, '2026001');
  assert.deepEqual(result?.state.schoolSlots[0]?.weeks, [1, 3]);
  assert.equal(result?.state.termStarts['2026-2027-1'], '2026-09-14');
  assert.equal(result?.state.prefs.applyAdjustments, false);
  assert.equal(result?.state.schoolGrades[0]?.reportedPoint, 3.8);
  assert.equal(result?.state.officialGpa?.items[0]?.value, '3.8');
  assert.equal(saved.get('gpa_endpoint'), files.get('data/gpa_endpoint.txt'));
  assert.ok(saved.has(STATE_KEY));
  assert.equal(files.size, 9);
  await migrateLegacy(legacy, persist, now);
  assert.equal(lists, 1);
});

test('迁移报告记录坏文件并允许下一次启动补读', async () => {
  const saved = new Map<string, unknown>();
  const persist = { get: async (key: string) => saved.get(key) ?? null, set: async (key: string, value: unknown) => { saved.set(key, value); }, delete: async (key: string) => { saved.delete(key); } };
  let payload = 'invalid-json';
  const legacy = { list: async () => ['data/calendar.json'], read: async () => Buffer.from(payload).toString('base64') };
  const first = await migrateLegacy(legacy, persist, '2026-10-01T09:00:00');
  assert.equal(first?.report.issues[0]?.path, 'data/calendar.json');
  assert.equal(first?.report.complete, false);
  payload = '{"term":"2026-2027-1","first_monday":"2026-09-07","total_weeks":20}';
  const second = await migrateLegacy(legacy, persist, '2026-10-02T09:00:00', first?.state);
  assert.equal(second?.report.complete, true);
  assert.equal(second?.state.schoolCalendar?.termStart, '2026-09-07');
});

test('REV3-2：补迁合并旧课表修改，并保留 Atlas 已写入的成绩和学期', async () => {
  const { host, values } = makeHost();
  const oldTerm = '2026-2027-1';
  const files = {
    'data/schedule_meta.json': JSON.stringify({ term: oldTerm }),
    'data/schedule_overlay.json': JSON.stringify({ terms: { [oldTerm]: [{ id: 'v1', op: 'add',
      course: { name: '旧版课', location: '一教', teacher: '', weekday: 2, start: 1, end: 2, weeks: [1] } }] } }),
    'data/grades.csv': '课程,学分,成绩\n旧版成绩,2,85',
  };
  let readable = false;
  host.legacy = {
    async list() { return Object.keys(files); },
    async read(path) { return readable || path.endsWith('schedule_meta.json') ? Buffer.from(files[path as keyof typeof files]).toString('base64') : null; },
  };
  const school = makeSchool();
  const app = createSuperJLU(host, { client: school.client });
  await app.schedule.overlay({ op: 'add', slot: { name: 'Atlas 课', teacher: '', place: '二教', weekday: 1, periods: [1, 2], weeks: [1] } });
  await app.sync.module('grades');
  readable = true;
  const restarted = createSuperJLU(host);
  await restarted.init();
  assert.deepEqual(restarted.state.get().slots.map(slot => slot.name).sort(), ['Atlas 课', '旧版课']);
  assert.equal(restarted.state.get().grades[0]?.name, '数学');
  await restarted.schedule.overlay({ op: 'undo' });
  assert.deepEqual(restarted.state.get().slots.map(slot => slot.name), ['旧版课']);
  assert.ok(values.has(STATE_KEY));
});
