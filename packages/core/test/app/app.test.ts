import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import type { CoreDependencies } from '../../src/app.ts';
import { NetworkError, SessionExpiredError } from '../../src/internal.ts';
import type { Site } from '../../src/internal.ts';
import { createSuperJLU } from '../../src/index.ts';
import { makeGrades, restoreSchemes } from '../../src/grades/index.ts';
import { normalizePlan, renderCompletion } from '../../src/jwxt/plan.ts';
import { slotFrom } from '../../src/timetable/index.ts';
import { blankSaved } from '../../src/state.ts';
import type { StateArchive } from '../../src/state.ts';
import { readOverlay } from '../../src/timetable/overlay.ts';
import { request } from '../mcp/protocol-fixture.ts';
import { createFixtureServer } from '../net/flow-fixtures.ts';
import { makeHost, makeSchool } from './fake.ts';

test('ui-B5 / ui-B7 / ui-B8 / ui-B20：离线启动、同步合并、独立偏好更新与加密存储恢复', async () => {
  const { host, record } = makeHost();
  const school = makeSchool();
  const opts = { now: () => new Date('2026-09-07T00:00:00Z'), client: school.client };
  const core = createSuperJLU(host, opts);
  assert.equal(core.state.get().ready, false);
  await Promise.all([core.init(), core.init()]);
  assert.equal(record.network, 0);
  assert.equal(school.calls.length, 0);
  const all = core.sync.all();
  await Promise.all([all, core.sync.all(), core.sync.module('grades')]);
  assert.equal(school.calls.filter(path => path.endsWith('/xscjcx.do')).length, 1);
  assert.equal(school.calls.filter(path => path.endsWith('/dqxnxq.do')).length, 1);
  assert.ok(school.peak() > 1);
  assert.equal(core.state.get().sync.schedule.status, 'ok');
  assert.equal(core.state.get().grades.length, 1);
  assert.equal(core.state.get().sync.completion.status, 'error');
  assert.equal(core.syncDiagnostics().http.requests, school.calls.length);
  await core.grades.importFile('测试.csv', Buffer.from('课程,成绩,学分\n导入课,90,2').toString('base64'));
  await Promise.all([core.schedule.setTermStart('2026-09-14'), core.settings.set('applyAdjustments', false)]);
  assert.equal(core.state.get().gradeSource, 'import');
  assert.equal(core.state.get().calendar?.termStart, '2026-09-14');
  assert.equal(core.state.get().prefs.applyAdjustments, false);
  const restarted = createSuperJLU(host, opts);
  const requests = school.calls.length;
  await restarted.init();
  assert.equal(school.calls.length, requests);
  assert.equal(restarted.state.get().grades[0]?.name, '导入课');
  assert.equal(restarted.state.get().prefs.applyAdjustments, false);
});

test('演示使用独立数据，空白格加课、抹除、撤销及导出走同一个课表视图', async () => {
  const { host, record } = makeHost();
  const now = () => new Date('2026-09-07T00:00:00Z');
  const core = createSuperJLU(host, { now });
  await core.init();
  await core.demo.enter();
  const week = core.schedule.currentWeek()!;
  assert.equal(week, 7);
  assert.ok(core.state.get().notices.length);
  assert.ok(core.schedule.week(week).length > 5);
  for (let i = 0; i < 4; i++) assert.deepEqual(core.schedule.week(22), []);
  await core.schedule.overlay({ op: 'add', slot: { name: '空白格新课', teacher: '老师', place: '一教', weekday: 7, periods: [13, 14], weeks: [week] } });
  assert.equal(core.schedule.day('2026-09-13')[0]?.name, '空白格新课');
  assert.match(core.schedule.exportIcs(), /空白格新课/);
  assert.equal(JSON.parse(core.schedule.exportOverlay()).version, 2);
  await core.schedule.overlay({ op: 'reset' });
  assert.equal(core.schedule.day('2026-09-13').length, 0);
  await core.schedule.overlay({ op: 'undo' });
  assert.equal(core.schedule.day('2026-09-13').length, 1);
  await core.widgets.publish();
  assert.ok(record.widgets.at(-1)?.sessions.some((session: { title: string }) => session.title === '空白格新课'));
  await core.demo.exit();
  assert.equal(core.state.get().slots.length, 0);
});

test('R3A-5 / R3W-4 / Apple P2-4：快照和提醒覆盖整学期，应用停课与个人修改', async () => {
  const { host, record } = makeHost();
  const school = makeSchool();
  school.responses.xsdkkc = [{ KCM: '数学', JXBID: 'class01', SKXQ: 1, KSJC: 1, JSJC: 2, SKZC: '1000' }];
  const core = createSuperJLU(host, { now: () => new Date('2026-09-06T23:30:00Z'), client: school.client });
  await core.sync.all();
  assert.equal(core.schedule.day('2026-09-07')[0]?.adjusted?.kind, 'cancelled');
  await core.schedule.overlay({ op: 'add', slot: { name: '自习', place: '自习室', teacher: '', weekday: 1, periods: [3, 4], weeks: [1] } });
  await core.settings.set('classReminderMinutes', 15);
  await core.widgets.publish();
  const widget = record.widgets.at(-1)!;
  assert.equal(widget.generatedAt, '2026-09-07T07:30:00');
  assert.equal(widget.termBoundary, '2027-01-25');
  assert.equal(widget.coveredThrough, '2027-01-24');
  assert.equal(widget.sessions.length, 16);
  assert.deepEqual(widget.sessions.slice(0, 2).map(item => [item.title, item.start]), [['自习', '2026-09-07T10:00:00'], ['数学', '2026-09-14T08:00:00']]);
  assert.equal(widget.sessions.at(-1)?.start, '2026-12-21T08:00:00');
  assert.equal(record.notifications.at(-1)?.length, 16);
  assert.equal(record.notifications.at(-1)?.at(-1)?.at, '2026-12-21T07:45:00');
  await core.settings.set('classReminderMinutes', null);
  await core.widgets.publish();
  assert.deepEqual(record.notifications.at(-1), []);
});

test('REV3-8：培养方案补全旧成绩性质，兼容两种完整课程键', async () => {
  const { host, values } = makeHost();
  const grades = makeGrades([{ name: '一门课', term: 'T', scoreText: '85', credit: 2 }]);
  values.set('core_state', { ...blankSaved(), schoolGrades: grades,
    plan: { courses: normalizePlan([{ KCM: '一门课', XNXQDM: 'T', KCXZDM_DISPLAY: '必修' }]), nodes: [], fetchedAt: '' },
    schemes: restoreSchemes({ v1: ['["T","一门课","必修",1]'], atlas: [grades[0]!.key] }) });
  const app = createSuperJLU(host);
  await app.init();
  assert.equal(app.state.get().grades[0]?.nature, '必修');
  for (const scheme of ['v1', 'atlas', 'scholarship']) assert.equal(app.grades.compute({ scheme }).courses, 1);
});

const base64 = (text: string) => Buffer.from(text).toString('base64');
const personalSlot = { name: '我的课', teacher: '', place: '个人地点', weekday: 1 as const, periods: [5, 5] as [number, number], weeks: [1] };

function fakeLogin(school: ReturnType<typeof makeSchool>, restored?: string): NonNullable<CoreDependencies['createNetwork']> {
  return () => {
    let username = restored;
    const logout = async () => { username = undefined; };
    const auth = {
      async start(value: string) { username = value; return { step: 'success' as const, username: value }; },
      async sendCode() { return { step: 'idle' as const }; },
      async verify() { return { step: 'idle' as const }; },
      cancel() {}, logout, async forgetAccount() {}, async check() { return 'ok' as const; },
    };
    return { auth, vpn: auth, client: school.client, async restore() {}, username: () => username,
      session: () => ({ jwxt: username ? 'ok' : 'none', vpn: 'none', checkedAt: null }),
      savedAccounts: () => [], async setRoute() {} };
  };
}

function legacySchedule(remembered: boolean) {
  const { host, values } = makeHost();
  const school = makeSchool();
  const remote = createFixtureServer(true, ['A', 'B']);
  remote.requireSecondFactor = false;
  Object.assign(host, { http: remote.host.http, image: remote.host.image });
  const term = '2026-2027-1';
  const files: Record<string, unknown> = {
    'session.json': { cookies: [{ name: 'JSESSIONID', value: '旧会话', domain: 'iedu.jlu.edu.cn' }] },
    'data/calendar.json': { term, first_monday: '2026-09-07', total_weeks: 20 },
    'data/schedule_overlay.json': { version: 2, terms: { [term]: [
      { id: 'old-add', op: 'add', course: { name: '旧版自习', location: '自习室', weekday: 1, start: 5, end: 5, weeks: [1] } },
    ] } },
  };
  if (remembered) files['credentials.json'] = {
    username: 'A', password: 'good', accounts: [{ username: 'A', password: 'good' }, { username: 'B', password: 'good' }],
  };
  host.legacy = { async list() { return Object.keys(files); }, async read(path) { return base64(JSON.stringify(files[path])); } };
  const open = () => createSuperJLU(host, { client: school.client, now: () => new Date('2026-09-07T00:00:00Z') });
  return { open, values };
}

test('C8-1：首次换号保留旧课表，原账号重登后自动合并', async () => {
  const { open } = legacySchedule(true);
  const app = open();
  await app.init();
  assert.deepEqual(app.state.get().slots.map(slot => slot.name), ['旧版自习']);
  assert.equal((await app.auth.start('B', 'good', true)).step, 'success');
  await app.sync.module('schedule');
  assert.deepEqual(app.state.get().slots.map(slot => slot.name), ['数学']);
  assert.equal(app.state.get().legacyLoginNeedsConfirmation, true);
  const reopened = open();
  assert.equal((await reopened.auth.start('A', 'good', false)).step, 'success');
  await reopened.sync.module('schedule');
  assert.deepEqual(reopened.state.get().slots.map(slot => slot.name), ['数学', '旧版自习']);
  assert.equal(reopened.state.get().legacyLoginNeedsConfirmation, undefined);
  await reopened.auth.logout();
  assert.doesNotMatch(reopened.schedule.exportOverlay(), /旧版自习/);
  assert.equal((await reopened.auth.start('A', 'good', false)).step, 'success');
  assert.equal(reopened.state.get().slots.filter(slot => slot.name === '旧版自习').length, 1);
});

test('C8-1：没有旧账号线索时保留迁入的备份供认领', async () => {
  const { open } = legacySchedule(false);
  const app = open();
  await app.init();
  assert.equal((await app.auth.start('A', 'good', true)).step, 'success');
  assert.equal(app.state.get().legacyLoginNeedsConfirmation, true);
  assert.doesNotMatch(app.schedule.exportOverlay(), /旧版自习/);
  await app.auth.logout();
  const backup = app.schedule.exportOverlay();
  assert.match(backup, /旧版自习/);
  assert.equal((await app.auth.start('A', 'good', false)).step, 'success');
  await app.sync.module('schedule');
  await app.schedule.importOverlay(backup);
  assert.deepEqual(app.state.get().slots.map(slot => slot.name), ['数学', '旧版自习']);
});

test('C8-1：已迁入的历史档案补认领时保留原账号已有的修改', async () => {
  const { open, values } = legacySchedule(true);
  const app = open();
  await app.init();
  const offline = (values.get('core_state') as StateArchive).active;
  const term = offline.term;
  assert.equal((await app.auth.start('A', 'good', false)).step, 'success');
  const saved = values.get('core_state') as StateArchive;
  delete offline.migration!.scheduleOwner;
  const existing = { id: 'atlas-add', op: 'add',
    course: { name: '新版已有课', location: '新教室', weekday: 1, start: 6, end: 6, weeks: [1] } };
  saved.inactive = [[null, offline]];
  saved.active.overlay = readOverlay(JSON.stringify({ version: 2, terms: { [term]: [existing] } }), term);
  const reopened = open();
  await reopened.init();
  assert.equal(reopened.state.get().account?.username, 'A');
  await reopened.sync.module('schedule');
  assert.deepEqual(reopened.state.get().slots.map(slot => slot.name), ['数学', '旧版自习', '新版已有课']);
});

test('C8-2 / C9-2：新学期单刷考试保留旧学期待考、课表和按学期导出', async () => {
  const { host, record } = makeHost();
  const school = makeSchool();
  const { byTerm } = examTerms(school);
  school.responses.cxxszhxqkb![0]!.SKZC = '0'.repeat(20) + '1';
  byTerm['2026-2027-1'] = [{ KCM: '旧学期仍待考', KSSJMS: '2027-01-26 08:00-10:00' },
    { KCM: '旧学期已结束', KSSJMS: '2027-01-24 08:00-10:00' }];
  const open = () => createSuperJLU(host, { client: school.client, now: () => new Date('2027-01-25T00:00:00Z') });
  const app = open();
  await app.sync.all();
  assert.deepEqual(app.schedule.day('2027-01-25').map(slot => slot.name), ['数学']);
  school.responses.dqxnxq = [{ DM: '2026-2027-2' }];
  school.responses.cxxljc = [{ XQKSRQ: '2027-03-01', ZZC: 20 }];
  assert.equal((await app.sync.module('exams')).status, 'ok');
  assert.deepEqual(app.schedule.day('2027-01-25').map(slot => slot.name), ['数学']);
  await app.widgets.publish();
  assert.equal(record.widgets.at(-1)?.coveredThrough, '2027-01-31');
  assert.deepEqual(app.state.get().exams.map(exam => exam.name), ['旧学期仍待考']);
  assert.match(await app.data!.exportCsv('exams', '2026-2027-1'), /旧学期已结束/);
  assert.doesNotMatch(await app.data!.exportCsv('exams'), /旧学期/);
  const reopened = open();
  await reopened.init();
  assert.equal(reopened.state.get().calendar?.termId, '2026-2027-1');
  assert.deepEqual(reopened.state.get().exams.map(exam => exam.name), ['旧学期仍待考']);
  await reopened.sync.module('calendar');
  assert.equal(reopened.state.get().calendar?.termId, '2026-2027-1');
  assert.equal((await reopened.sync.module('schedule')).status, 'ok');
  assert.equal(reopened.state.get().calendar?.termId, '2026-2027-2');
  assert.equal(reopened.schedule.week(21)[0]?.date, '2027-07-19');
  byTerm['2026-2027-2'] = [{ KCM: '新学期考试', KSSJMS: '2027-03-08 08:00-10:00' },
    { KCM: '新学期历史考试', KSSJMS: '2027-01-24 08:00-10:00' }];
  await reopened.sync.module('exams');
  assert.deepEqual(reopened.state.get().exams.map(exam => [exam.name, exam.status]), [
    ['新学期考试', 'upcoming'], ['新学期历史考试', 'finished'], ['旧学期仍待考', 'upcoming'],
  ]);
});

function examTerms(school: ReturnType<typeof makeSchool>) {
  const byTerm: typeof school.responses = {};
  const requests: string[] = [];
  const emap = school.client.emap;
  school.client.emap = async <T>(...args: Parameters<typeof emap>) => {
    const [, path, form] = args;
    if (!path.endsWith('/cxxsksap.do')) return emap<T>(...args);
    const term: string = JSON.parse(String(form?.requestParamStr)).XNXQDM;
    requests.push(term);
    const rows = byTerm[term] ?? [];
    return { code: '0', datas: { cxxsksap: { rows, totalSize: rows.length } } } as T;
  };
  return { byTerm, requests };
}

for (const fullSync of [false, true]) {
  test(`C10-1 / R11-1：1 月 17 日${fullSync ? '全量同步' : '单独同步考试'}发现秋季补考`, async () => {
    const { host } = makeHost();
    const school = makeSchool();
    const { byTerm, requests } = examTerms(school);
    const app = createSuperJLU(host, { client: school.client, now: () => new Date('2027-01-17T04:00:00Z') });
    await app.sync.all();
    assert.equal(app.state.get().calendar?.termId, '2026-2027-1');
    assert.deepEqual(app.state.get().exams, []);
    const autumnSync = app.state.get().sync.calendar;
    requests.length = 0;
    school.calls.length = 0;
    school.responses.dqxnxq = [{ DM: '2026-2027-2' }];
    school.responses.cxxljc = [{ XQKSRQ: '2027-02-22', ZZC: 20 }];
    byTerm['2026-2027-1'] = [{ KCM: '旧学期补考', KSSJMS: '2027-01-26 08:00-10:00' },
      { KCM: '旧学期已结束', KSSJMS: '2027-01-17 08:00-10:00' }];
    const exams = fullSync ? (await app.sync.all()).exams : await app.sync.module('exams');
    assert.equal(exams.status, 'ok');
    assert.deepEqual(app.state.get().exams.map(exam => exam.name), ['旧学期补考']);
    assert.deepEqual(requests.sort(), ['2026-2027-1', '2026-2027-2']);
    assert.equal(school.calls.filter(path => path.endsWith('/cxxljc.do')).length, 1);
    assert.equal(app.state.get().calendar?.termId, fullSync ? '2026-2027-2' : '2026-2027-1');
    assert.match(await app.data!.exportCsv('exams', '2026-2027-1'), /旧学期已结束/);
    assert.doesNotMatch(await app.data!.exportCsv('exams'), /旧学期/);
    if (!fullSync) {
      assert.deepEqual(app.state.get().sync.calendar, autumnSync);
      assert.equal((await app.sync.module('exams')).status, 'ok');
      assert.equal(school.calls.filter(path => path.endsWith('/cxxljc.do')).length, 1);
    }
  });
}

for (const calendar of ['可读', '空', '缺失'] as const) {
  for (const fullSync of [false, true]) {
    test(`R12-2：校历${calendar} × ${fullSync ? '全量同步' : '单独同步考试'}`, async t => {
      const { host } = makeHost();
      const school = makeSchool();
      const { byTerm, requests } = examTerms(school);
      const autumn = '2026-2027-1', spring = '2026-2027-2';
      let day = '2027-01-16';
      const app = createSuperJLU(host, { client: school.client, now: () => new Date(`${day}T04:00:00Z`) });
      // Existing autumn timetable, before the make-up exams are published.
      await app.sync.all();
      for (const [phase, date, term, expectedTerms, expected] of [
        ['切换前', '2027-01-17', autumn, [autumn], [['秋季考试', autumn]]],
        ['切换后六周内', '2027-01-20', spring, [autumn, spring], [['春季考试', spring], ['秋季补考', autumn]]],
        ['六周后', calendar === '可读' ? '2027-04-06' : '2027-04-13', spring, [spring], [['春季考试', spring]]],
      ] as const) await t.test(phase, async () => {
        day = date;
        school.responses.dqxnxq = [{ DM: term }];
        if (calendar === '缺失') delete school.responses.cxxljc;
        else school.responses.cxxljc = calendar === '空' ? [] : [{ XQKSRQ: term === autumn ? '2026-09-07' : '2027-02-22', ZZC: 20 }];
        byTerm[autumn] = term === autumn ? [{ KCM: '秋季考试', KSSJMS: '2027-01-19 08:00-10:00' }]
          : [{ KCM: '秋季补考', KSSJMS: '2027-01-26 08:00-10:00' }, { KCM: '秋季考试', KSSJMS: '2027-01-19 08:00-10:00' }];
        byTerm[spring] = [{ KCM: '春季考试', KSSJMS: '2027-05-08 08:00-10:00' }];
        requests.length = 0;
        const exams = fullSync ? (await app.sync.all()).exams : await app.sync.module('exams');
        assert.equal(exams.status, 'ok');
        assert.deepEqual([...requests].sort(), expectedTerms);
        assert.deepEqual(app.state.get().exams.map(exam => [exam.name, exam.term]), expected);
      });
    });
  }
}

for (const fullSync of [false, true]) {
  test(`R13-2：寒假新设备首次同步（1 月 17 日，教务已切春季、春季校历为空）× ${fullSync ? '全量同步' : '单独同步考试'} 仍查秋季补考`, async () => {
    const { host } = makeHost();
    const school = makeSchool();
    const { byTerm, requests } = examTerms(school);
    const autumn = '2026-2027-1', spring = '2026-2027-2';
    const app = createSuperJLU(host, { client: school.client, now: () => new Date('2027-01-17T04:00:00Z') });
    school.responses.dqxnxq = [{ DM: spring }];
    school.responses.cxxljc = [];
    byTerm[autumn] = [{ KCM: '秋季补考', KSSJMS: '2027-01-26 08:00-10:00' }];
    byTerm[spring] = [];
    requests.length = 0;
    const exams = fullSync ? (await app.sync.all()).exams : await app.sync.module('exams');
    assert.equal(exams.status, 'ok');
    assert.deepEqual([...new Set(requests)].sort(), [autumn, spring]);
    assert.deepEqual(app.state.get().exams.map(exam => [exam.name, exam.term]), [['秋季补考', autumn]]);
  });
}

test('R17 预防：校历已发布、新设备在开学前七周以上（1 月 10 日）首次同步，仍补查上学期补考', async () => {
  const { host } = makeHost();
  const school = makeSchool();
  const { byTerm, requests } = examTerms(school);
  const autumn = '2026-2027-1', spring = '2026-2027-2';
  const app = createSuperJLU(host, { client: school.client, now: () => new Date('2027-01-10T04:00:00Z') });
  school.responses.dqxnxq = [{ DM: spring }];
  school.responses.cxxljc = [{ XQKSRQ: '2027-03-01', ZZC: 20 }];
  byTerm[autumn] = [{ KCM: '秋季补考', KSSJMS: '2027-02-26 08:00-10:00' }];
  byTerm[spring] = [];
  requests.length = 0;
  assert.equal((await app.sync.module('exams')).status, 'ok');
  assert.deepEqual([...new Set(requests)].sort(), [autumn, spring]);
  assert.deepEqual(app.state.get().exams.map(exam => [exam.name, exam.term]), [['秋季补考', autumn]]);
});

test('R12-2：校历未发布时，先按已知学期识别提早切换，再按日期判定（R13-2：寒假内一直补查，开学六周后停止）', async () => {
  const { host } = makeHost();
  const school = makeSchool();
  const { byTerm, requests } = examTerms(school);
  const autumn = '2026-2027-1', spring = '2026-2027-2';
  let day = '2027-01-16';
  const app = createSuperJLU(host, { client: school.client, now: () => new Date(`${day}T04:00:00Z`) });
  await app.sync.all();
  school.responses.dqxnxq = [{ DM: spring }];
  school.responses.cxxljc = [];
  byTerm[autumn] = [{ KCM: '已举行的补考', KSSJMS: '2027-01-16 08:00-10:00' }];
  requests.length = 0;
  assert.equal((await app.sync.module('exams')).status, 'ok');
  assert.deepEqual(requests.sort(), [autumn, spring]);
  assert.deepEqual(app.state.get().exams, []);
  requests.length = 0;
  assert.equal((await app.sync.module('exams')).status, 'ok');
  assert.deepEqual(requests.sort(), [autumn, spring], '校历未发布、尚未开学：补考可能后发布，继续补查秋季');
  day = '2027-04-13';
  requests.length = 0;
  assert.equal((await app.sync.module('exams')).status, 'ok');
  assert.deepEqual(requests, [spring]);
});

test('C10-1：缓存仍有旧学期待考时刷新改期，考试结束后只读当前学期', async () => {
  const { host } = makeHost();
  const school = makeSchool();
  const { byTerm, requests } = examTerms(school);
  const previous = '2026-2027-1', current = '2026-2027-2';
  let date = new Date('2027-01-25T00:00:00Z');
  const open = () => createSuperJLU(host, { client: school.client, now: () => date });
  const app = open();
  byTerm[previous] = [{ KCM: '旧学期补考', KSSJMS: '2027-04-20 08:00-10:00' }];
  await app.sync.all();
  school.responses.dqxnxq = [{ DM: current }];
  school.responses.cxxljc = [{ XQKSRQ: '2027-03-01', ZZC: 20 }];
  date = new Date('2027-04-19T00:00:00Z');
  byTerm[previous] = [{ KCM: '旧学期补考', KSSJMS: '2027-04-22 08:00-10:00' }];
  assert.equal(app.state.get().calendar?.termId, previous);
  requests.length = 0;
  assert.equal((await app.sync.module('exams')).status, 'ok');
  assert.deepEqual(app.state.get().exams.map(exam => exam.start), ['2027-04-22T08:00']);
  assert.deepEqual(requests.sort(), [previous, current]);
  const reopened = open();
  await reopened.init();
  assert.equal(reopened.state.get().exams[0]?.start, '2027-04-22T08:00');
  assert.match(await reopened.data!.exportCsv('exams', previous), /2027-04-22/);
  date = new Date('2027-04-23T00:00:00Z');
  requests.length = 0;
  assert.equal((await reopened.sync.module('exams')).status, 'ok');
  assert.deepEqual(requests, [current]);
  assert.deepEqual(reopened.state.get().exams, []);
});

test('C10-2：同教学班周一和周三各一次，周一教务改教室并延长周数后个人修改留在周一', async () => {
  const { host } = makeHost();
  const school = makeSchool();
  const monday = { ...school.responses.cxxszhxqkb![0], SKZC: '1100' };
  const wednesday = { ...monday, SKXQ: 3, JASMC: '周三教室' };
  school.responses.cxxszhxqkb = [monday, wednesday];
  const open = () => createSuperJLU(host, { client: school.client, now: () => new Date('2026-09-07T00:00:00Z') });
  const app = open();
  await app.sync.all();
  const slot = app.state.get().slots.find(slot => slot.weekday === 1)!;
  await app.schedule.overlay({ op: 'edit', id: slot.id, patch: { place: '周一个人教室' } });
  const places = (core: typeof app) => core.state.get().slots.map(slot => [slot.weekday, slot.place, slot.weeks]);
  assert.deepEqual(places(app), [[1, '周一个人教室', [1, 2]], [3, '周三教室', [1, 2]]]);

  school.responses.cxxszhxqkb = [{ ...monday, SKZC: '1110', JASMC: '周一教务新教室' }, wednesday];
  assert.equal((await app.sync.module('schedule')).status, 'ok');
  const expected = [[1, '周一个人教室', [1, 2, 3]], [3, '周三教室', [1, 2]]];
  assert.deepEqual(places(app), expected);
  assert.match(app.schedule.overlayEdits()[0]?.issues[0] ?? '', /教务更新/);
  const reopened = open();
  await reopened.init();
  assert.deepEqual(places(reopened), expected);
});

test('C9-3：修改同教学班同一时段的第 1–2 周，教务换教室后仍只匹配原周次', async () => {
  const { host, record } = makeHost();
  const school = makeSchool();
  const first = { ...school.responses.cxxszhxqkb![0], SKZC: '1100' };
  const second = { ...first, SKZC: '0011', JASMC: '二教' };
  school.responses.cxxszhxqkb = [second, first];
  const app = createSuperJLU(host, { client: school.client, now: () => new Date('2026-09-06T23:30:00Z') });
  await app.sync.all();
  await app.settings.set('classReminderMinutes', 15);
  const slot = app.state.get().slots.find(slot => slot.weeks.includes(1))!;
  await app.schedule.overlay({ op: 'edit', id: slot.id, patch: { place: '三教' } });
  await app.widgets.publish();
  const places = () => [1, 2, 3, 4].map(week => app.schedule.week(week).map(course => course.place));
  assert.deepEqual(places(), [['三教'], ['三教'], ['二教'], ['二教']]);
  assert.deepEqual(record.notifications.at(-1)?.map(item => item.body), ['08:00 · 三教', '08:00 · 三教', '08:00 · 二教', '08:00 · 二教']);

  school.responses.cxxszhxqkb = [second, { ...first, JASMC: '教务新教室' }];
  await app.sync.module('schedule');
  assert.deepEqual(places(), [['三教'], ['三教'], ['二教'], ['二教']]);
  assert.match(app.schedule.overlayEdits()[0]!.issues[0]!, /教务更新/);
  await app.schedule.overlay({ op: 'ack', id: app.schedule.overlayEdits()[0]!.id });
  assert.deepEqual(app.schedule.overlayEdits()[0]?.issues, []);

  school.responses.cxxszhxqkb = [second, { ...first, JASMC: '四教' }, { ...first, JASMC: '五教' }];
  await app.sync.module('schedule');
  assert.deepEqual(app.schedule.week(1).map(course => course.place).sort(), ['五教', '四教']);
  assert.match(app.schedule.overlayEdits()[0]!.issues[0]!, /暂未生效/);

  school.responses.cxxszhxqkb = [second, { ...first, JASMC: '四教' }, { ...first, JASMC: '教务新教室', SKJS: '李/02' }];
  await app.sync.module('schedule');
  assert.deepEqual(app.schedule.week(1).map(course => [course.teacher, course.place]), [['张', '四教'], ['李', '三教']]);
});

test('importOverlay v1.4：只导入上学期返回 written，撤销还原整份多学期备份', async () => {
  const school = makeSchool();
  const app = createSuperJLU(makeHost().host, { client: school.client, now: () => new Date('2026-09-06T23:30:00Z') });
  await app.sync.module('schedule');
  const current = '2026-2027-1', previous = '2025-2026-2';
  const add = (name: string) => ({ id: name, op: 'add', course: { name, weekday: 1, start: 1, end: 2, weeks: [1] } });
  const importTerms = (terms: Record<string, ReturnType<typeof add>[]>) => app.schedule.importOverlay(JSON.stringify({ version: 2, terms }));
  const before = app.schedule.exportOverlay();
  assert.deepEqual(await importTerms({ [previous]: [add('上学期旧修改')] }), {
    applied: 0, issues: [], written: [{ term: previous, count: 1 }],
  });
  await app.schedule.overlay({ op: 'undo' });
  assert.equal(app.schedule.exportOverlay(), before);

  await importTerms({ [previous]: [add('上学期旧修改')], [current]: [add('本学期旧修改')] });
  const saved = app.schedule.exportOverlay();
  assert.deepEqual(await importTerms({ [previous]: [add('上学期新修改')], [current]: [add('本学期新修改'), add('本学期另一个修改')] }), {
    applied: 2, issues: [], written: [{ term: previous, count: 1 }, { term: current, count: 2 }],
  });
  assert.match(app.schedule.exportOverlay(), /上学期新修改/);
  assert.match(app.schedule.exportOverlay(), /本学期另一个修改/);
  assert.deepEqual(await importTerms({}), { applied: 0, issues: [], written: [] });
  await app.schedule.overlay({ op: 'undo' });
  assert.equal(app.schedule.exportOverlay(), saved);
});

test('S16：唤醒、离线冷启动和改课时保留未到期的提醒，删课和关提醒后取消', { timeout: 5000 }, async () => {
  const { host, record, emit } = makeHost();
  const school = makeSchool();
  school.responses.cxxszhxqkb![0]!.SKZC = '1';
  let clock = new Date('2026-09-06T23:30:00Z');
  const open = () => createSuperJLU(host, { client: school.client, now: () => clock });
  const app = open();
  await app.sync.all();
  const add = (name: string, weekday: 1 | 2, periods: [number, number]) => ({
    name, teacher: '', place: '一教', weekday, periods, weeks: [1],
  });
  await app.schedule.overlay({ op: 'add', slot: add('已先下课', 1, [1, 1]) });
  await app.settings.set('classReminderMinutes', 15);
  await app.widgets.publish();
  const original = record.notifications.at(-1)!.find(item => item.title === '数学')!;
  assert.equal(record.notifications.at(-1)!.length, 2);

  clock = new Date('2026-09-07T01:00:00Z');
  const schedule = host.notify.schedule;
  const resumed = new Promise<void>(resolve => {
    host.notify.schedule = async (list, basis) => { await schedule(list, basis); resolve(); };
  });
  emit({ type: 'resume' });
  await resumed;
  assert.deepEqual(record.notifications.at(-1), [original]);

  const requests = school.calls.length;
  const reopened = open();
  await reopened.init();
  await reopened.widgets.publish();
  assert.equal(school.calls.length, requests);
  assert.deepEqual(record.notifications.at(-1), [original]);

  await reopened.schedule.overlay({ op: 'add', slot: add('明天的课', 2, [1, 2]) });
  await reopened.widgets.publish();
  assert.deepEqual(record.notifications.at(-1)?.map(item => item.title), ['数学', '明天的课']);
  assert.deepEqual(record.notifications.at(-1)?.[0], original);
  await reopened.schedule.overlay({ op: 'hide', id: reopened.state.get().slots.find(slot => slot.name === '数学')!.id });
  await reopened.widgets.publish();
  assert.deepEqual(record.notifications.at(-1)?.map(item => item.title), ['明天的课']);
  await reopened.settings.set('classReminderMinutes', null);
  await reopened.widgets.publish();
  assert.deepEqual(record.notifications.at(-1), []);
});

test('S16：学期在午夜切换后，旧学期的跨午夜课程下课前仍保留提醒', async () => {
  const { host, record } = makeHost();
  const school = makeSchool();
  school.responses.cxxszhxqkb = [{ ...school.responses.cxxszhxqkb![0], SKXQ: 7, SKZC: '1', KSJC: 1, JSJC: 1 }];
  school.responses.cxxljc![0]!.ZZC = 1;
  school.responses.jc = [{ DM: 1, KSSJ: '23:50', JSSJ: '00:40' }];
  let clock = new Date('2026-09-13T15:30:00Z');
  const app = createSuperJLU(host, { client: school.client, now: () => clock });
  await app.sync.all();
  await app.settings.set('classReminderMinutes', 15);
  await app.widgets.publish();
  const [original] = record.notifications.at(-1)!;
  assert.equal(original?.expiresAt, '2026-09-14T00:40:00');

  clock = new Date('2026-09-13T16:10:00Z');
  school.responses.dqxnxq = [{ DM: '2026-2027-2' }];
  school.responses.cxxljc = [{ XQKSRQ: '2026-09-14', ZZC: 20 }];
  school.responses.cxxszhxqkb = [];
  await app.sync.all();
  await app.widgets.publish();
  assert.equal(app.state.get().calendar?.termId, '2026-2027-2');
  assert.deepEqual(record.notifications.at(-1), [original]);
});

test('C8-3：隐藏教务课后，同名同时段的个人课、Widget 和提醒都保留', async () => {
  const { host, record } = makeHost();
  const school = makeSchool();
  const app = createSuperJLU(host, { client: school.client, now: () => new Date('2026-09-06T23:30:00Z') });
  await app.sync.all();
  const official = app.state.get().slots[0]!;
  const personal = { ...official, place: '个人辅导室', weeks: [1] };
  await app.schedule.overlay({ op: 'add', slot: personal });
  await app.settings.set('classReminderMinutes', 15);
  await app.schedule.overlay({ op: 'hide', id: official.id, weeks: [1] });
  await app.widgets.publish();
  assert.deepEqual(app.schedule.week(1).map(slot => slot.place), ['个人辅导室']);
  assert.deepEqual(record.widgets.at(-1)?.sessions.filter(item => item.week === 1).map(item => item.place), ['个人辅导室']);
  assert.match(record.notifications.at(-1)?.[0]?.body ?? '', /个人辅导室/);
  await app.schedule.overlay({ op: 'undo' });
  const backup = JSON.parse(app.schedule.exportOverlay());
  backup.terms['2026-2027-1'].push({ id: 'v1-hide', op: 'hide', target: '数学|1|1-2', weeks: [1] });
  await app.schedule.importOverlay(JSON.stringify(backup));
  assert.deepEqual(app.schedule.week(1).map(slot => slot.place), ['个人辅导室']);
});

test('C8-4 / QA-1：同步显示有效的 0 学分成绩，绩点和学分与同步前一致', async () => {
  const school = makeSchool();
  const app = createSuperJLU(makeHost().host, { client: school.client });
  await app.sync.module('grades');
  const before = app.grades.compute({ scheme: 'comprehensive' });
  school.responses.xscjcx!.push({ KCM: '新生研讨课', XF: '0', XSZCJMC: '合格' },
    { KCM: '无效学分', XF: '-1', XSZCJMC: '合格' });
  assert.equal((await app.sync.module('grades')).status, 'ok');
  assert.deepEqual(app.state.get().grades.map(grade => [grade.name, grade.credit]), [['数学', 2], ['新生研讨课', 0]]);
  const after = app.grades.compute({ scheme: 'comprehensive' });
  assert.deepEqual([after.gpa, after.credits, after.courses], [before.gpa, before.credits, before.courses]);
  assert.equal(after.excluded.at(-1)?.reason, 'zero-credit');
});

test('C8-5：只改一周教室，前后导出的同一课次 UID 保持一致', async () => {
  const school = makeSchool();
  const app = createSuperJLU(makeHost().host, { client: school.client });
  await app.sync.all();
  const uids = () => [...app.schedule.exportIcs().matchAll(/^UID:(.+)$/gm)].map(match => match[1]);
  const before = uids();
  assert.ok(before.length > 1);
  await app.schedule.overlay({ op: 'edit', id: app.state.get().slots[0]!.id, week: 1, patch: { place: '二教' } });
  assert.match(app.schedule.exportIcs(), /LOCATION:二教/);
  assert.deepEqual(uids(), before);
  await app.schedule.overlay({ op: 'undo' });
  assert.deepEqual(uids(), before);
});

test('REV3-1：切换账号和重启后，各账号仍有原个人资料', async () => {
  const { host, values } = makeHost();
  const school = makeSchool();
  const opts = { dependencies: { createNetwork: fakeLogin(school) } };
  const imported = makeGrades([{ name: 'A 的课', term: 'T', scoreText: '85', credit: 2 }]);
  values.set('core_state', { ...blankSaved(), account: { username: 'A' }, term: 'T', termStart: '2026-09-07',
    imported: { name: 'a.csv', notes: [], grades: imported }, gradeSource: 'import' });
  const app = createSuperJLU(host, opts);
  await app.schedule.overlay({ op: 'add', slot: personalSlot });
  await app.grades.saveScheme({ name: 'A 的方案', base: null, selected: [imported[0]!.key] });
  await app.auth.start('B', '', false);
  assert.deepEqual([app.state.get().importedFile, app.state.get().slots.length, app.state.get().calendar], [undefined, 0, null]);
  await app.grades.importFile('b.csv', base64('课程,成绩,学分\nB 的课,95,2'));
  const restarted = createSuperJLU(host, opts);
  await restarted.auth.start('A', '', false);
  assert.equal(restarted.state.get().importedFile, 'a.csv');
  assert.equal(restarted.state.get().calendar?.termStart, '2026-09-07');
  assert.equal(restarted.state.get().slots[0]?.name, '我的课');
  assert.equal(restarted.grades.compute({ scheme: 'A 的方案' }).courses, 1);
  await restarted.auth.logout();
  assert.deepEqual([restarted.state.get().importedFile, restarted.state.get().slots.length], [undefined, 0]);
  await restarted.auth.start('B', '', false);
  assert.equal(restarted.state.get().importedFile, 'b.csv');
});

test('REV3-3：手填日期只覆盖当前学期，切回后仍能恢复', async () => {
  const { host } = makeHost();
  const school = makeSchool();
  const app = createSuperJLU(host, { client: school.client });
  await app.sync.all();
  await app.schedule.setTermStart('2026-09-14');
  school.responses.dqxnxq = [{ DM: '2026-2027-2' }];
  school.responses.cxxljc = [{ XQKSRQ: '2027-03-01', ZZC: 20 }];
  await app.sync.all();
  assert.equal(app.schedule.week(1)[0]?.date, '2027-03-01');
  school.responses.dqxnxq = [{ DM: '2026-2027-1' }];
  school.responses.cxxljc = [{ XQKSRQ: '2026-09-07', ZZC: 20 }];
  await app.sync.all();
  assert.equal(app.schedule.week(1)[0]?.date, '2026-09-14');
});

test('REV3-4：新一轮全量同步发布同学期的课表、校历和调课', async () => {
  const { host } = makeHost();
  const school = makeSchool();
  const emap = school.client.emap.bind(school.client);
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  school.client.emap = async (app, path, form) => {
    if (path.endsWith('/cxxszhxqkb.do') && form?.XNXQDM === '2026-2027-1') {
      entered.resolve();
      await release.promise;
    }
    return emap(app, path, form);
  };
  const app = createSuperJLU(host, { client: school.client });
  const old = app.sync.module('schedule');
  await entered.promise;
  school.responses.dqxnxq = [{ DM: '2026-2027-2' }];
  school.responses.cxxljc = [{ XQKSRQ: '2027-03-01', ZZC: 20 }];
  const calendar = Promise.withResolvers<void>();
  school.client.emap = async (app, path, form) => {
    const result = await emap(app, path, form);
    if (path.endsWith('/cxxljc.do')) calendar.resolve();
    return result;
  };
  const full = app.sync.all();
  await calendar.promise;
  release.resolve();
  assert.equal((await old).status, 'stale');
  const statuses = await full;
  assert.deepEqual([statuses.schedule.status, statuses.calendar.status, statuses.adjustments.status], ['ok', 'ok', 'ok']);
  assert.equal(app.state.get().calendar?.termId, '2026-2027-2');
  assert.equal(app.schedule.week(1)[0]?.date, '2027-03-01');
});

test('REV3-14：节流写入失败，暂停仍能持久化已读状态', async () => {
  const { host, values, emit } = makeHost();
  const item = { id: 'n', title: '通知', source: 'oa' as const, dept: '', publishedAt: null, pinned: false, url: '', read: false, matched: [] };
  values.set('core_state', { ...blankSaved(), notices: [item] });
  const app = createSuperJLU(host);
  await app.init();
  const set = host.store.set;
  const first = Promise.withResolvers<void>(), second = Promise.withResolvers<void>();
  let attempts = 0;
  host.store.set = async (name, value) => {
    if (name !== 'core_state') return set(name, value);
    if (++attempts === 1) {
      first.resolve();
      throw new Error('磁盘暂不可写');
    }
    await set(name, value);
    second.resolve();
  };
  app.notices.markRead('n');
  await first.promise;
  emit({ type: 'pause' });
  await Promise.race([second.promise, new Promise(resolve => setImmediate(resolve))]);
  const restarted = createSuperJLU(host);
  await restarted.init();
  assert.equal(restarted.state.get().notices[0]?.read, true);
});

test('REV1-2：OA 和学院会话过期只标记通知同步，教务和 VPN 分别更新', async () => {
  const { host } = makeHost();
  const school = makeSchool();
  let site: Site = 'oa';
  const app = createSuperJLU(host, { dependencies: {
    createNetwork: fakeLogin(school, 'A'),
    createNoticesModule: () => ({
      async refresh() { throw new SessionExpiredError(site); },
      search: () => [], detail: async () => { throw new Error(); }, image: async () => { throw new Error(); },
      markRead() {}, subscribe: async () => { throw new Error(); }, async unsubscribe() {}, channels: () => [],
    }),
  } });
  for (const value of ['oa', 'college', 'vpn', 'jwxt'] as const) {
    site = value;
    const result = await app.sync.module('notices');
    assert.equal(result.status === 'error' && result.error.code, 'session-expired');
    assert.equal(app.state.get().session.jwxt, value === 'jwxt' ? 'expired' : 'ok');
    assert.equal(app.state.get().session.vpn, value === 'vpn' || value === 'jwxt' ? 'expired' : 'none');
  }
});

test('REV3-17/19：下午的快照保留早课，演示不会取消真实提醒', async () => {
  const { host, record } = makeHost();
  const school = makeSchool();
  const app = createSuperJLU(host, { client: school.client, now: () => new Date('2026-09-07T05:00:00Z') });
  await app.sync.all();
  await app.schedule.overlay({ op: 'add', slot: personalSlot });
  await app.settings.set('classReminderMinutes', 15);
  await app.widgets.publish();
  assert.deepEqual(record.widgets.at(-1)?.sessions.slice(0, 2).map(item => item.title), ['数学', '我的课']);
  const count = record.notifications.length;
  await app.demo.enter();
  assert.equal(record.notifications.length, count);
  assert.equal(record.notifications.at(-1)?.[0]?.title, '我的课');
});

test('REV3-9：周日跨午夜课次可在周一查询并导出正确的结束日', async () => {
  const { host, record, values } = makeHost();
  values.set('core_state', { ...blankSaved(), term: 'T', termStart: '2026-09-07',
    periods: [{ n: 14, start: '23:30', end: '00:30' }],
    schoolSlots: [slotFrom({ ...personalSlot, source: 'school', weekday: 7, periods: [14, 14] })] });
  const app = createSuperJLU(host, { now: () => new Date('2026-09-13T16:15:00Z') });
  await app.init();
  assert.equal(app.schedule.next()?.end, '2026-09-14T00:30:00');
  assert.deepEqual(app.schedule.day('2026-09-14').map(item => item.date), ['2026-09-13']);
  assert.match(app.schedule.exportIcs(), /DTEND;TZID=Asia\/Shanghai:20260914T003000/);
  await app.widgets.publish();
  assert.equal(record.widgets.at(-1)?.sessions[0]?.end, '2026-09-14T00:30:00');
});

test('REV3-4：新学期课表失败时保留上次一致的离线课表', async () => {
  const { host } = makeHost();
  const school = makeSchool();
  const emap = school.client.emap.bind(school.client);
  school.client.emap = async (app, path, form) => {
    if (path.endsWith('/cxxszhxqkb.do') && form?.XNXQDM === '2026-2027-2') throw new Error('本学期课表暂不可用');
    return emap(app, path, form);
  };
  const app = createSuperJLU(host, { client: school.client });
  await app.sync.all();
  school.responses.dqxnxq = [{ DM: '2026-2027-2' }];
  school.responses.cxxljc = [{ XQKSRQ: '2027-03-01', ZZC: 20 }];
  const result = await app.sync.all();
  assert.deepEqual([result.schedule.status, result.calendar.status, result.adjustments.status], ['error', 'stale', 'stale']);
  assert.equal(app.state.get().calendar?.termId, '2026-2027-1');
  assert.equal(app.schedule.week(1)[0]?.date, '2026-09-07');
});

test('REV3-18：超过 iOS 待排上限的第 65 条可在应用恢复后登记', async () => {
  const { host, values, emit, record } = makeHost();
  let date = new Date('2026-09-06T23:00:00Z');
  const schoolSlots = Array.from({ length: 70 }, (_, i) => slotFrom({
    ...personalSlot, name: '课程' + i, source: 'school', weekday: i < 64 ? 1 : 2,
    periods: i < 64 ? [1, 1] : [2, 2],
  }));
  const saved = blankSaved();
  values.set('core_state', { ...saved, term: 'T', termStart: '2026-09-07',
    sync: { ...saved.sync, schedule: { status: 'ok', at: '2026-09-07T07:00:00' } },
    prefs: { ...saved.prefs, classReminderMinutes: 15 }, schoolSlots });
  const info = host.info;
  host.info = async () => ({ ...await info(), platform: 'ios' });
  const schedule = host.notify.schedule;
  const continued = Promise.withResolvers<void>();
  host.notify.schedule = async list => {
    await schedule(list.slice(0, 64));
    if (list[0]?.title === '课程64') continued.resolve();
  };
  const app = createSuperJLU(host, { now: () => date });
  await app.init();
  await app.widgets.publish();
  assert.equal(record.notifications.at(-1)?.length, 64);
  assert.ok(record.notifications.at(-1)?.every(item => item.title !== '课程64'));
  date = new Date('2026-09-07T01:00:00Z');
  assert.ok(record.notifications.at(-1)?.every(item => item.title !== '课程64'));
  emit({ type: 'resume' });
  await continued.promise;
  assert.equal(record.notifications.at(-1)?.[0]?.title, '课程64');
});

test('R3-1：长教师名单的课程可隐藏、编辑和重新导入', async () => {
  const { host } = makeHost();
  const school = makeSchool();
  const teacher = '张老师、'.repeat(12);
  school.responses.cxxszhxqkb![0]!.SKJS = teacher;
  const app = createSuperJLU(host, { client: school.client });
  await app.sync.module('schedule');
  const id = app.state.get().slots[0]!.id;
  await app.schedule.overlay({ op: 'hide', id, weeks: [1] });
  assert.ok(!app.state.get().slots[0]!.weeks.includes(1));
  await app.schedule.overlay({ op: 'edit', id, patch: { place: '二教' } });
  const exported = app.schedule.exportOverlay();
  await app.schedule.importOverlay(exported);
  const slot = app.state.get().slots[0]!;
  assert.equal(slot.place, '二教');
  assert.equal(slot.teacher, teacher);
  const reopened = createSuperJLU(host, { client: school.client });
  await reopened.init();
  assert.equal(reopened.state.get().slots[0]?.place, '二教');
});

test('R3-2：空培养方案同步失败并保留上次课程和课组', async () => {
  const { host } = makeHost();
  const school = makeSchool();
  school.responses.cxscfa = [{ XH: '123', PYFADM: 'P', BYNJDM: '2026' }];
  school.responses.cxscfakzkc = [{ KCH: 'MA', KCM: '微积分', KZH: 'G', XF: 3 }];
  school.responses.kzcx = [{ KZH: 'G', KZM: '基础课组', YQXF: 3 }];
  const app = createSuperJLU(host, { client: school.client });
  assert.equal((await app.sync.module('plan')).status, 'ok');
  const groups = app.state.get().completion!.groups;
  assert.equal(groups[0]?.courses[0]?.name, '微积分');
  school.responses.cxscfakzkc = school.responses.kzcx = school.responses.kzkccx = [];
  assert.equal((await app.sync.module('plan')).status, 'error');
  assert.deepEqual(app.state.get().completion?.groups, groups);
});

test('R3-6：跨学期先同步校历与考试，再同步课表', async () => {
  const { host } = makeHost();
  const school = makeSchool();
  const options = { client: school.client, now: () => new Date('2026-09-07T00:00:00Z') };
  const app = createSuperJLU(host, options);
  await app.sync.all();
  school.responses.dqxnxq = [{ DM: '2026-2027-2' }];
  school.responses.cxxljc = [{ XQKSRQ: '2027-03-01', ZZC: 20 }];
  school.responses.cxxsksap = [{ KCM: '新学期考试' }];
  assert.equal((await app.sync.module('calendar')).status, 'stale');
  assert.equal((await app.sync.module('exams')).status, 'ok');
  assert.equal(app.state.get().calendar?.termStart, '2026-09-07');
  assert.equal(app.state.get().slots.length, 1);
  const reopened = createSuperJLU(host, options);
  await reopened.sync.module('schedule');
  assert.equal(reopened.schedule.week(1)[0]?.date, '2027-03-01');
  assert.equal(reopened.state.get().exams[0]?.name, '新学期考试');
});

test('R3-13 / 宿主 v1.2：第 21 周课程、学期边界和实际提醒覆盖日期', async () => {
  const { host, record } = makeHost();
  const school = makeSchool();
  school.responses.cxxszhxqkb![0]!.SKZC = '0'.repeat(20) + '1';
  host.notify.schedule = async () => ({ coveredThrough: '2027-01-25T07:45:00', scheduled: 1, remaining: 0 });
  const app = createSuperJLU(host, { client: school.client, now: () => new Date('2027-01-24T23:00:00Z') });
  await app.sync.all();
  await app.widgets.publish();
  assert.equal(app.schedule.currentWeek(), 21);
  assert.equal(app.state.get().calendar?.weeks, 21);
  assert.equal(app.state.get().classReminderCoveredThrough, '2027-01-25');
  assert.equal(record.widgets.at(-1)?.termBoundary, '2027-02-01');
});

test('R3-25：失效的个人修改可以确认、转为自定义课和按 ID 移除', async () => {
  const app = createSuperJLU(makeHost().host);
  const edit = { id: 'stale', op: 'edit', target: '旧课程|1|1-2', weeks: [1], base: { weeks: [1, 2], location: '一教', teacher: '' }, set: { location: '二教' } };
  const imported = await app.schedule.importOverlay(JSON.stringify({ version: 2, terms: { '': [edit] } }));
  assert.equal(imported.issues.length, 1);
  assert.equal(app.schedule.overlayEdits()[0]?.id, 'stale');
  await app.schedule.overlay({ op: 'ack', id: 'stale' });
  assert.deepEqual(app.schedule.overlayEdits()[0]?.issues, []);
  await app.schedule.overlay({ op: 'detach', id: 'stale' });
  assert.deepEqual(app.state.get().slots.map(s => [s.name, s.place, s.weeks]), [['旧课程', '二教', [1]]]);
  await app.schedule.overlay({ op: 'remove', id: 'stale' });
  assert.deepEqual(app.schedule.overlayEdits(), []);
});

test('R3C-2（P3-1）：WebVPN 失效后立即更新会话状态', async () => {
  const { NetworkError } = await import('../../src/internal.ts');
  const { host } = makeHost();
  const school = makeSchool();
  school.client.emap = async () => { throw new NetworkError('need-vpn', '模拟 WebVPN 过期'); };
  const fake = createSuperJLU(host, { client: school.client, dependencies: {
    createNetwork: () => ({ auth: {}, vpn: {}, client: school.client, restore: async () => {},
      session: () => ({ jwxt: 'ok', vpn: 'ok', checkedAt: null }), username: () => undefined,
      savedAccounts: () => [], setRoute: async () => {} }),
  } });
  await fake.init();
  assert.equal(fake.state.get().session.vpn, 'ok');
  assert.equal((await fake.sync.module('grades')).error?.code, 'need-vpn');
  assert.equal(fake.state.get().session.vpn, 'expired');
});

test('R3C-3（P3-2）：教务节次表确认关闭的深夜节次不会用默认值补回', async () => {
  const { host } = makeHost();
  const school = makeSchool();
  school.responses.jc = [...Array.from({ length: 11 }, (_, i) => ({ DM: i + 1, KSSJ: '0800', JSSJ: '0845' })),
    { DM: 12, KSSJ: '2115', JSSJ: '2200', SFSY: '0' }];
  const app = createSuperJLU(host, { client: school.client });
  await app.sync.module('periods');
  assert.deepEqual(app.state.get().periods.map(period => period.n), Array.from({ length: 11 }, (_, i) => i + 1));
});

test('R3-6：全量同步时新课表暂缺，校历和考试仍入学期档案', async () => {
  const { host } = makeHost();
  const school = makeSchool();
  let broken = false;
  const emap = school.client.emap;
  school.client.emap = async (id, path, form) => {
    if (broken && path.endsWith('/cxxszhxqkb.do')) throw new Error('课表暂缺');
    return emap(id, path, form);
  };
  const opts = { client: school.client };
  const app = createSuperJLU(host, opts);
  await app.sync.all();
  broken = true;
  school.responses.dqxnxq = [{ DM: '2026-2027-2' }];
  school.responses.cxxljc = [{ XQKSRQ: '2027-03-01', ZZC: 20 }];
  school.responses.cxxsksap = [{ KCM: '新学期考试' }];
  await app.sync.all();
  assert.equal(app.state.get().calendar?.termId, '2026-2027-1');
  broken = false;
  const restarted = createSuperJLU(host, opts);
  await restarted.sync.module('schedule');
  assert.equal(restarted.state.get().calendar?.termStart, '2027-03-01');
  assert.equal(restarted.state.get().exams[0]?.name, '新学期考试');
});

test('ui-P3：重复请求相同课表只发布一次，25 门课快照留出整学期预算', async t => {
  const { host, record, values } = makeHost();
  const weeks = Array.from({ length: 20 }, (_, index) => index + 1);
  const schoolSlots = Array.from({ length: 25 }, (_, i) => slotFrom({
    ...personalSlot, name: '课程' + i, teacher: '任课教师', place: '第三教学楼 203', source: 'school',
    weekday: (i % 5 + 1) as 1 | 2 | 3 | 4 | 5, periods: [i % 10 + 1, i % 10 + 1], weeks,
  }));
  const saved = blankSaved();
  values.set('core_state', { ...saved, term: 'T', termStart: '2026-09-07',
    sync: { ...saved.sync, schedule: { status: 'ok', at: '2026-09-07T07:00:00' } },
    prefs: { ...saved.prefs, classReminderMinutes: 15 }, schoolSlots });
  const app = createSuperJLU(host, { now: () => new Date('2026-09-06T23:00:00Z') });
  const started = performance.now();
  await app.init();
  await app.widgets.publish();
  const elapsed = performance.now() - started;
  await app.widgets.publish();
  assert.equal(record.widgets.length, 1);
  assert.equal(record.notifications.length, 1);
  assert.equal(record.widgets[0]?.sessions.length, 500);
  assert.equal(record.widgets[0]?.coveredThrough, '2027-01-24');
  assert.equal(record.notifications[0]?.length, 500);
  const bytes = Buffer.byteLength(JSON.stringify(record.widgets[0]));
  assert.ok(bytes <= 256 * 1024);
  t.diagnostic(`快照 ${bytes} B，初始化和首次发布 ${elapsed.toFixed(2)} ms`);
});

test('FX-R5 / R3A-5 / R3W-4：小组件区分未知学期和整周无课', async () => {
  const { host, record } = makeHost();
  const school = makeSchool();
  school.responses.cxxszhxqkb = [];
  const app = createSuperJLU(host, { now: () => new Date('2026-09-06T16:30:00Z'), client: school.client });
  await app.init();
  await app.widgets.publish();
  assert.equal(record.widgets.at(-1)?.coveredThrough, null);
  await app.sync.all();
  await app.widgets.publish();
  assert.equal(record.widgets.at(-1)?.coveredThrough, '2027-01-24');
  assert.deepEqual(record.widgets.at(-1)?.sessions, []);
});

test('core-B34：整体改期在个人接口为空时更新课表、提醒和日历', async () => {
  const { host, record } = makeHost();
  const school = makeSchool();
  school.responses.cxztdkjl = [{ SKXQ: 1, SKZC: '1000', XSKXQ: 2, XSKZC: '1000' }, { UNKNOWN: '其它部署' }];
  const app = createSuperJLU(host, { now: () => new Date('2026-09-06T23:00:00Z'), client: school.client });
  await app.sync.all();
  await app.settings.set('classReminderMinutes', 15);
  await app.widgets.publish();
  assert.deepEqual(app.schedule.day('2026-09-07'), []);
  assert.deepEqual(app.schedule.day('2026-09-08').map(session => session.name), ['数学']);
  assert.match(app.schedule.exportIcs(), /DTSTART;TZID=Asia\/Shanghai:20260908T080000/);
  assert.equal(record.notifications.at(-1)?.[0]?.at, '2026-09-08T07:45:00');
});

test('core-B35：学期查询超时只回用已知学期，真实会话过期仍按过期处理', async () => {
  const { host } = makeHost();
  const school = makeSchool();
  const app = createSuperJLU(host, { client: school.client });
  assert.equal((await app.sync.all()).schedule.status, 'ok');
  const emap = school.client.emap;
  let failed: Error = new NetworkError('timeout', '学期查询超时');
  school.client.emap = async (...args) => {
    if (args[1].endsWith('/dqxnxq.do')) throw failed;
    return emap(...args);
  };
  school.responses.cxxszhxqkb![0]!.KCM = '缓存学期的新课表';
  const result = await app.sync.all();
  assert.equal(result.schedule.status, 'stale');
  assert.match(result.schedule.error?.message ?? '', /学期.*未确认/);
  assert.equal(app.state.get().slots[0]?.name, '缓存学期的新课表');
  failed = new SessionExpiredError('jwxt');
  assert.equal((await app.sync.all()).schedule.status, 'error');
  assert.equal(app.state.get().session.jwxt, 'expired');
});

test('core-B28：培养方案状态优先采用明确文字，裸代码不算作完成', () => {
  const courses = normalizePlan([
    { KCM: '重修', XDZT: '未通过' }, { KCM: '不明编码', XDZT: '1' },
    { KCM: '已修课程', XDZT: '已修' }, { KCM: '已选', XDZT: '1', SFXK: '1' },
  ]);
  const view = renderCompletion(null, { courses, nodes: [], fetchedAt: '' }, [], []);
  assert.deepEqual(view?.groups[0]?.courses.map(course => course.status), ['未通过', '未修', '已修', '在修']);
});

test('Linux L8：恢复时重新读取宿主能力，迟到的通知服务能登记计划', async () => {
  const { host, record, emit, values } = makeHost();
  const info = host.info;
  let notifications = false;
  host.info = async () => ({ ...await info(), capabilities: notifications ? ['widgets', 'schedule-notifications'] : ['widgets'] });
  let scheduled = Promise.withResolvers<void>();
  const schedule = host.notify.schedule;
  host.notify.schedule = async value => { await schedule(value); scheduled.resolve(); };
  values.set('core_state', { ...blankSaved(), term: 'T', termStart: '2026-09-07',
    prefs: { ...blankSaved().prefs, classReminderMinutes: 5 },
    schoolSlots: [slotFrom({ ...personalSlot, name: '数学', source: 'school' })] });
  const app = createSuperJLU(host, { now: () => new Date('2026-09-06T23:00:00Z') });
  await app.init();
  await app.widgets.publish();
  assert.equal(record.notifications.length, 0);
  notifications = true;
  emit({ type: 'resume' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(record.notifications.length, 1);
  await scheduled.promise;
  assert.equal(record.notifications[0]?.[0]?.title, '数学');
});

test('core-B4 / core-B6：正常第 13 节完整导出，缺时刻按课名提示，UID 稳定且互异', async () => {
  const { host, values } = makeHost();
  const period = { n: 13, start: '22:00', end: '22:40' };
  const makeSlot = (name: string, n: number, weekday: 1 | 2 = 1) =>
    slotFrom({ ...personalSlot, name, weekday, periods: [n, n], source: 'school' });
  values.set('core_state', { ...blankSaved(), term: 'T', termStart: '2026-09-07', periods: [period],
    schoolSlots: [makeSlot('晚课', 13), makeSlot('缺时刻', 15)] });
  const app = createSuperJLU(host);
  await app.init();
  const skipped: string[] = [];
  const exportUids = () => [...app.schedule.exportIcs({ onSkipped: session => skipped.push(session.name) }).matchAll(/^UID:(.+)$/gm)]
    .map(match => match[1]);
  const first = exportUids(), second = exportUids();
  assert.equal(first.length, 1);
  assert.equal(second.length, 1);
  assert.equal(second[0], first[0]);
  assert.deepEqual(skipped, ['缺时刻', '缺时刻']);
  assert.match(app.schedule.exportIcs(), /SUMMARY:晚课/);
  await app.schedule.overlay({ op: 'add', slot: { ...personalSlot, name: '第二门', weekday: 2, periods: [13, 13] } });
  const combined = exportUids();
  assert.equal(combined.length, 2);
  assert.equal(new Set(combined).size, 2);
});

test('ui-B7：恢复学校开学日期时同时保存另一项偏好', async () => {
  const { host } = makeHost();
  const school = makeSchool();
  const app = createSuperJLU(host, { client: school.client });
  await app.sync.all();
  await app.schedule.setTermStart('2026-09-14');
  await Promise.all([app.schedule.setTermStart(null), app.settings.set('applyAdjustments', false)]);
  const reopened = createSuperJLU(host);
  await reopened.init();
  assert.deepEqual([reopened.state.get().calendar?.termStart, reopened.state.get().prefs.applyAdjustments], ['2026-09-07', false]);
});

test('ui-P1 / ui-P5：重复读视图使用内存，大档案的小设置记录写盘开销', async t => {
  const { host, values } = makeHost();
  const grades = makeGrades(Array.from({ length: 500 }, (_, i) => ({
    name: '课程' + i, credit: 2, scoreText: '90', term: '2026-2027-1',
  })));
  const plan = { courses: normalizePlan(Array.from({ length: 400 }, (_, i) => ({ KCM: '培养方案' + i, XF: 2 }))), nodes: [], fetchedAt: '' };
  values.set('core_state', { ...blankSaved(), schoolGrades: grades, plan });
  const app = createSuperJLU(host);
  await app.init();
  let reads = 0, bytes = 0;
  const get = host.store.get, set = host.store.set;
  host.store.get = async key => { if (key === 'core_state') reads++; return get(key); };
  host.store.set = async (key, value) => { if (key === 'core_state') bytes += Buffer.byteLength(JSON.stringify(value)); await set(key, value); };
  for (let i = 0; i < 12; i++) assert.equal(app.state.get().grades.length, 500);
  assert.equal(reads, 0);
  const started = performance.now();
  await app.settings.set('theme', 'dark');
  assert.equal(app.state.get().prefs.theme, 'dark');
  assert.ok(bytes > 0);
  t.diagnostic(`修改主题，业务档案写入 ${bytes} B，读取 ${reads} 次，含批处理等待 ${(performance.now() - started).toFixed(2)} ms`);
});

test('R4-9：当前学期只有校历归档时仍可显式导出课表与考试', async () => {
  const { host } = makeHost(), { client } = makeSchool();
  const app = createSuperJLU(host, { client });
  await app.sync.module('calendar', { term: '2026-2027-1' });
  await app.sync.module('schedule');
  await app.sync.module('exams');
  for (const kind of ['schedule', 'exams'] as const) {
    const csv = await app.data!.exportCsv(kind, '2026-2027-1');
    assert.match(csv, /数学/);
    assert.equal(csv, await app.data!.exportCsv(kind));
  }
});

for (const [kind, endpoint] of [['schedule', 'cxxszhxqkb'], ['exams', 'cxxsksap']] as const) {
  test(`R5-7：当前学期显式与默认导出使用最新${kind === 'schedule' ? '课表' : '考试'}`, async () => {
    const { host } = makeHost(), school = makeSchool();
    const app = createSuperJLU(host, { client: school.client });
    const term = '2026-2027-1';
    const row = school.responses[endpoint]![0]!;
    row.KCM = '旧归档';
    assert.equal((await app.sync.module(kind, { term })).status, 'ok');
    assert.match(await app.data!.exportCsv(kind, term), /旧归档/);

    row.KCM = '本次同步';
    assert.equal((await app.sync.module(kind)).status, 'ok');
    const current = await app.data!.exportCsv(kind);
    assert.match(current, /本次同步/);
    assert.equal(await app.data!.exportCsv(kind, term), current);

    row.KCM = '指定当前学期同步';
    assert.equal((await app.sync.module(kind, { term })).status, 'ok');
    const explicit = await app.data!.exportCsv(kind, term);
    assert.match(explicit, /指定当前学期同步/);
    assert.equal(await app.data!.exportCsv(kind), explicit);
  });
}

test('R5-6：来回切换学期时只恢复该学期的真实同步记录', async () => {
  const { host, record } = makeHost(), school = makeSchool();
  let instant = Date.parse('2026-09-06T23:00:00Z');
  const options = { client: school.client, now: () => new Date(instant) };
  const app = createSuperJLU(host, options);
  const first = '2026-2027-1', second = '2026-2027-2', third = '2027-2028-1';
  const select = async (term: string, monday: string) => {
    instant += 60_000;
    school.responses.dqxnxq![0]!.DM = term;
    school.responses.cxxljc![0]!.XQKSRQ = monday;
    assert.equal((await app.sync.module('calendar')).status, 'ok');
    assert.equal(app.state.get().calendar?.termId, term);
  };
  await app.sync.module('calendar');
  school.responses.cxxszhxqkb = [];
  const confirmed = await app.sync.module('schedule');
  const exams = await app.sync.module('exams');
  assert.equal(confirmed.status, 'ok');
  assert.equal(exams.status, 'ok');
  instant = Date.parse('2027-01-25T00:00:00Z');
  await select(second, '2027-03-01');
  await select(third, '2027-09-06');
  await select(second, '2027-03-01');
  const reopened = createSuperJLU(host, options);
  await reopened.init();
  await reopened.widgets.publish();
  assert.deepEqual(reopened.state.get().sync.schedule, { status: 'stale', at: null });
  assert.deepEqual(reopened.state.get().sync.exams, { status: 'stale', at: null });
  assert.deepEqual(record.widgets.at(-1)?.sessions, []);
  assert.equal(record.widgets.at(-1)?.coveredThrough, null);

  await select(first, '2026-09-07');
  await app.widgets.publish();
  assert.deepEqual(app.state.get().sync.schedule, confirmed);
  assert.deepEqual(app.state.get().sync.exams, exams);
  assert.equal(record.widgets.at(-1)?.coveredThrough, null);
});

test('R5-6：个人课可出现在小组件中，但不确认此前课表覆盖', async () => {
  const { host, record } = makeHost(), school = makeSchool();
  const app = createSuperJLU(host, { client: school.client, now: () => new Date('2026-09-06T23:00:00Z') });
  await app.sync.module('calendar');
  await app.schedule.overlay({ op: 'add', slot: { ...personalSlot, weekday: 7, periods: [1, 1], weeks: [20] } });
  await app.widgets.publish();
  assert.deepEqual(record.widgets.at(-1)?.sessions.map(item => item.title), ['我的课']);
  assert.equal(record.widgets.at(-1)?.coveredThrough, null);

  school.responses.cxxszhxqkb = [];
  assert.equal((await app.sync.module('schedule')).status, 'ok');
  await app.schedule.overlay({ op: 'add', slot: { ...personalSlot, name: '学期后的个人课', weeks: [21] } });
  await app.widgets.publish();
  assert.deepEqual(record.widgets.at(-1)?.sessions.map(item => item.title), ['我的课', '学期后的个人课']);
  assert.equal(record.widgets.at(-1)?.coveredThrough, '2027-01-24');
});

test('R5-6：旧档案中来源不明的空课表在重新同步前不标为已覆盖', async () => {
  const { host, values, record } = makeHost(), school = makeSchool();
  const saved = blankSaved();
  saved.term = '2026-2027-1';
  saved.schoolCalendar = { termId: saved.term, termName: saved.term, termStart: '2026-09-07', weeks: 20, source: 'school' };
  saved.sync.schedule = { status: 'ok', at: '2026-09-06T12:00:00' };
  values.set('core_state', saved);
  const app = createSuperJLU(host, { client: school.client, now: () => new Date('2026-09-06T23:00:00Z') });
  await app.init();
  await app.widgets.publish();
  assert.deepEqual(app.state.get().sync.schedule, { status: 'stale', at: null });
  assert.equal(record.widgets.at(-1)?.coveredThrough, null);

  school.responses.cxxszhxqkb = [];
  assert.equal((await app.sync.module('schedule')).status, 'ok');
  await app.widgets.publish();
  assert.equal(record.widgets.at(-1)?.coveredThrough, '2027-01-24');
});

test('R5-11：App、CLI 和 MCP 的 auto 统一按换算表启用状态选择绩点', async () => {
  for (const [scores, expected] of [
    [[], { rule: 'jlu-2016', gpa: 4 }],
    [[[90, 4.3]], { rule: 'jlu-new', gpa: 4.3 }],
  ] as const) {
    const { host } = makeHost(), school = makeSchool();
    const app = createSuperJLU(host, { client: school.client, newGpaRule: { cohorts: { from: 2025 }, scores } });
    await app.settings.set('cohort', 2025);
    assert.equal((await app.sync.module('grades')).status, 'ok');
    await app.settings.set('gpaRule', 'auto');
    const appResult = app.grades.compute({ scheme: 'comprehensive' });
    assert.deepEqual({ rule: appResult.rule, gpa: appResult.gpa }, expected);
    await app.settings.set('gpaRule', 'reported');
    assert.equal(app.grades.effectiveRule(), 'reported');

    let output = '', error = '';
    assert.equal(await app.cli.run(['gpa', '--rule', 'auto', '--json'], {
      out: text => { output += text; }, err: text => { error += text; },
    }), 0, error);
    const cli = JSON.parse(output);
    const reply = await app.mcp.handle(request('tools/call', { name: 'compute_gpa', arguments: { rule: 'auto' } })) as {
      result?: { structuredContent?: { rule: string; gpa: number | null } };
    };
    const mcp = reply.result?.structuredContent;
    assert.ok(mcp, JSON.stringify(reply));
    assert.deepEqual([{ rule: cli.rule, gpa: cli.gpa }, { rule: mcp.rule, gpa: mcp.gpa }], [expected, expected]);
  }
});

test('R4-10：小组件区分仅有校历、课次缺时间和确认的空课表', async () => {
  const { host, record } = makeHost(), school = makeSchool();
  const app = createSuperJLU(host, { client: school.client, now: () => new Date('2026-09-06T23:00:00Z') });
  await app.sync.module('calendar');
  await app.widgets.publish();
  assert.equal(app.state.get().sync.schedule.status, 'stale');
  assert.equal(record.widgets.at(-1)?.coveredThrough, null);
  school.responses.cxxszhxqkb![0]!.JSJC = 3;
  await app.sync.module('schedule');
  await app.sync.module('periods');
  await app.widgets.publish();
  assert.equal(record.widgets.at(-1)?.coveredThrough, null);
  school.responses.cxxszhxqkb = [];
  await app.sync.module('schedule');
  await app.widgets.publish();
  assert.equal(record.widgets.at(-1)?.coveredThrough, '2027-01-24');
  assert.deepEqual(record.widgets.at(-1)?.sessions, []);
});

test('R4-12：超预算的小组件快照保留从今天起的完整日期', async t => {
  const { host, record } = makeHost(), school = makeSchool();
  school.responses.cxxszhxqkb = Array.from({ length: 42 }, (_, i) => ({
    KCM: '课程名称'.repeat(8) + i, SKXQ: i % 7 + 1, KSJC: i % 6 + 1, JSJC: i % 6 + 1,
    SKZC: '1'.repeat(24), SKJS: '任课教师'.repeat(5), JASMC: '课程地点'.repeat(8), JXBID: 'class' + i,
  }));
  const app = createSuperJLU(host, { client: school.client, now: () => new Date('2026-09-06T23:00:00Z') });
  await app.sync.module('calendar');
  await app.sync.module('schedule');
  const start = performance.now();
  await app.widgets.publish();
  const snapshot = record.widgets.at(-1)!;
  const bytes = Buffer.byteLength(JSON.stringify(snapshot));
  assert.ok(bytes <= 256 * 1024);
  assert.ok(snapshot.sessions.length > 6 && snapshot.sessions.length < 1008);
  assert.equal(snapshot.sessions.length % 6, 0);
  assert.equal(snapshot.coveredThrough, snapshot.sessions.at(-1)?.start.slice(0, 10));
  assert.equal(snapshot.termBoundary, '2027-02-22');
  assert.deepEqual(new Set(snapshot.sessions.map(s => s.start.slice(0, 10))).size, snapshot.sessions.length / 6);
  t.diagnostic(`${snapshot.sessions.length}/1008 节，${bytes} B，等待发布 ${(performance.now() - start).toFixed(2)} ms`);
});

test('R6 Codex #6：前后两份校历不确认中间时段的覆盖', async () => {
  const { host, record } = makeHost(), school = makeSchool();
  let instant = new Date('2027-01-24T16:00:00Z'); // 上海时间 1 月 25 日零点
  const app = createSuperJLU(host, { now: () => instant, client: school.client });
  await app.sync.module('calendar');
  await app.widgets.publish();
  assert.equal(record.widgets.at(-1)?.coveredThrough, null);

  school.responses.dqxnxq = [{ DM: '2026-2027-2' }];
  school.responses.cxxljc = [{ XQKSRQ: '2027-03-01', ZZC: 20 }];
  await app.sync.module('calendar');
  await app.widgets.publish();
  assert.equal(record.widgets.at(-1)?.coveredThrough, null);
  assert.deepEqual(record.widgets.at(-1)?.sessions, []);

  school.responses.dqxnxq = [{ DM: '2026-2027-1' }];
  school.responses.cxxljc = [{ XQKSRQ: '2026-09-07', ZZC: 20 }];
  await app.sync.module('calendar');
  await app.widgets.publish();
  assert.equal(app.state.get().calendar?.termId, '2026-2027-1');
  assert.equal(record.widgets.at(-1)?.termBoundary, '2027-01-25');
  assert.equal(record.widgets.at(-1)?.coveredThrough, null);

  instant = new Date('2027-02-28T16:00:00Z'); // 上海时间 3 月 1 日零点
  await app.widgets.publish();
  assert.equal(record.widgets.at(-1)?.coveredThrough, null);
});

test('R5A 范围外 #2：只同步了未来的课表时，今天的覆盖仍未知', async () => {
  const { host, record } = makeHost(), school = makeSchool();
  const app = createSuperJLU(host, { now: () => new Date('2026-09-06T15:00:00Z'), client: school.client });
  assert.equal((await app.sync.module('calendar')).status, 'ok');
  assert.equal((await app.sync.module('schedule')).status, 'ok');
  await app.widgets.publish();
  assert.equal(record.widgets.at(-1)?.coveredThrough, null);
  assert.ok(record.widgets.at(-1)?.sessions.length);
});
