import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import type { CoreDependencies } from '../../src/app.ts';
import { SessionExpiredError } from '../../src/internal.ts';
import type { Site } from '../../src/internal.ts';
import { createSuperJLU } from '../../src/index.ts';
import { makeGrades, restoreSchemes } from '../../src/grades/index.ts';
import { normalizePlan } from '../../src/jwxt/plan.ts';
import { slotFrom } from '../../src/timetable/index.ts';
import { blankSaved } from '../../src/state.ts';
import { makeHost, makeSchool } from './fake.ts';

test('ui-B5/B7/B8/B20：离线启动、同步合并、独立偏好更新与加密存储恢复', async () => {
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
  assert.ok(record.widgets.at(-1)?.sessions.some((session: { title: string }) => session.title === '空白格新课'));
  await core.demo.exit();
  assert.equal(core.state.get().slots.length, 0);
});

test('14 天 Widget 快照和上课提醒都按北京时间应用停课与个人修改', async () => {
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
  assert.deepEqual(widget.sessions.map(item => [item.title, item.start]), [['自习', '2026-09-07T10:00:00'], ['数学', '2026-09-14T08:00:00']]);
  assert.deepEqual(record.notifications.at(-1)?.map(item => [item.title, item.at]), [['自习', '2026-09-07T09:45:00'], ['数学', '2026-09-14T07:45:00']]);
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
  values.set('core_state', { ...blankSaved(), term: 'T', termStart: '2026-09-07',
    prefs: { ...blankSaved().prefs, classReminderMinutes: 15 }, schoolSlots });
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
  const options = { client: school.client };
  const app = createSuperJLU(host, options);
  await app.sync.all();
  school.responses.dqxnxq = [{ DM: '2026-2027-2' }];
  school.responses.cxxljc = [{ XQKSRQ: '2027-03-01', ZZC: 20 }];
  school.responses.cxxsksap = [{ KCM: '新学期考试' }];
  assert.equal((await app.sync.module('calendar')).status, 'ok');
  assert.equal((await app.sync.module('exams')).status, 'ok');
  assert.equal(app.state.get().calendar?.termStart, '2027-03-01');
  assert.equal(app.state.get().slots.length, 0);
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
