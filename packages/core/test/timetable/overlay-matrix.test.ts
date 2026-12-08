import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSuperJLU } from '../../src/index.ts';
import type { StateArchive } from '../../src/state.ts';
import { makeHost, makeSchool } from '../app/fake.ts';

const term = '2026-2027-1';
const at = () => new Date('2026-09-06T23:30:00Z');
const first = { KCM: '数学', SKXQ: 1, KSJC: 1, JSJC: 2, SKZC: '1100', SKJS: '张/01', JASMC: '一', JXBID: 'A' };
const later = { ...first, SKZC: '0011', JASMC: '二' };
const sameRoom = { ...first, SKZC: '0011' };
const wednesday = { ...first, SKXQ: 3, JASMC: '二' };
const otherClass = { ...first, SKZC: '0110', JASMC: '二', JXBID: 'B' };
const backup = JSON.stringify({ version: 1, ops: [
  { id: 'legacy01', op: 'edit', target: '数学|1|1-2', weeks: null, set: { location: '旧' } },
] });

const changes = ['不变', '条目 ID 变化', '换教室', '延长周次', '撤下所点条目', '整门课删除'] as const;
const actions = ['只改这一周', '改所有周', '本周不上', '删除这门课', 'v1 手动导入', '桌面首启 v1 迁移'] as const;
type Row = readonly [string, string, string, string, string, string];

// 每格列出显示的教室和周次。周三标「周三」，— 表示没有课，* 表示保留修改并提示暂未生效。
const matrix: { shape: string; sibling?: typeof first; rows: readonly [Row, Row, Row, Row, Row, Row] }[] = [
  { shape: '单段', rows: [
    ['改1 一2', '改1 一2', '改1 三2', '改1 一23', '—*', '—*'],
    ['改12', '改12', '改12', '改123', '—*', '—*'],
    ['一2', '一2', '三2', '一23', '—*', '—*'],
    ['—', '—', '—', '—', '—*', '—*'],
    ['旧12', '旧12', '旧12', '旧123', '—*', '—*'],
    ['旧12', '旧12', '旧12', '旧123', '—*', '—*'],
  ] },
  { shape: '同班同时段分两段', sibling: later, rows: [
    ['改1 一2 二34', '改1 一2 二34', '改1 三2 二34', '改1 一23 二34', '二34*', '—*'],
    ['改12 二34', '改12 二34', '改12 二34', '改123 二34', '二34*', '—*'],
    ['一2 二34', '一2 二34', '三2 二34', '一23 二34', '二34*', '—*'],
    ['二34', '二34', '二34', '二34', '二34*', '—*'],
    ['旧12 旧34', '旧12 旧34', '旧12 旧34', '旧123 旧34', '旧34', '—*'],
    ['旧12 旧34', '旧12 旧34', '旧12 旧34', '旧123 旧34', '旧34', '—*'],
  ] },
  { shape: 'R12-1 同班同教室同时段按周分段', sibling: sameRoom, rows: [
    ['改1 一2 一34', '改1 一2 一34', '改1 三2 一34', '改1 一23 一34', '一34*', '—*'],
    ['改12 一34', '改12 一34', '改12 一34', '改123 一34', '一34*', '—*'],
    ['一2 一34', '一2 一34', '三2 一34', '一23 一34', '一34*', '—*'],
    ['一34', '一34', '一34', '一34', '一34*', '—*'],
    ['旧12 旧34', '旧12 旧34', '旧12 旧34', '旧123 旧34', '旧34', '—*'],
    ['旧12 旧34', '旧12 旧34', '旧12 旧34', '旧123 旧34', '旧34', '—*'],
  ] },
  { shape: '同班周一周三各一次', sibling: wednesday, rows: [
    ['改1 一2 二12周三', '改1 一2 二12周三', '改1 三2 二12周三', '改1 一23 二12周三', '二12周三*', '—*'],
    ['改12 二12周三', '改12 二12周三', '改12 二12周三', '改123 二12周三', '二12周三*', '—*'],
    ['一2 二12周三', '一2 二12周三', '三2 二12周三', '一23 二12周三', '二12周三*', '—*'],
    ['二12周三', '二12周三', '二12周三', '二12周三', '二12周三*', '—*'],
    ['旧12 二12周三', '旧12 二12周三', '旧12 二12周三', '旧123 二12周三', '二12周三*', '—*'],
    ['旧12 二12周三', '旧12 二12周三', '旧12 二12周三', '旧123 二12周三', '二12周三*', '—*'],
  ] },
  { shape: '同名不同教学班', sibling: otherClass, rows: [
    ['改1 一2 二23', '改1 一2 二23', '改1 三2 二23', '改1 一23 二23', '二23*', '—*'],
    ['改12 二23', '改12 二23', '改12 二23', '改123 二23', '二23*', '—*'],
    ['一2 二23', '一2 二23', '三2 二23', '一23 二23', '二23*', '—*'],
    ['二23', '二23', '二23', '二23', '二23*', '—*'],
    ['旧12 旧23', '旧12 旧23', '旧12 旧23', '旧123 旧23', '旧23', '—*'],
    ['旧12 旧23', '旧12 旧23', '旧12 旧23', '旧123 旧23', '旧23', '—*'],
  ] },
];

function fixture(sibling?: typeof first, migrated?: string) {
  const { host, record, values } = makeHost();
  const school = makeSchool();
  const siblings = sibling ? [sibling] : [];
  school.responses.cxxszhxqkb = [first, ...siblings];
  if (migrated) host.legacy = {
    list: async () => ['data/schedule_overlay.json'],
    read: async () => Buffer.from(migrated).toString('base64'),
  };
  const open = () => createSuperJLU(host, { client: school.client, now: at });
  return { school, siblings, record, values, open, app: open() };
}

type App = ReturnType<typeof createSuperJLU>;
function snapshot(app: App) {
  const slots = app.state.get().slots.map(slot => slot.place + slot.weeks.join('') + (slot.weekday === 3 ? '周三' : ''));
  const pending = app.schedule.overlayEdits().some(edit => edit.issues.some(issue => issue.includes('暂未生效')));
  return { slots: slots.sort(), pending };
}
function expected(cell: string) {
  const value = cell.replace('*', '');
  return { slots: value === '—' ? [] : value.split(' ').sort(), pending: cell.endsWith('*') };
}

for (const { shape, sibling, rows } of matrix) {
  for (const [action, row] of rows.entries()) {
    test(`${shape} × ${actions[action]}`, async t => {
      for (const [change, cell] of row.entries()) await t.test(changes[change]!, async () => {
        const { app, open, school, siblings } = fixture(sibling, action === 5 ? backup : undefined);
        await app.sync.all();
        const id = app.schedule.week(1).find(slot => slot.place === '一')?.slotId;
        if (action < 4) assert.ok(id);
        if (action === 0) await app.schedule.overlay({ op: 'edit', id: id!, week: 1, patch: { place: '改' } });
        if (action === 1) await app.schedule.overlay({ op: 'edit', id: id!, patch: { place: '改' } });
        if (action === 2) await app.schedule.overlay({ op: 'hide', id: id!, weeks: [1] });
        if (action === 3) await app.schedule.overlay({ op: 'hide', id: id! });
        if (action === 4) assert.equal((await app.schedule.importOverlay(backup)).applied, 1);
        assert.deepEqual(snapshot(app), expected(row[0]));
        const saved = app.schedule.exportOverlay();

        const updated = [first, { ...first, SKJS: '李/02' }, { ...first, JASMC: '三' }, { ...first, SKZC: '1110' }];
        school.responses.cxxszhxqkb = change === 5 ? [] : change === 4 ? siblings : [...siblings, updated[change]!];
        assert.equal((await app.sync.module('schedule')).status, 'ok');
        assert.deepEqual(snapshot(app), expected(cell));
        const reopened = open();
        await reopened.init();
        assert.deepEqual(snapshot(reopened), expected(cell));
        assert.equal(reopened.schedule.exportOverlay(), saved);
      });
    });
  }
}

test('C9-3 / R11-2：有交集的候选才按原教室区分，仍有歧义时保留隐藏', async () => {
  const { app, school } = fixture(later);
  await app.sync.all();
  await app.schedule.overlay({ op: 'hide', id: app.schedule.week(1)[0]!.slotId });
  const overlap = { ...first, SKZC: '1010', SKJS: '李/02' };
  const another = { ...first, JASMC: '三', SKZC: '0101' };
  school.responses.cxxszhxqkb = [later, another, overlap];
  await app.sync.module('schedule');
  assert.deepEqual(snapshot(app), expected('二34 三24'));

  school.responses.cxxszhxqkb = [{ ...later, JASMC: '一', SKJS: '赵/03' }, another, { ...overlap, JASMC: '四' }];
  await app.sync.module('schedule');
  assert.deepEqual(snapshot(app), expected('一34 三24 四13*'));

  school.responses.cxxszhxqkb = [{ ...later, JASMC: '一', SKJS: '赵/03' }, { ...overlap, JASMC: '四' }];
  await app.sync.module('schedule');
  assert.deepEqual(snapshot(app), expected('一34'));
});

for (const migrate of [false, true]) {
  for (const hide of [false, true]) {
    test(`R11-3：v1 ${migrate ? '首启迁移' : '手动导入'}后${hide ? '隐藏' : '编辑'}第 3 周所点的那段`, async () => {
      const { app, open, school } = fixture(later, migrate ? backup : undefined);
      await app.sync.all();
      if (!migrate) await app.schedule.importOverlay(backup);
      const original = [1, 3].map(week => app.schedule.week(week)[0]!.slotId);
      school.responses.cxxszhxqkb = [later, first];
      await app.sync.module('schedule');
      assert.deepEqual([1, 3].map(week => app.schedule.week(week)[0]!.slotId), original);

      const clicked = app.schedule.week(3)[0]!.slotId;
      await app.schedule.overlay(hide ? { op: 'hide', id: clicked } : { op: 'edit', id: clicked, patch: { place: '新' } });
      const view = hide ? '旧12' : '旧12 新34';
      assert.deepEqual(snapshot(app), expected(view));
      assert.equal(new Set(original).size, 2);

      school.responses.cxxszhxqkb = [first, { ...later, JASMC: '三', SKZC: '0010' }, { ...later, SKJS: '李/02' }];
      await app.sync.module('schedule');
      assert.deepEqual(snapshot(app), expected(view + ' 旧3'));
      school.responses.cxxszhxqkb = [first, { ...later, JASMC: '三' }];
      await app.sync.module('schedule');
      assert.deepEqual(snapshot(app), expected(view));
      school.responses.cxxszhxqkb = [first];
      await app.sync.module('schedule');
      const reopened = open();
      await reopened.init();
      assert.deepEqual(snapshot(reopened), expected('旧12*'));
    });
  }
}

test('R11-3：升级后按已保存的周次识别旧 Atlas 对 v1 派生课的编辑', async () => {
  const { app, school } = fixture(later);
  await app.sync.all();
  const saved = JSON.parse(backup);
  saved.ops.push({ id: 'atlas001', op: 'edit', target: '数学|1|1-2', slotId: 'user:legacy01', weeks: null,
    base: { weeks: [1, 2], location: '旧', teacher: '张' }, set: { location: '改' } });
  await app.schedule.importOverlay(JSON.stringify(saved));
  assert.deepEqual(snapshot(app), expected('改12 旧34'));
  school.responses.cxxszhxqkb = [later];
  await app.sync.module('schedule');
  assert.deepEqual(snapshot(app), expected('旧34*'));
});

for (const segment of [later, sameRoom]) test(`C8-5 / R12-1：${segment.JASMC}教室分段课只改一周，其余提醒 ID 和日历 UID 稳定`, async () => {
  const { app, record, school } = fixture(segment);
  await app.sync.all();
  await app.settings.set('classReminderMinutes', 15);
  await app.widgets.publish();
  const uids = () => app.schedule.exportIcs().match(/^UID:.+$/gm);
  const before = uids();
  assert.equal(before?.length, 4);
  assert.equal(new Set(before).size, 4);
  const reminders = record.notifications.at(-1)!;
  assert.equal(reminders.length, 4);
  assert.equal(new Set(reminders.map(item => item.id)).size, 4);
  const slotIds = [1, 3].map(week => app.schedule.week(week)[0]!.slotId);
  assert.equal(new Set(slotIds).size, 2);
  const id = app.schedule.week(1)[0]!.slotId;
  await app.schedule.overlay({ op: 'edit', id, week: 1, patch: { place: '改' } });
  await app.widgets.publish();
  assert.match(app.schedule.exportIcs(), /LOCATION:改/);
  assert.deepEqual(uids(), before);
  assert.deepEqual(record.notifications.at(-1)?.slice(1), reminders.slice(1));
  school.responses.cxxszhxqkb = [segment, first];
  await app.sync.module('schedule');
  assert.equal(app.schedule.week(3)[0]?.slotId, slotIds[1]);
  assert.deepEqual(uids(), before);
  assert.deepEqual(record.notifications.at(-1)?.slice(1), reminders.slice(1));
});

test('R12-1：详情及所有周修改针对第 3 周选中的同教室分段', async () => {
  const { app, school, open, values } = fixture(sameRoom);
  await app.sync.all();
  const visibleIds = () => [1, 3].map(week => app.schedule.week(week)[0]!.slotId);
  const ids = visibleIds();
  assert.equal(new Set(ids).size, 2);
  assert.deepEqual((values.get('core_state') as StateArchive).active.schoolSlots.map(slot => slot.id), ids);
  const clicked = app.state.get().slots.find(slot => slot.id === ids[1]);
  assert.deepEqual(clicked?.weeks, [3, 4]);
  school.responses.cxxszhxqkb = [sameRoom, first];
  await app.sync.module('schedule');
  assert.deepEqual(visibleIds(), ids);
  await app.schedule.overlay({ op: 'edit', id: ids[1]!, patch: { place: '改' } });
  const reopened = open();
  await reopened.init();
  assert.deepEqual(snapshot(reopened), expected('一12 改34'));
});

test('R12-1：升级前的共享 ID 按保存周次归属，另一段沿用旧 ID 时保持暂未生效', async () => {
  const { app, school, open } = fixture(sameRoom);
  await app.sync.all();
  const slotId = JSON.stringify(['A', 1, 1, 2, '一', '张']);
  const edit = { id: 'saved-edit', op: 'edit', target: '数学|1|1-2', slotId, jxbid: 'A', weeks: null,
    base: { weeks: [3, 4], location: '一', teacher: '张' }, set: { location: '改' } };
  const hide = { ...edit, id: 'saved-hide', op: 'hide', base: { ...edit.base, weeks: [1, 2] }, set: undefined };
  await app.schedule.importOverlay(JSON.stringify({ version: 2, terms: { [term]: [hide, edit] } }));
  assert.deepEqual(snapshot(app), expected('改34'));
  const saved = app.schedule.exportOverlay();
  school.responses.cxxszhxqkb = [sameRoom];
  await app.sync.module('schedule');
  assert.equal(app.state.get().slots.length, 1);
  const reopened = open();
  await reopened.init();
  assert.deepEqual(snapshot(reopened), expected('改34*'));
  assert.equal(reopened.schedule.week(3)[0]?.place, '改');
  assert.equal(reopened.schedule.exportOverlay(), saved);
});
