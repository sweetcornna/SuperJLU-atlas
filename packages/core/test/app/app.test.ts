import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { createSuperJLU } from '../../src/index.ts';
import { makeGrades, restoreSchemes } from '../../src/grades/index.ts';
import { normalizePlan } from '../../src/jwxt/plan.ts';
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
