import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';
import * as fc from 'fast-check';
import type { OverlayOp } from '../../src/api.ts';
import { NetworkError, ParseError, SessionExpiredError } from '../../src/internal.ts';
import { staleWrite, StorageConflict } from '../../src/state.ts';
import type { CoreApp } from '../../src/app.ts';
import type { HostEvent } from '../../src/host.ts';
import type { StateArchive } from '../../src/state.ts';
import { createSuperJLU } from '../../src/index.ts';
import { classNotifications } from '../../src/notify/index.ts';
import { termSessions } from '../../src/timetable/index.ts';
import { widgetSnapshot } from '../../src/widget/index.ts';
import { blankSaved } from '../../src/state.ts';
import { createFixtureServer } from '../net/flow-fixtures.ts';
import { makeCasHost, makeHost, makeSchool } from './fake.ts';

const REPORT_SEED = 20261208;
const now = () => new Date('2026-09-06T23:30:00Z');
const credential = { username: 'student', password: 'fixture-password' };
const channels = ['oa:179577', 'oa:179578'] as const;
const resetEvent: HostEvent = { type: 'storageReset', reason: 'corrupt' };
const changedEvent: HostEvent = { type: 'storeChanged', names: ['core_state', 'rooms_meta'] };
const turn = () => new Promise(resolve => setImmediate(resolve));

function gate() {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  return { entered: entered.promise, release: release.resolve, async hold() { entered.resolve(); await release.promise; } };
}

type CommitObserver = (side: number, before: StateArchive | undefined, after: StateArchive) => void;

function runtime(atomic: boolean, migration = false, instant = false, onCommit?: CommitObserver) {
  const disk = makeCasHost();
  const archive = () => disk.values.get('core_state') as StateArchive | undefined;
  let side = 0;
  const initial: StateArchive = { version: 2, active: { ...blankSaved(), account: { username: 'student' },
    termSyncedAt: {}, migration: { complete: !migration, at: now().toISOString(), imported: [], skipped: [], issues: [] } }, inactive: [],
    auth: { session: { version: 3, route: 'direct', owner: 'student',
      direct: { username: 'student', state: 'ok', cookies: [] },
      vpn: { username: 'student', state: 'ok', cookies: [{ name: 'vpn', value: 'old', domain: 'vpn.jlu.edu.cn',
        path: '/', hostOnly: true, secure: true, httpOnly: true, expiresAt: null }] } },
    credentials: { ...credential, accounts: [credential] } } };
  disk.values.set('core_state', initial);
  const remote = createFixtureServer();
  remote.sendResult = 'success';
  let article = '2000';
  const popups: string[] = [];
  function instance() {
    const local = makeHost(), school = makeSchool(), instanceId = side++;
    const { host } = local;
    host.store = { ...disk.host.store };
    if (atomic) {
      host.info = disk.host.info;
      const compare = host.store.compareAndSet!;
      host.store.compareAndSet = async (name, expected, value) => {
        const before = archive(), written = await compare(name, expected, value);
        if (written !== null && name === 'core_state') onCommit?.(instanceId, before, value as StateArchive);
        return written;
      };
    } else {
      const write = host.store.set;
      host.store.set = async (name, value) => {
        const before = archive();
        await write(name, value);
        if (name === 'core_state') onCommit?.(instanceId, before, value as StateArchive);
      };
    }
    host.notify = { ...disk.host.notify, async show(n) { popups.push(n.id); } };
    host.widget = { ...disk.host.widget };
    host.image = remote.host.image;
    host.http.request = async req => {
      if (new URL(req.url).hostname === 'api.github.com') {
        return { status: 200, headers: [], url: req.url, body: Buffer.from('{"tag_name":"v9.0.0"}').toString('base64') };
      }
      if (new URL(req.url).hostname === 'vpn.jlu.edu.cn') {
        return { status: 200, url: req.url, headers: [['set-cookie', 'vpn=refreshed; Path=/; Secure']], body: '' };
      }
      return remote.host.http.request(req);
    };
    let calculation = 0;
    school.client.request = async (method, url) => {
      if (method === 'POST') {
        const path = new URL(url).pathname;
        assert.match(path, /\/bysc(?:jd)?\.do$/);
        const result = path.endsWith('/bysc.do') ? { code: '0' } :
          { datas: { byscjd: { rows: [{ ZS: '1', YWCS: '1' }], totalSize: 1 } } };
        if (path.endsWith('/byscjd.do')) calculation++;
        const text = JSON.stringify(result);
        return { status: 200, url, headers: new Map(), text: () => text, bytes: () => Buffer.from(text),
          json: <T>() => JSON.parse(text) as T, timing: undefined };
      }
      const body = '<tr><td><a class="font14" href="PortalInformation!getInformation.action?id=' + article +
        '&amp;channelId=179577">奖学金</a><span>昨天 08:20</span></td></tr>';
      return { status: 200, url, headers: new Map(), text: () => body, bytes: () => Buffer.from(body),
        json: <T>() => JSON.parse(body) as T, timing: undefined };
    };
    if (instant) school.client.emap = async <T>(_app, path) => {
      const key = path.split('/').pop()!.slice(0, -3);
      if (key === 'kxjscx') return { fields: ['SFKT'] } as T;
      const rows = key === 'cxxsscfa' ? [{ XH: 'student', PYFADM: 'fixture', CZSJ: String(calculation) }] : school.responses[key] ?? [];
      return { code: '0', datas: { [key]: { rows, totalSize: rows.length } } } as T;
    };
    return { ...local, school, app: createSuperJLU(host, { now, client: school.client }) };
  }
  const a = instance(), b = instance();
  return { a, b, disk, remote, popups, nextArticle() { article = '2001'; },
    archive, reset: disk.host.store.clearAll!,
  };
}

function holdSchedule(instance: ReturnType<typeof runtime>['a'], hold = gate()) {
  const emap = instance.school.client.emap;
  instance.school.client.emap = async <T>(...args: Parameters<typeof emap>) => {
    if (args[1].endsWith('/cxxszhxqkb.do')) await hold.hold();
    return emap<T>(...args);
  };
  return hold;
}

function holdWrite(instance: ReturnType<typeof runtime>['a'], atomic: boolean, key: string) {
  const held = gate(), { store } = instance.host;
  let first = true;
  async function pause(name: string, value: unknown) {
    if (!first || name !== key && (name !== 'core_state' || !(value as StateArchive).auxiliary?.[key])) return;
    first = false;
    await held.hold();
  }
  if (atomic) {
    const compare = store.compareAndSet!;
    store.compareAndSet = async (...args) => { await pause(args[0], args[2]); return compare(...args); };
    return { ...held, restore() { store.compareAndSet = compare; } };
  }
  const write = store.set;
  store.set = async (...args) => { await pause(...args); return write(...args); };
  return { ...held, restore() { store.set = write; } };
}

function regression(id: string, sequence: string, run: () => Promise<void>) {
  test('R5 #' + id, async t => {
    t.diagnostic('seed=' + REPORT_SEED + ' · ' + sequence);
    await run();
  });
}

regression('1', 'A init → A sync(schedule) 挂起 → 清盘 → B 收到 reset 并 init → A 放行', async () => {
  const r = runtime(true);
  await Promise.all([r.a.app.init(), r.b.app.init()]);
  const held = holdSchedule(r.a);
  const pending = r.a.app.sync.module('schedule');
  await held.entered;
  await r.reset();
  r.b.emit(resetEvent);
  await r.b.app.init();
  held.release();
  assert.equal((await pending).status, 'stale');
  assert.doesNotMatch(JSON.stringify(r.archive()), /student|数学|fixture-password/);
});

regression('2', 'A init 补迁校历挂起 → B forget(student) → A 放行', async () => {
  const r = runtime(true, true);
  const held = gate();
  r.a.host.legacy = {
    async list() { return ['data/calendar.json']; },
    async read() { await held.hold(); return Buffer.from('{"term":"2026-2027-1","first_monday":"2026-09-07"}').toString('base64'); },
  };
  const pending = r.a.app.init();
  await held.entered;
  await r.b.app.auth.forgetAccount('student');
  held.release();
  await pending;
  assert.equal(r.archive()?.auth?.credentials, null);
});

test('R5L-3：两个实例并发忘记账号后，重置丢失修订也不会补迁这两个账号', async () => {
  const prefs = new Map<string, unknown>();
  const disk = makeCasHost();
  const accounts = ['first', 'second', 'keep'].map(username => ({ username, password: 'fixture-' + username }));
  const legacy = {
    async list() { return ['credentials.json', 'data/calendar.json']; },
    async read(path: string) {
      return path === 'credentials.json' ? Buffer.from(JSON.stringify({ accounts })).toString('base64') : null;
    },
  };
  function instance(storage = disk.host.store) {
    const shell = makeCasHost();
    shell.host.store = storage;
    shell.host.legacy = legacy;
    shell.host.prefs = { async get(name) { return prefs.get(name) ?? null; }, async set(name, value) { prefs.set(name, value); } };
    return createSuperJLU(shell.host, { now });
  }
  const a = instance(), b = instance();
  await a.init();
  await b.init();
  assert.deepEqual(a.state.get().savedAccounts, ['first', 'second', 'keep']);
  await Promise.all([a.auth.forgetAccount('first'), b.auth.forgetAccount('second')]);

  const clearedDisk = makeCasHost(); // 整库隔离后，新进程只继承原宿主偏好
  const reopened = instance(clearedDisk.host.store);
  await reopened.init();
  assert.deepEqual(reopened.state.get().savedAccounts, ['keep']);
  assert.doesNotMatch(JSON.stringify(clearedDisk.values.get('core_state')), /fixture-(first|second)/);
  assert.doesNotMatch(JSON.stringify([...prefs]), /fixture-/);
});

test('R5L-3：已完成迁移与首次读档排队的重置都能阻止再次读取旧凭据', async () => {
  for (const completed of [false, true]) {
    const prefs = new Map<string, unknown>();
    let legacyReads = 0;
    function instance() {
      const shell = makeCasHost();
      shell.host.prefs = { async get(name) { return prefs.get(name) ?? null; }, async set(name, value) { prefs.set(name, value); } };
      shell.host.legacy = {
        async list() { legacyReads++; return ['credentials.json']; },
        async read() { return Buffer.from(JSON.stringify(credential)).toString('base64'); },
      };
      return { ...shell, app: createSuperJLU(shell.host, { now }) };
    }
    const first = instance();
    if (!completed) {
      const read = first.host.store.getVersioned!;
      first.host.store.getVersioned = async name => {
        first.host.store.getVersioned = read;
        first.emit(resetEvent);
        return read(name);
      };
    }
    await first.app.init();
    assert.deepEqual(first.app.state.get().savedAccounts, completed ? ['student'] : []);
    if (!completed) assert.equal(first.app.state.get().storageReset?.reason, 'corrupt');

    const startReads = legacyReads;
    const reopened = instance();
    await reopened.app.init();
    assert.deepEqual(reopened.app.state.get().savedAccounts, []);
    assert.equal(legacyReads, startReads);
  }
});

regression('3', 'B check(vpn) 响应挂起 → A clear(vpn) → B 放行', async () => {
  const r = runtime(true);
  await Promise.all([r.a.app.init(), r.b.app.init()]);
  const held = gate(), request = r.b.host.http.request;
  r.b.host.http.request = async req => { await held.hold(); return request(req); };
  const pending = r.b.app.sessions!.check('vpn').catch(error => error);
  await held.entered;
  await r.a.app.sessions!.clear('vpn');
  held.release();
  const result = await pending;
  assert.equal(r.archive()?.auth?.session.vpn, undefined);
  assert.ok(result instanceof Error);
});

regression('5a', 'A sync(schedule) → A 提醒保存失败 → 观察提醒计划', async () => {
  const r = runtime(true);
  await r.a.app.sync.module('schedule');
  await r.a.app.schedule.setTermStart('2026-09-07');
  await r.a.app.widgets.publish();
  const compare = r.a.host.store.compareAndSet!;
  r.a.host.store.compareAndSet = async (key, rev, value) => {
    if (key === 'core_state') throw new Error('模拟保存失败');
    return compare(key, rev, value);
  };
  await assert.rejects(r.a.app.settings.set('classReminderMinutes', 10), /模拟保存失败/);
  await r.a.app.widgets.publish();
  assert.equal(r.archive()?.active.prefs.classReminderMinutes, null);
  assert.deepEqual(r.disk.record.notifications.at(-1), []);
});

regression('5b', 'A 发布 09-14 挂起 → B 保存并请求发布 09-21 → A 放行', async () => {
  const r = runtime(true);
  await r.a.app.sync.module('schedule');
  await r.a.app.widgets.publish();
  const held = gate(), publish = r.a.host.widget.publish;
  r.a.host.widget.publish = async snapshot => {
    if (snapshot.termStart === '2026-09-14') await held.hold();
    await publish(snapshot);
  };
  await r.a.app.schedule.setTermStart('2026-09-14');
  await held.entered;
  await r.b.app.schedule.setTermStart('2026-09-21');
  await r.b.app.widgets.publish();
  assert.equal(r.disk.record.widgets.at(-1)?.termStart, '2026-09-21');
  held.release();
  await turn();
  assert.equal(r.disk.record.widgets.at(-1)?.termStart, '2026-09-21');
});

for (const atomic of [false, true]) {
  const key = atomic ? 'gpa_endpoint' : 'rooms_meta';
  regression('8 ' + key, 'A ' + key + ' 写入挂起 → 清盘 → B 收到 reset 并 init → A 放行', async () => {
    const r = runtime(atomic, false, true);
    if (!atomic) {
      r.a.school.client.emap = async <T>(_app, path) => (path.endsWith('cxkxjs.do') ? { datas: {} } : { fields: ['SFKT'] }) as T;
    }
    await Promise.all([r.a.app.init(), r.b.app.init()]);
    const held = holdWrite(r.a, atomic, key);
    const pending = (atomic ? r.a.app.sync.module('officialGpa') :
      r.a.app.rooms.query({ campusId: '01', date: '2026-09-07', periods: [1, 2] })).catch(error => error);
    await held.entered;
    await r.reset();
    r.b.emit(resetEvent);
    await r.b.app.init();
    held.release();
    await pending;
    assert.equal(await r.disk.host.store.get(key), null);
    assert.equal(r.archive()?.auxiliary?.[key], undefined);
  });
}

regression('9', 'A subscribe 挂起 → B 等价 subscribe → A 放行 → watch 基线 → watch 新文', async () => {
  const r = runtime(true);
  await Promise.all([r.a.app.init(), r.b.app.init()]);
  const held = holdWrite(r.a, true, 'core_state');
  const first = r.a.app.notices.subscribe('奖学金');
  await held.entered;
  const second = await r.b.app.notices.subscribe('奖学金');
  held.release();
  const added = await first;
  await r.b.app.notices.watch!(channels[0]);
  r.nextArticle();
  const hits = await r.b.app.notices.watch!(channels[0]);
  assert.deepEqual([r.archive()?.active.subscriptions.length, hits.length, r.popups.length, added.id], [1, 1, 1, second.id]);
});

regression('10', 'A 刷栏目 179577 落盘挂起 → B 刷栏目 179578 → A 放行', async () => {
  const r = runtime(true);
  await Promise.all([r.a.app.init(), r.b.app.init()]);
  const held = holdWrite(r.a, true, 'core_state');
  const first = r.a.app.notices.list({ channel: channels[0], refresh: true });
  await held.entered;
  await r.b.app.notices.list({ channel: channels[1], refresh: true });
  held.release();
  await first;
  assert.deepEqual(r.archive()?.active.noticeMeta?.oaMembership?.['2000']?.sort(), ['179577', '179578']);
});

const csv = (score: number) => Buffer.from(`课程,成绩,学分\n数学,${score},2`).toString('base64');
function audit(id: string, sequence: string, run: () => Promise<void>) {
  test('R6 ' + id, async t => {
    t.diagnostic('seed=' + REPORT_SEED + ' · ' + sequence);
    await run();
  });
}

audit('Codex #2 / Claude #1', 'A route(webvpn) 挂写 → B clear(vpn) → A 放行', async () => {
  const r = runtime(true);
  await r.a.app.init();
  await r.b.app.init();
  const held = holdWrite(r.a, true, 'core_state');
  const route = r.a.app.network.setRoute('webvpn');
  await held.entered;
  await r.b.app.sessions!.clear('vpn');
  held.release();
  await route;
  assert.equal(r.archive()?.active.prefs.route, 'webvpn');
  assert.equal(r.archive()?.auth?.session.vpn, undefined);
  assert.equal(r.a.app.state.get().session.vpn, 'none');
});

audit('Codex #3', '导入 old(94) → A 导入 renamed(94) 挂写 → B 导入 old(60) → A 放行', async () => {
  const r = runtime(true);
  await r.a.app.grades.importFile('old.csv', csv(94));
  const held = holdWrite(r.a, true, 'core_state');
  const pending = r.a.app.grades.importFile('renamed.csv', csv(94));
  await held.entered;
  await r.b.app.grades.importFile('old.csv', csv(60));
  held.release();
  await pending;
  assert.equal(r.archive()?.active.imported?.name, 'renamed.csv');
  assert.equal(r.archive()?.active.imported?.grades[0]?.score, 94);
});

audit('Codex #4', '同步旧校历 → A 指定新学期课表挂写 → B 同步新校历 → A 放行', async () => {
  const r = runtime(true, false, true);
  const term = '2026-2027-1';
  r.a.school.responses.dqxnxq = [{ DM: '2025-2026-2' }];
  await r.a.app.sync.module('calendar');
  const held = holdWrite(r.a, true, 'core_state');
  const pending = r.a.app.sync.module('schedule', { term });
  await held.entered;
  assert.equal((await r.b.app.sync.module('calendar')).status, 'ok');
  held.release();
  assert.equal((await pending).status, 'ok');
  assert.match(await r.a.app.data!.exportCsv('schedule', term), /数学/);
});

for (const failed of ['widget', 'reminders'] as const) {
  audit('Codex #5 ' + failed, '同步课表 → A 发布挂起且另一宿主调用失败 → B 发布新档案 → A 放行', async () => {
    const r = runtime(true, false, true);
    await r.a.app.sync.all();
    await r.a.app.widgets.publish();
    const held = gate();
    const { publish } = r.a.host.widget, { schedule } = r.a.host.notify;
    let widgetCalls = 0, reminderCalls = 0;
    r.a.host.widget.publish = async snapshot => {
      if (++widgetCalls === 1) {
        if (failed === 'widget') throw Error('模拟小组件失败');
        await held.hold();
      }
      await publish(snapshot);
    };
    r.a.host.notify.schedule = async notifications => {
      if (++reminderCalls === 1) {
        if (failed === 'reminders') throw Error('模拟提醒失败');
        await held.hold();
      }
      return schedule(notifications);
    };
    await r.a.app.settings.set('classReminderMinutes', 15);
    await held.entered;
    await r.b.app.settings.set('classReminderMinutes', 25);
    await r.b.app.schedule.setTermStart('2026-09-14');
    await r.b.app.widgets.publish();
    const [widget, reminders] = [r.disk.record.widgets.at(-1), r.disk.record.notifications.at(-1)];
    assert.ok(widget?.sessions.length && reminders?.length);
    held.release();
    for (let i = 0; i < 4; i++) await turn();
    assert.deepEqual(r.disk.record.widgets.at(-1), widget);
    assert.deepEqual(r.disk.record.notifications.at(-1), reminders);
  });
}

audit('Codex #9', 'A 保存 auto 挂写 → B 保存 reported → A 放行', async () => {
  const r = runtime(true);
  await r.a.app.init();
  const held = holdWrite(r.a, true, 'core_state');
  const pending = r.a.app.settings.set('gpaRule', 'auto');
  await held.entered;
  await r.b.app.settings.set('gpaRule', 'reported');
  held.release();
  await pending;
  assert.equal(r.archive()?.active.prefs.gpaRule, 'auto');
});

audit('Codex #10', 'A 收藏楼宇 A 挂写 → B 收藏楼宇 B → A 放行', async () => {
  const r = runtime(true);
  await r.a.app.init();
  const add = (app: CoreApp, id: string) => app.rooms.setFavorite!(id, true);
  const held = holdWrite(r.a, true, 'core_state');
  const pending = add(r.a.app, 'A');
  await held.entered;
  await add(r.b.app, 'B');
  held.release();
  await pending;
  assert.deepEqual(r.archive()?.active.prefs.roomFavorites.slice().sort(), ['A', 'B']);
});

audit('Codex #11', 'A 刷 OA → B 改主题 → A 加载更多', async () => {
  const r = runtime(true);
  const pages: string[] = [];
  const fetch = r.a.school.client.request;
  r.a.school.client.request = async (...args) => { pages.push(new URL(args[1]).searchParams.get('startPage')!); return fetch(...args); };
  await r.a.app.notices.list!({ channel: 'oa', refresh: true, pages: 1 });
  await r.b.app.settings.set('theme', 'dark');
  await r.a.app.notices.list!({ channel: channels[0], more: true, pages: 1 });
  assert.deepEqual(pages, ['1', '2']);
});

audit('Codex #12', '订阅 oa 与 oa:179577 → 建立基线 → 发现新通知', async () => {
  const r = runtime(true);
  const first = await r.a.app.notices.subscribe('奖学金', 'all', { channel: 'oa' });
  const second = await r.a.app.notices.subscribe('奖学金', 'all', { channel: channels[0] });
  await r.a.app.notices.watch!();
  r.nextArticle();
  const hits = await r.a.app.notices.watch!();
  assert.deepEqual([r.archive()?.active.subscriptions.length, hits.length, r.popups.length, second.id], [1, 1, 1, first.id]);
});

audit('Codex #12 旧档案', '读入 OA 别名规则、命中、认领和基线 → 保存主题 → 刷新同一篇文章', async () => {
  const r = runtime(true);
  const original = r.archive()!;
  const first = { id: 'old', keyword: '奖学金', sources: 'all' as const, createdAt: '2026-09-01', channel: 'oa' as const };
  const alias = { ...first, id: 'alias', channel: channels[0] };
  const article = { id: '2000', source: 'oa' as const, title: '奖学金', dept: '', publishedAt: null,
    pinned: false, url: '', read: true, matched: [first.id, alias.id] };
  const match = { ...article, matchedAt: '2026-09-02', keywordsHit: ['奖学金'], ruleId: first.id };
  await r.disk.host.store.set('core_state', { ...original, active: { ...original.active, subscriptions: [first, alias], notices: [article],
    noticeMeta: { details: {}, pins_verified: {}, oaChannelById: {}, nextSubscription: 1,
      matches: [match, { ...match, ruleId: alias.id }],
      claimed: { [first.id]: ['2000'], [alias.id]: ['2001'], '[["奖学金"],[],"all","oa:179577"]': ['2002'] },
      seen: { oa: ['2000'], [channels[0]]: ['2001'] } },
  } });
  await r.a.app.init();
  assert.deepEqual(r.a.app.state.get().subscriptions, [first]);
  assert.deepEqual(r.a.app.state.get().notices[0]?.matched, [first.id]);
  await r.a.app.settings.set('theme', 'dark');
  assert.equal(r.archive()?.active.noticeMeta?.matches?.length, 1);
  assert.deepEqual(r.archive()?.active.noticeMeta?.claimed, { old: ['2000', '2001'], '[["奖学金"],[],"all","oa"]': ['2002'] });
  assert.deepEqual(r.archive()?.active.noticeMeta?.seen, { oa: ['2000', '2001'] });
  assert.deepEqual(await r.a.app.notices.watch!(channels[0]), []);
});

audit('Codex #13', 'A 刷 OA → A 标为已读 → 磁盘确认 → A 读取列表', async () => {
  const r = runtime(true);
  await r.a.app.notices.list!({ channel: 'oa', refresh: true });
  r.a.app.notices.markRead('2000');
  while (!r.archive()?.active.notices[0]?.read) await turn();
  assert.equal((await r.a.app.notices.list!({ channel: 'oa' }))[0]?.read, true);
});

audit('Codex #15', 'A 查更新挂起 → B 关闭更新检查 → A 读盘 → A 收到响应', async () => {
  const r = runtime(true);
  const held = gate();
  r.a.host.http.request = async req => {
    await held.hold();
    return { status: 200, headers: [], url: req.url, body: Buffer.from('{"tag_name":"v9.0.0"}').toString('base64') };
  };
  const pending = r.a.app.update.check();
  await held.entered;
  await r.b.app.settings.set('updateChannel', 'off');
  await r.a.app.init();
  held.release();
  assert.equal(await pending, null);
  assert.equal(r.a.app.state.get().update, null);
});

audit('Codex #15 已有结果', 'A 保存更新结果 → B 关闭并重新开启 → A 刷新档案', async () => {
  const r = runtime(true);
  assert.equal((await r.a.app.update.check())?.latest, '9.0.0');
  await r.b.app.settings.set('updateChannel', 'off');
  await r.b.app.settings.set('updateChannel', 'stable');
  await r.a.app.init();
  assert.equal(r.a.app.state.get().update, null);
});

audit('Claude #2', 'A 全同步挂起首个 OA 请求 → A 刷另一栏目并已读 → B clear(jwxt) → A 放行', async () => {
  const r = runtime(true, false, true);
  await r.a.app.init();
  const held = gate(), fetch = r.a.school.client.request;
  let first = true;
  r.a.school.client.request = async (...args) => {
    if (first) { first = false; await held.hold(); }
    return fetch(...args);
  };
  const syncing = r.a.app.sync.all();
  await held.entered;
  let membership: string[] | undefined;
  try {
    assert.equal((await r.a.app.notices.list!({ channel: channels[1], refresh: true }))[0]?.id, '2000');
    membership = r.archive()?.active.noticeMeta?.oaMembership?.['2000'];
    await r.b.app.sessions!.clear('jwxt');
    r.a.app.notices.markRead('2000');
  } finally {
    held.release();
    await syncing;
  }
  assert.ok(membership?.includes('179578'), 'I4 刷新返回成功时栏目已落盘');
  await r.a.app.notices.list!({ channel: channels[1] });
  assert.equal(r.archive()?.active.notices[0]?.read, true);
});

const termKeys = ['term', 'termStarts', 'termSyncedAt', 'schoolCalendar', 'schoolSlots', 'adjustments', 'exams', 'history', 'overlay', 'edited'];
const noticeKeys = ['active.notices', 'active.noticeMeta'];
const loginKeys = ['active', 'inactive', 'auth', 'legacySessionHandled'];
const active = (keys: string[]) => keys.map(key => 'active.' + key);
const setters = (key: string) => ['active.prefs.' + key, 'active.edited'];
type Effect = { paths: string[]; check?(before: StateArchive | undefined, after: StateArchive, action: Action): void };
const only = (...paths: string[]): Effect => ({ paths });
const effects = {
  init: only('active', 'auth', 'migrationOwner', 'auxiliary.gpa_endpoint', 'legacySessionHandled'),
  'sync.all': only(...active([...termKeys, 'sync', 'schoolGrades', 'periods', 'officialGpa', 'plan', 'completion',
    'account', 'prefs.cohort']), ...noticeKeys, 'auxiliary.gpa_endpoint'),
  'sync.schedule': only(...active([...termKeys, 'sync'])),
  'sync.officialGpa': only('active.sync.officialGpa', 'active.officialGpa', 'active.account', 'active.prefs.cohort', 'auxiliary.gpa_endpoint'),
  'check.vpn': only('auth.session.vpn', 'auth.session.siteChecks.vpn'),
  'check.jwxt': only('auth.session.direct', 'auth.session.webvpn', 'auth.session.cas', 'auth.session.vpn'),
  'clear.vpn': only('auth.session.vpn', 'auth.session.webvpn', 'auth.session.direct', 'auth.session.siteChecks.vpn', 'sessionClearRevisions.vpn'),
  'clear.jwxt': only('auth.session.direct', 'auth.session.webvpn', 'auth.session.siteChecks.jwxt', 'sessionClearRevisions.jwxt'),
  'check.auth': only('auth.session.direct', 'auth.session.webvpn', 'auth.session.cas', 'auth.session.vpn'),
  forget: only('auth.credentials', 'credentialRevisions.student', 'forgotten'),
  login: only(...loginKeys),
  verify: only(...loginKeys),
  vpn: only(...loginKeys),
  logout: only(...loginKeys, 'credentialRevisions.student', 'forgotten', 'sessionClearRevisions'),
  theme: { paths: setters('theme'), check(_before, after, action) {
    assert.equal(after.active.prefs.theme, action.arg % 2 ? 'dark' : 'light', 'I2 主题意图');
  } },
  gpa: { paths: setters('gpaRule'), check(_before, after, action) {
    assert.equal(after.active.prefs.gpaRule, action.arg % 2 ? 'reported' : 'auto', 'I2 绩点规则意图');
  } },
  route: only(...setters('route'), 'auth.session.route'),
  favorite: { paths: setters('roomFavorites'), check(before, after, action) {
    const id = String(action.arg >> 1), wanted = new Set(before?.active.prefs.roomFavorites ?? []);
    if (action.arg % 2) wanted.add(id); else wanted.delete(id);
    assert.deepEqual(after.active.prefs.roomFavorites, [...wanted], 'I2 楼宇收藏意图');
  } },
  'term-start': only('active.termStarts'),
  overlay: only('active.overlay', 'active.overlayUndo', 'active.edited'),
  'overlay-import': only('active.overlay', 'active.overlayUndo', 'active.edited'),
  'grades-import': { paths: ['active.imported', 'active.gradeSource'], check(_before, after, action) {
    assert.equal(after.active.imported?.grades[0]?.score, 90 + action.arg);
    assert.equal(after.active.imported?.name, 'model-' + action.arg + '.csv');
    assert.equal(after.active.gradeSource, 'import');
  } },
  'grades-source': only('active.gradeSource'),
  'scheme-save': only('active.schemes'),
  'scheme-delete': only('active.schemes', 'active.edited', 'active.prefs.defaultScheme'),
  subscribe: only('active.subscriptions', 'active.noticeMeta.nextSubscription'),
  unsubscribe: only(...noticeKeys, 'active.subscriptions', 'active.edited'),
  read: { paths: ['active.notices'], check(before, after) {
    assert.deepEqual(after.active.notices, before?.active.notices.map(item => item.id === '2000' ? { ...item, read: true } : item));
  } },
  oa: only(...noticeKeys),
  refresh: only(...noticeKeys),
  detail: only(...noticeKeys),
  watch: only(...noticeKeys),
  rooms: only('auxiliary.rooms_meta'),
  'rooms-meta': only('auxiliary.rooms_meta'),
  'rooms-search': only('auxiliary.rooms_meta'),
  'rooms-day': only('auxiliary.rooms_meta'),
  dismiss: only('storageReset', 'storageResetAcknowledged'),
  'update-off': only(...setters('updateChannel'), 'active.updateCheckRevision'),
  'update-check': only(),
  enter: only(),
  exit: only(),
  'academic-start': only(...active(['completion', 'plan', 'sync', 'account', 'prefs.cohort'])),
  'academic-job': only(...active(['completion', 'plan', 'sync', 'account', 'prefs.cohort'])),
  'diagnostics': only(...noticeKeys, 'auxiliary.rooms_meta'),
  cli: only(...noticeKeys),
  mcp: only(),
  publish: only(),
  reset: only(),
  deliver: only(),
  drop: only(),
  release: only(),
} satisfies Record<string, Effect>;
const actions = Object.keys(effects) as (keyof typeof effects)[];
type Action = { op: keyof typeof effects; side: 0 | 1; arg: number };

type ApiActions = keyof typeof effects | 'read-only';
const apiActions: Record<string, ApiActions> = {
  init: 'init',
  'auth.start': 'login', 'auth.captcha': 'read-only', 'auth.sendCode': 'login', 'auth.verify': 'verify',
  'auth.cancel': 'read-only', 'auth.logout': 'logout', 'auth.forgetAccount': 'forget', 'auth.check': 'check.auth',
  'vpn.start': 'vpn', 'vpn.captcha': 'read-only', 'vpn.sendCode': 'vpn', 'vpn.verify': 'vpn', 'vpn.cancel': 'read-only',
  'sessions.list': 'read-only', 'sessions.check': 'check.vpn', 'sessions.clear': 'clear.vpn',
  'sync.all': 'sync.all', 'sync.module': 'sync.schedule', 'diagnostics.probe': 'diagnostics',
  'data.csvView': 'read-only', 'data.exportCsv': 'read-only',
  'schedule.weekOf': 'read-only', 'schedule.currentWeek': 'read-only', 'schedule.week': 'read-only',
  'schedule.day': 'read-only', 'schedule.next': 'read-only', 'schedule.attendance': 'read-only',
  'schedule.overlayEdits': 'read-only', 'schedule.overlay': 'overlay', 'schedule.exportOverlay': 'read-only',
  'schedule.importOverlay': 'overlay-import', 'schedule.setTermStart': 'term-start', 'schedule.exportIcs': 'read-only',
  'grades.rules': 'read-only', 'grades.effectiveRule': 'read-only', 'grades.compute': 'read-only', 'grades.pointOf': 'read-only',
  'grades.saveScheme': 'scheme-save', 'grades.deleteScheme': 'scheme-delete', 'grades.importFile': 'grades-import', 'grades.useSource': 'grades-source',
  'rooms.setFavorite': 'favorite', 'rooms.meta': 'rooms-meta', 'rooms.query': 'rooms', 'rooms.search': 'rooms-search', 'rooms.day': 'rooms-day',
  'notices.refresh': 'refresh', 'notices.search': 'read-only', 'notices.detail': 'detail', 'notices.image': 'read-only',
  'notices.markRead': 'read', 'notices.subscribe': 'subscribe', 'notices.unsubscribe': 'unsubscribe', 'notices.list': 'oa',
  'notices.catalog': 'read-only', 'notices.watch': 'watch', 'notices.matches': 'read-only',
  'notices.dismissStorageReset': 'dismiss', 'notices.channels': 'read-only', 'plan.courses': 'read-only',
  'academic.recalculate': 'academic-start', 'academic.job': 'academic-job', 'campus.links': 'read-only', 'campus.jump': 'read-only',
  'network.check': 'read-only', 'network.setRoute': 'route', 'settings.set': 'theme',
  'demo.enter': 'enter', 'demo.exit': 'exit', 'update.check': 'update-check', 'widgets.publish': 'publish',
  'mcp.handle': 'mcp', 'cli.run': 'cli',
};

test('模型操作清单覆盖 SuperJLU 接口', () => {
  const file = ts.createSourceFile('api.ts', readFileSync(new URL('../../src/api.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest);
  const declaration = file.statements.find(node => ts.isInterfaceDeclaration(node) && node.name.text === 'SuperJLU') as ts.InterfaceDeclaration;
  function methods(members: ts.NodeArray<ts.TypeElement>, prefix = ''): string[] {
    return members.flatMap(member => {
      if (!member.name || !ts.isIdentifier(member.name)) return [];
      const name = prefix + member.name.text;
      if (ts.isMethodSignature(member)) return [name];
      if (ts.isPropertySignature(member) && member.type) {
        if (ts.isFunctionTypeNode(member.type)) return [name];
        if (ts.isTypeLiteralNode(member.type)) return methods(member.type.members, name + '.');
      }
      return [];
    });
  }
  assert.deepEqual(methods(declaration.members).sort(), Object.keys(apiActions).sort());
  for (const action of Object.values(apiActions)) if (action !== 'read-only') assert.ok(action in effects, action);
});

function delta(before: unknown, after: unknown, path = ''): string[] {
  if (JSON.stringify(before) === JSON.stringify(after)) return [];
  const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
  if (record(before) && (record(after) || after === undefined) || record(after) && before === undefined) {
    const left = record(before) ? before : {}, right = record(after) ? after : {};
    return [...new Set([...Object.keys(left), ...Object.keys(right)])]
      .flatMap(key => delta(left[key], right[key], path ? path + '.' + key : key));
  }
  return [path];
}

function checkCommit(before: StateArchive | undefined, after: StateArchive, action: Action | undefined) {
  const { rev, writeId, parentWriteId, ...actual } = after;
  assert.equal(rev, (before?.rev ?? 0) + 1, 'I2 每次提交递增修订');
  assert.ok(writeId);
  assert.equal(parentWriteId, before?.writeId);
  const baseline = before ?? { version: 2, active: blankSaved(), inactive: [] };
  const { rev: _, writeId: __, parentWriteId: ___, ...previous } = baseline as StateArchive;
  const normalized = (snapshot: Omit<StateArchive, 'rev' | 'writeId' | 'parentWriteId'>) => ({
    ...snapshot, storageGeneration: snapshot.storageGeneration ?? 0, legacyMigrationBlocked: !!snapshot.legacyMigrationBlocked,
    legacySessionHandled: !!snapshot.legacySessionHandled, storageResetAcknowledged: !!snapshot.storageResetAcknowledged,
    forgotten: snapshot.forgotten ?? [],
  });
  const changes = delta(normalized(previous), normalized(actual));
  const maintenance = ['active.termSyncedAt', 'storageGeneration'];
  if (!before && after.legacyMigrationBlocked) {
    maintenance.push('legacyMigrationBlocked', 'legacySessionHandled', 'storageReset');
  }
  if (!previous.storageReset && actual.storageReset) maintenance.push('storageReset');
  const startup = !previous.active.migration?.complete && actual.active.migration?.complete ||
    actual.inactive.some(([id, profile]) => profile.migration?.complete &&
      !previous.inactive.find(([owner]) => owner === id)?.[1].migration?.complete);
  if (startup) maintenance.push(...effects.init.paths, 'inactive');
  // The first durable record also imports the legacy in-memory auth container.
  if (!before?.auth) maintenance.push('auth');
  const effect: Effect = action ? effects[action.op] : only();
  const permitted = [...maintenance, ...effect.paths];
  for (const key of changes) assert.ok(permitted.some(path => key === path || key.startsWith(path + '.')),
    'I2 ' + (action?.op ?? 'event') + ' 修改了未声明字段 ' + key);
  const reset = !before && after.legacyMigrationBlocked &&
    changes.every(key => maintenance.some(path => key === path || key.startsWith(path + '.')));
  if (action && !startup && !reset) effect.check?.(before, after, action);
}
type Coverage = { conflicts: number; delivered: number; dropped: number; loggedIn: number; commits: number };
const coverage = (): Coverage => ({ conflicts: 0, delivered: 0, dropped: 0, loggedIn: 0, commits: 0 });
const sampleSlot = { name: '个人课程', teacher: '', place: '', weeks: [1], weekday: 1, periods: [1, 2] } as const;
const overlay: OverlayOp = { op: 'add', slot: { ...sampleSlot, weeks: [1], periods: [1, 2] } };

async function model(atomic: boolean, sequence: Action[], counts: Coverage) {
  const inFlight: (Action | undefined)[] = [];
  let commitFailure: unknown;
  const r = runtime(atomic, true, true, (side, before, after) => {
    counts.commits++;
    try { checkCommit(before, after, inFlight[side]); }
    catch (error) { commitFailure ??= error; throw error; }
  });
  const instances = [r.a, r.b] as const;
  const events: { side: 0 | 1; event: HostEvent }[] = [];
  let generation = 0, forget = 0, credentialsAllowed = true, vpnAllowed = true, accountAllowed = true;
  let popupStart = 0;
  let expectedTheme: 'light' | 'dark' | undefined;
  const memberships = new Map<string | null, Set<string>>();
  const pending = new Map<number, { finish: () => void; done: Promise<void> }>();
  const legacy = { async list() { return ['data/calendar.json']; },
    async read() { return Buffer.from('{"term":"2026-2027-1","first_monday":"2026-09-07"}').toString('base64'); } };
  r.a.host.legacy = legacy;
  function check() {
    if (commitFailure) throw commitFailure;
    const archive = r.archive();
    assert.ok(credentialsAllowed || !archive?.auth?.credentials?.accounts.some(c => c.username === 'student'), 'I1 凭据回写');
    assert.ok(vpnAllowed || !archive?.auth?.session.vpn?.cookies.length, 'I1 WebVPN 会话回写');
    if (!accountAllowed) assert.ok(![archive?.active, ...archive?.inactive.map(([, value]) => value) ?? []]
      .some(profile => profile?.account?.username === 'student'), 'I1 重置档案回写');
    if (atomic && expectedTheme) assert.equal(archive?.active.prefs.theme, expectedTheme, 'I2 已保存偏好丢失');
    const rules = archive?.active.subscriptions ?? [], history = archive?.active.noticeMeta?.matches ?? [];
    const articlesShown = r.popups.slice(popupStart).map(id => id.split(':').at(-1));
    assert.equal(articlesShown.length, new Set(articlesShown).size, 'I3 等价规则重复弹出同一文章');
    assert.equal(rules.length, new Set(rules.map(s => JSON.stringify([s.keywords ?? [s.keyword], s.depts ?? [], s.sources, s.channel]))).size, 'I3 等价规则重复');
    assert.equal(history.length, new Set(history.map(hit => JSON.stringify([hit.ruleId, hit.id]))).size, 'I3 命中重复');
    for (const [owner, expected] of memberships) {
      const profile = (archive?.active.account?.username ?? null) === owner ? archive?.active :
        archive?.inactive.find(([username]) => username === owner)?.[1];
      const actual = profile?.noticeMeta?.oaMembership?.['2000'] ?? [];
      for (const channel of expected) {
        assert.ok(actual.includes(channel), 'I4 档案 ' + String(owner) + ' 缺少栏目 ' + channel);
      }
    }
  }
  function signal(side: 0 | 1, event: HostEvent) { events.push({ side, event }); }
  async function begin(action: Action, operation: () => Promise<unknown>, delay: 'network' | 'write' | false, complete?: (result: unknown) => void) {
    const { side } = action;
    inFlight[side] = { ...action, op: 'init' };
    await instances[side].app.init();
    inFlight[side] = action;
    const { host, school } = instances[side];
    const { request } = host.http, emap = school.client.emap, notice = school.client.request;
    const held = Promise.withResolvers<void>();
    const write = delay === 'write' ? holdWrite(instances[side], true, 'core_state') : undefined;
    if (delay === 'network') {
      host.http.request = async (...args) => { await held.promise; return request(...args); };
      school.client.emap = async <T>(...args: Parameters<typeof emap>) => { await held.promise; return emap<T>(...args); };
      school.client.request = async (...args) => { await held.promise; return notice(...args); };
    }
    const start = generation;
    const done = operation().then(result => {
      complete?.(result);
      if (start === generation) signal(side === 0 ? 1 : 0, changedEvent);
    }, error => {
      if (!atomic && error instanceof StorageConflict) { counts.conflicts++; return; }
      const expected = error === staleWrite || error instanceof SessionExpiredError || error instanceof NetworkError ||
        error instanceof ParseError && ['detail', 'rooms', 'rooms-day', 'rooms-search', 'rooms-meta', 'diagnostics'].includes(action.op) ||
        error instanceof Error && /^(请退出演示模式后|档案已重置，请重新)/.test(error.message);
      if (!expected) throw error;
    }).finally(() => {
      write?.restore();
      host.http.request = request;
      school.client.emap = emap;
      school.client.request = notice;
      inFlight[side] = undefined;
      if (delay) pending.delete(side);
    });
    if (delay) {
      pending.set(side, { finish: write?.release ?? held.resolve, done });
      void done.catch(() => {});
    }
    return write ? Promise.race([write.entered, done]) : delay ? turn() : done;
  }
  async function release(side: number) {
    const work = pending.get(side);
    work?.finish();
    await work?.done;
  }
  try {
    for (const action of sequence) {
      const { op, side, arg } = action;
      const { app } = instances[side];
      if (op === 'release') await release(side);
      else if (op === 'reset') {
        await r.reset();
        popupStart = r.popups.length;
        generation++;
        accountAllowed = credentialsAllowed = vpnAllowed = false;
        memberships.clear();
        expectedTheme = undefined;
        signal(0, resetEvent);
        signal(1, resetEvent);
      } else if (op === 'drop' || op === 'deliver') {
        if (events.length) {
          const [entry] = events.splice(arg % events.length, 1);
          if (op === 'deliver') instances[entry!.side].emit(entry!.event);
          if (entry!.event.type === 'storageReset') counts[op === 'deliver' ? 'delivered' : 'dropped']++;
        }
      } else if (!pending.has(side)) {
        const run = (fn: () => Promise<unknown>, delayed: boolean | 'write' = false, complete?: (result: unknown) => void) =>
          begin(action, fn, delayed && arg % 2 === 1 ? delayed === 'write' ? 'write' : 'network' : false, complete);
        const query = { date: '2026-09-07', campusId: '01', periods: [1, 2] as [number, number] };
        const hadArchive = !!r.archive();
        const loginComplete = (start: number, revision: number, viaVpn = false) => (result: unknown) => {
          if ((result as { step: string }).step !== 'success' || app.state.get().demo) return;
          // The plain host cannot distinguish two empty reads if it drops both reset events.
          if (atomic || hadArchive) assert.equal(start, generation, 'I1 reset 之后完成旧登录');
          assert.equal(revision, forget, 'I1 forget 之后完成旧登录');
          if (!accountAllowed) popupStart = r.popups.length;
          credentialsAllowed = accountAllowed = true;
          if (viaVpn) vpnAllowed = true;
          counts.loggedIn++;
        };
        switch (op) {
          case 'init': await run(() => app.init()); break;
          case 'check.auth': await run(() => app.auth.check(), true); break;
          case 'route': await run(() => app.network.setRoute(arg % 2 ? 'webvpn' : 'direct')); break;
          case 'gpa': await run(() => app.settings.set('gpaRule', arg % 2 ? 'reported' : 'auto')); break;
          case 'favorite': await run(() => app.rooms.setFavorite!(String(arg >> 1), Boolean(arg % 2))); break;
          case 'term-start': await run(() => app.schedule.setTermStart(arg % 2 ? '2026-09-14' : '2026-09-07')); break;
          case 'overlay': await run(() => app.schedule.overlay(overlay)); break;
          case 'overlay-import': await run(() => app.schedule.importOverlay('{"version":2,"terms":{}}')); break;
          case 'grades-import': await run(() => app.grades.importFile('model-' + arg + '.csv', csv(90 + arg))); break;
          case 'grades-source': await run(() => app.grades.useSource('school')); break;
          case 'scheme-save': await run(() => app.grades.saveScheme({ name: '模型', base: null, selected: [] })); break;
          case 'scheme-delete': await run(async () => {
            await app.init();
            const scheme = app.state.get().schemes.find(item => item.name === '模型');
            if (scheme) await app.grades.deleteScheme(scheme.id);
          }); break;
          case 'dismiss': await run(() => app.notices.dismissStorageReset!()); break;
          case 'update-off': await run(() => app.settings.set('updateChannel', 'off')); break;
          case 'update-check': await run(() => app.update.check()); break;
          case 'enter': await run(() => app.demo.enter()); break;
          case 'exit': await run(() => app.demo.exit()); break;
          case 'refresh': await run(() => app.notices.refresh()); break;
          case 'detail': await run(async () => {
            await app.init();
            if (app.state.get().notices.some(item => item.id === '2000') && !app.state.get().demo) await app.notices.detail('2000');
          }); break;
          case 'read': await run(async () => {
            await app.init();
            if (!app.state.get().notices.some(item => item.id === '2000')) return;
            app.notices.markRead('2000');
            await turn();
          }); break;
          case 'diagnostics': await run(() => app.diagnostics!.probe('oa')); break;
          case 'academic-start': await run(async () => {
            if (app.state.get().demo) return;
            const { jobId } = await app.academic.recalculate(true);
            while ((await app.academic.job(jobId)).state === 'running') await turn();
          }); break;
          case 'academic-job': await run(async () => { if (!app.state.get().demo) await app.academic.job('model'); }); break;
          case 'mcp': await run(() => app.mcp.handle({ jsonrpc: '2.0', id: 1, method: 'server/discover' })); break;
          case 'cli': await run(() => app.cli.run(['oa', '--refresh', '--json'], { out() {}, err() {} })); break;
          case 'sync.all': await run(() => app.sync.all(), true); break;
          case 'sync.schedule': await run(() => app.sync.module('schedule'), true); break;
          case 'sync.officialGpa': await run(() => app.sync.module('officialGpa'), true); break;
          case 'check.vpn': await run(() => app.sessions!.check('vpn'), true); break;
          case 'check.jwxt': await run(() => app.sessions!.check('jwxt'), true); break;
          case 'clear.vpn': await run(() => app.sessions!.clear('vpn'), false, () => { vpnAllowed = false; }); break;
          case 'clear.jwxt': await run(() => app.sessions!.clear('jwxt')); break;
          case 'forget': await run(() => app.auth.forgetAccount('student'), false, () => { forget++; credentialsAllowed = false; }); break;
          case 'logout': await run(() => app.auth.logout()); break;
          case 'login': {
            const start = generation, revision = forget;
            await run(async () => {
              const step = await app.auth.start('student', 'good', true);
              return step.step === 'need-second-factor' ? app.auth.sendCode() : step;
            }, false, loginComplete(start, revision));
            break;
          }
          case 'verify':
          case 'vpn': {
            const start = generation, revision = forget, viaVpn = op === 'vpn';
            const flow = viaVpn ? app.vpn : app.auth;
            await run(async () => {
              const started = await flow.start('student', 'good', true);
              if (started.step !== 'need-second-factor') return started;
              const sent = await flow.sendCode();
              return sent.step === 'code-sent' ? flow.verify('123456') : sent;
            }, true, loginComplete(start, revision, viaVpn));
            break;
          }
          case 'theme': {
            const theme = arg % 2 ? 'dark' : 'light';
            await run(() => app.settings.set('theme', theme), atomic ? 'write' : false, () => { if (!app.state.get().demo) expectedTheme = theme; });
            break;
          }
          case 'subscribe': await run(async () => { if (!app.state.get().demo) await app.notices.subscribe('奖学金'); }); break;
          case 'unsubscribe': await run(async () => {
            await app.init();
            const id = app.state.get().subscriptions[0]?.id;
            if (id) await app.notices.unsubscribe(id);
          }); break;
          case 'oa': {
            const channel = channels[(arg >> 1) % 2]!, start = generation;
            await run(async () => {
              const items = await app.notices.list({ channel, refresh: true });
              return { owner: app.state.get().account?.username ?? null, items };
            }, true, result => {
              const { owner, items } = result as { owner: string | null; items: { id: string }[] };
              if (start !== generation || !items.some(item => item.id === '2000')) return;
              const expected = memberships.get(owner) ?? new Set<string>();
              expected.add(channel.slice(3));
              memberships.set(owner, expected);
            });
            break;
          }
          case 'watch': await run(async () => { await app.notices.watch!(channels[0]); r.nextArticle(); await app.notices.watch!(channels[0]); }); break;
          case 'rooms': await run(async () => { if (!app.state.get().demo) await app.rooms.query(query); }, true); break;
          case 'rooms-meta': await run(async () => { if (!app.state.get().demo) await app.rooms.meta(); }); break;
          case 'rooms-search': await run(async () => { if (!app.state.get().demo) await app.rooms.search!(query); }); break;
          case 'rooms-day': await run(async () => { if (!app.state.get().demo) await app.rooms.day(query.date, 'model'); }); break;
          case 'publish': await run(async () => {
            await app.init();
            await app.widgets.publish();
            const state = app.state.get();
            const profile = r.archive()?.active;
            if (state.demo || !profile) return;
            const sessions = termSessions(state.slots, state.calendar, state.periods);
            const weeks = profile?.termSyncedAt?.schedule ? state.calendar?.weeks : undefined;
            assert.deepEqual(r.disk.record.widgets.at(-1), widgetSnapshot(now(), state.calendar, sessions, state.exams, weeks),
              'I5 小组件须匹配完整磁盘快照');
            assert.deepEqual(r.disk.record.notifications.at(-1), classNotifications(sessions, state.prefs.classReminderMinutes, now()),
              'I5 提醒计划须匹配完整磁盘快照');
          }); break;
        }
      }
      check();
    }
    await release(0);
    await release(1);
    counts.conflicts += r.disk.attempts.filter(attempt => attempt.written === null).length;
    check();
  } finally {
    for (const work of pending.values()) work.finish();
    await Promise.allSettled([...pending.values()].map(work => work.done));
  }
}

async function ordinaryConflict(counts: Coverage) {
  const r = runtime(false);
  await r.a.app.init();
  const { get } = r.a.host.store;
  const held = gate();
  const unsubscribe = r.a.app.state.subscribe(state => {
    if (state.persistence.state !== 'pending') return;
    unsubscribe();
    r.a.host.store.get = async name => {
      r.a.host.store.get = get;
      const result = await get(name);
      await held.hold();
      return result;
    };
  });
  const first = assert.rejects(r.a.app.settings.set('theme', 'dark'), StorageConflict);
  await held.entered;
  const before = r.archive()!;
  const active = { ...before.active, prefs: { ...before.active.prefs, theme: 'light' as const }, edited: ['theme'] };
  const after = { ...before, rev: (before.rev ?? 0) + 1, writeId: 'external:1', parentWriteId: before.writeId, active };
  // This fixture write represents the other process, outside the module-local queue.
  await r.disk.host.store.set('core_state', after);
  checkCommit(before, after, { op: 'theme', arg: 0, side: 1 });
  held.release();
  await first;
  assert.deepEqual(r.archive(), after);
  counts.conflicts++;
  counts.commits++;
}

for (const atomic of [true, false]) {
  test('多实例模型 · ' + (atomic ? 'CAS' : '普通写入'), async t => {
    const seed = REPORT_SEED + Number(atomic);
    const numRuns = Number(process.env.SUPERJLU_MODEL_RUNS ?? 120);
    let counts = coverage(), completed = 0;
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const start = performance.now();
    const operation = fc.record({
      op: fc.constantFrom(...actions, 'theme', 'gpa', 'reset', 'reset', 'deliver', 'deliver', 'drop', 'drop', 'verify', 'verify', 'publish'), side: fc.constantFrom(0 as const, 1 as const), arg: fc.integer({ min: 0, max: 7 }),
    });
    await fc.assert(fc.asyncProperty(fc.array(operation, { minLength: 1, maxLength: 18 }), async commands => {
      let complete = false;
      const run = model(atomic, commands as Action[], counts).finally(() => { complete = true; });
      void run.catch(() => {});
      while (!complete) { t.mock.timers.tick(64); await turn(); }
      await run;
      if (!atomic && completed % 100 === 0) await ordinaryConflict(counts);
      if (++completed % 1000 === 0) {
        assert.ok(counts.commits > 100 && counts.delivered > 3 && counts.dropped > 3 && counts.loggedIn > 5, JSON.stringify(counts));
        assert.ok(counts.conflicts > (atomic ? 10 : 5), JSON.stringify(counts));
        t.diagnostic('每千序列 ' + JSON.stringify(counts));
        counts = coverage();
      }
    }), { seed, numRuns });
    t.diagnostic('seed=' + seed + ' · ' + numRuns + ' 序列 · ' + Math.round(performance.now() - start) + ' ms');
  });
}

audit('Codex #7', 'MCP 握手 → 首次读 CSV 失败 → 再次调用成功', async () => {
  const { host } = makeHost();
  let reads = 0;
  const app = createSuperJLU(host, { now, mcpFiles: {
    getEnv: name => name === 'JLU_GRADES_CSV' ? 'fixture.csv' : undefined,
    async readFile() { if (++reads === 1) throw Error('模拟读取失败'); return csv(94); },
  } });
  const message = (id: number, method: string, params?: object) => app.mcp.handle({ jsonrpc: '2.0', id, method, params });
  assert.ok((await message(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fixture', version: '1' } }) as { result?: unknown }).result);
  await app.mcp.handle({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(reads, 0);
  const params = { name: 'compute_gpa', arguments: {} };
  assert.ok((await message(2, 'tools/call', params) as { error?: unknown }).error);
  assert.ok((await message(3, 'tools/call', params) as { result?: unknown }).result);
  assert.equal(reads, 2);
});
