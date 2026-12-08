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
  assert.equal(result?.state.account, null);  assert.equal(saved.get('credentials').username, '2026001');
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

test('R3-5 / C10-2：v1 生成的自定义课与每周两次的教学班修改可导入与首启迁移', async () => {
  const { spawnSync } = await import('node:child_process');
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const home = mkdtempSync(join(tmpdir(), 'superjlu-v1-overlay-'));
  const command = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-B', '-c', `
import json
from jlu_toolkit import core, overlay
item = overlay.make_op("add", {"course":{"name":"旧版自定义课","weekday":1,"start":1,"end":2,"weeks":[1]}}, [])
assert item["course"]["istk"] is False
courses = [core.Course("数学", "张", "一教", weekday, 1, 2, [1, 2], "class01") for weekday in (1, 3)]
edit = overlay.make_op("edit", {"target": "数学|1|1-2", "jxbid": "class01", "set": {"location": "旧版周一教室"}}, courses)
rows, _ = overlay.apply_overlay(courses, [edit])
assert {row["weekday"]: row["location"] for row in rows} == {1: "旧版周一教室", 3: "一教"}
print(json.dumps(overlay.with_ops({"terms":{}}, "", [item, edit])))
`], { cwd: new URL('../../../../', import.meta.url), encoding: 'utf8',
    env: { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home, JLU_TOOLKIT_NO_KEYRING: '1' } });
  assert.equal(command.status, 0, command.stderr);
  const app = createSuperJLU(makeHost().host);
  assert.equal((await app.schedule.importOverlay(command.stdout)).applied, 1);
  const { host } = makeHost();
  host.legacy = {
    list: async () => ['data/schedule_overlay.json'],
    read: async () => Buffer.from(command.stdout).toString('base64'),
  };
  const school = makeSchool();
  const monday = { ...school.responses.cxxszhxqkb![0], SKZC: '1100' };
  school.responses.cxxszhxqkb = [monday, { ...monday, SKXQ: 3 }];
  const migrated = createSuperJLU(host, { client: school.client });
  await migrated.init();
  assert.equal(migrated.state.get().slots[0]?.name, '旧版自定义课');
  assert.equal((await migrated.sync.module('schedule')).status, 'ok');
  assert.deepEqual(migrated.state.get().slots.filter(slot => slot.name === '数学').map(slot => [slot.weekday, slot.place]),
    [[1, '旧版周一教室'], [3, '一教']]);
});

test('R3-20：迁移保留含多个关键词和单位条件的旧订阅', async () => {
  const { host } = makeHost();
  host.legacy = {
    list: async () => ['data/oa_subscriptions.json'],
    read: async () => Buffer.from(JSON.stringify({ rules: [
      { id: 'rule', keywords: ['讲座', '奖学金'], depts: ['教务处'], channel: '12345', created: '2026-01-01T00:00:00' },
    ] })).toString('base64'),
  };
  const app = createSuperJLU(host);
  await app.init();
  assert.deepEqual(app.state.get().subscriptions[0]?.keywords, ['讲座', '奖学金']);
  assert.deepEqual(app.state.get().subscriptions[0]?.depts, ['教务处']);
  assert.equal(app.state.get().subscriptions[0]?.channel, 'oa:12345');
});

test('R3C-1（P1-1）：旧会话没有归属时不能使用已记住的另一个账号', async () => {
  for (const route of ['direct', 'webvpn']) {
    const { host, record } = makeHost();
    const files = {
      'network-route.json': JSON.stringify({ mode: route }),
      'credentials.enc': JSON.stringify({ username: 'owner-a', password: 'old-fixture' }),
      'session.enc': JSON.stringify({ cookies: [{ domain: 'iedu.jlu.edu.cn', name: 'JSESSIONID', value: 'owner-b', path: '/' }] }),
      'session-cas.enc': JSON.stringify({ cookies: [{ domain: 'cas.jlu.edu.cn', name: 'CASTGC', value: 'owner-b' }] }),
      'session-vpn.enc': JSON.stringify({ cookies: [{ domain: 'vpn.jlu.edu.cn', name: 'VPN', value: 'owner-b' }] }),
      'data/grades.csv': '课程,学分,成绩\n旧离线成绩,2,95',
    };
    host.legacy = { list: async () => Object.keys(files), read: async path => Buffer.from(files[path]).toString('base64') };
    const app = createSuperJLU(host);
    await app.init();
    assert.deepEqual([app.state.get().account, app.state.get().session.jwxt, app.state.get().session.vpn], [null, 'none', 'none']);
    assert.deepEqual(app.state.get().savedAccounts, ['owner-a']);
    assert.equal(app.state.get().grades[0]?.name, '旧离线成绩');
    assert.equal(record.network, 0);
    const reopened = createSuperJLU(host);
    await reopened.init();
    assert.equal(reopened.state.get().session.jwxt, 'none');
    assert.equal(reopened.state.get().account, null);
  }
});

test('R3C-1（P1-1）：已写入 Atlas 的未确认旧会话升级后仍保持离线', async () => {
  const { blankSaved } = await import('../../src/state.ts');
  const { values, host } = makeHost();
  values.set(STATE_KEY, { version: 2, active: { ...blankSaved(), account: { username: 'owner-a' },
    migration: { complete: true, at: '2026-09-07T08:00:00', imported: ['session.enc'], skipped: [], issues: [] } },
    inactive: [], migrationOwner: 'owner-a',
    auth: { session: { version: 3, owner: 'owner-a', route: 'direct', direct: { username: 'owner-a', state: 'ok', cookies: [] } },
      credentials: null } });
  const app = createSuperJLU(host);
  await app.init();
  assert.equal(app.state.get().account, null);
  assert.equal(app.state.get().legacyLoginNeedsConfirmation, true);
  assert.equal(app.state.get().session.jwxt, 'none');
  assert.equal(values.get(STATE_KEY).auth.session.owner, null);
});
