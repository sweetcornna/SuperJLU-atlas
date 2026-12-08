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
import { noticeCache } from '../../src/notices/subscriptions.ts';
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

type CommitObserver = (side: number, before: StateArchive | undefined, after: StateArchive | null) => void;

function runtime(atomic: boolean, migration = false, instant = false, onCommit?: CommitObserver, usernames?: string[]) {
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
  const remote = createFixtureServer(true, usernames);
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
        if (name === 'core_state') onCommit?.(instanceId, before, written === null ? null : value as StateArchive);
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

function r7(id: string, sequence: string, run: () => Promise<void>) {
  test('R7 ' + id, async t => {
    t.diagnostic('seed=' + REPORT_SEED + ' · ' + sequence);
    await run();
  });
}

r7('C7-1', 'A 登录记密 → CAS 挂起 → 取消 → 写入 → B 主题 → 回执', async () => {
  const r = runtime(true, false, true, undefined, ['student', 'second']);
  r.remote.requireSecondFactor = false;
  await Promise.all([r.a.app.init(), r.b.app.init()]);
  const before = r.archive()!;
  const execute = gate(), receipt = gate();
  const compare = r.a.host.store.compareAndSet!;
  r.a.host.store.compareAndSet = async (name, rev, value) => {
    if ((value as StateArchive).active.account?.username !== 'second') return compare(name, rev, value);
    await execute.hold();
    const result = await compare(name, rev, value);
    await receipt.hold();
    return result;
  };
  const login = r.a.app.auth.start('second', 'good', true);
  await execute.entered;
  r.a.app.auth.cancel();
  execute.release();
  await receipt.entered;
  await r.b.app.settings.set('theme', 'dark');
  receipt.release();
  assert.equal((await login).step, 'idle');
  const after = r.archive()!;
  assert.deepEqual(after.active.account, before.active.account);
  assert.deepEqual(after.auth, before.auth);
  assert.deepEqual(after.inactive, before.inactive);
  assert.equal(after.active.prefs.theme, 'dark');
});

r7('C7-3 / L7-1', 'A 检查 VPN → 响应挂起 → B 同账号 VPN 登录 → A 收响应', async () => {
  const r = runtime(true, false, true);
  r.remote.requireSecondFactor = false;
  r.b.host.http.request = r.remote.host.http.request;
  await Promise.all([r.a.app.init(), r.b.app.init()]);
  await r.b.app.network.setRoute('webvpn');
  await r.a.app.init();
  const response = gate(), request = r.a.host.http.request;
  r.a.host.http.request = async req => { const reply = await request(req); await response.hold(); return reply; };
  const checked = r.a.app.sessions!.check('vpn').catch(error => error);
  await response.entered;
  assert.equal((await r.b.app.vpn.start('student', 'good', true)).step, 'success');
  const vpn = r.archive()?.auth?.session.vpn;
  assert.ok(vpn?.cookies.some(cookie => cookie.value === 'ok'));
  response.release();
  await checked;
  assert.deepEqual(r.archive()?.auth?.session.vpn, vpn);
});

r7('C7-4', 'A 回退绩点 4.0 → CAS 挂起 → B 同步成绩 1.0 → A 提交', async () => {
  const r = runtime(true, false, true);
  await r.a.app.sync.module('grades');
  r.a.school.responses.rxylgpacxcx = [];
  const held = holdWrite(r.a, true, 'core_state');
  const result = r.a.app.sync.module('officialGpa');
  await held.entered;
  r.b.school.responses.xscjcx![0]!.XFJD = 1;
  await r.b.app.sync.module('grades');
  held.release();
  assert.equal((await result).status, 'ok');
  assert.equal(r.archive()?.active.officialGpa?.items[0]?.value, '1.000');
});

r7('C7-7 / L7-5', 'A 主题写入失败 → A 收藏成功 → A 暂停', async () => {
  const r = runtime(true, false, true);
  await r.a.app.init();
  const compare = r.a.host.store.compareAndSet!;
  r.a.host.store.compareAndSet = async () => { throw Error('模拟磁盘写入失败'); };
  await assert.rejects(r.a.app.settings.set('theme', 'dark'), /模拟磁盘写入失败/);
  r.a.host.store.compareAndSet = compare;
  await r.a.app.rooms.setFavorite!('A', true);
  r.a.emit({ type: 'pause' });
  await turn();
  assert.deepEqual(r.archive()?.active.prefs.roomFavorites, ['A']);
  assert.equal(r.archive()?.active.prefs.theme, 'dark');
});

r7('C7-2', '首启迁移 OA 栏目和正文 → 离线读取', async () => {
  const r = runtime(true, true, true);
  const path = 'data/oa_notices.json';
  r.a.host.legacy = { async list() { return [path]; }, async read() {
    return Buffer.from(JSON.stringify({ channels_items: { '179578': [{ id: '2000', title: '通知', dv: 2,
      text: '离线正文', html: '<p>离线正文</p>' }] } })).toString('base64');
  } };
  await r.a.app.init();
  assert.equal((await r.a.app.notices.list({ channel: channels[1] }))[0]?.id, '2000');
  assert.match((await r.a.app.notices.detail('2000')).html, /离线正文/);
});

r7('C7-5', '确认旧学期第 21 周课程 → 切换校历 → 检查小组件和提醒', async () => {
  const { host, record } = makeHost(), school = makeSchool();
  school.responses.cxxszhxqkb![0]!.SKZC = '0'.repeat(20) + '1';
  const app = createSuperJLU(host, { client: school.client, now: () => new Date('2027-01-24T16:00:00Z') });
  await app.settings.set('classReminderMinutes', 15);
  await app.sync.module('calendar');
  await app.sync.module('schedule');
  await app.widgets.publish();
  assert.equal(record.widgets.at(-1)?.sessions.length, 1);
  assert.equal(record.notifications.at(-1)?.length, 1);
  school.responses.dqxnxq = [{ DM: '2026-2027-2' }];
  school.responses.cxxljc = [{ XQKSRQ: '2027-03-01', ZZC: 20 }];
  await app.sync.module('calendar');
  await app.widgets.publish();
  assert.equal(record.widgets.at(-1)?.sessions[0]?.start, '2027-01-25T08:00:00');
  assert.equal(record.notifications.at(-1)?.[0]?.at, '2027-01-25T07:45:00');
});

r7('C7-6', 'A 真实提醒挂起 → 进入演示 → B 修改真实提醒 → A 旧登记到达', async () => {
  const r = runtime(true, false, true);
  await r.a.app.sync.module('calendar');
  await r.a.app.sync.module('schedule');
  const held = gate(), schedule = r.a.host.notify.schedule;
  r.a.host.notify.schedule = async (list, basis) => {
    if (list[0]?.at.endsWith('07:45:00')) await held.hold();
    return schedule(list, basis);
  };
  const saving = r.a.app.settings.set('classReminderMinutes', 15);
  await held.entered;
  const demo = r.a.app.demo.enter();
  await turn();
  await r.b.app.settings.set('classReminderMinutes', 25);
  held.release();
  await Promise.all([saving, demo]);
  assert.match(r.disk.record.notifications.at(-1)?.[0]?.at ?? '', /07:35:00$/);
});

r7('C7-8', '坏成绩 CSV 不影响 next_class', async () => {
  const r = runtime(true, false, true);
  await r.a.app.sync.module('calendar');
  await r.a.app.sync.module('schedule');
  const app = createSuperJLU(r.a.host, { now, mcpFiles: {
    getEnv: name => name === 'JLU_GRADES_CSV' ? 'fixture.csv' : undefined,
    async readFile() { throw Error('模拟读取失败'); },
  } });
  await app.mcp.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {
    protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fixture', version: '1' },
  } });
  await app.mcp.handle({ jsonrpc: '2.0', method: 'notifications/initialized' });
  const call = (name: string) => app.mcp.handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: {} } });
  assert.ok((await call('next_class') as { result?: unknown }).result);
});

r7('C7-11', 'A 更新响应和保存主题挂起 → B 关闭检查 → 先放行更新响应', async () => {
  const r = runtime(true, false, true);
  await Promise.all([r.a.app.init(), r.b.app.init()]);
  const response = gate(), request = r.a.host.http.request;
  r.a.host.http.request = async req => { const reply = await request(req); await response.hold(); return reply; };
  const checking = r.a.app.update.check();
  await response.entered;
  const write = holdWrite(r.a, true, 'core_state');
  const saving = r.a.app.settings.set('theme', 'dark');
  await write.entered;
  await r.b.app.settings.set('updateChannel', 'off');
  response.release();
  const result = await checking;
  write.release();
  await saving;
  assert.equal(result, null);
});

r7('C7-12', '旧档案推断 2026 届 → 保存无关设置', async () => {
  const { host, values } = makeCasHost();
  values.set('core_state', { version: 2, active: { ...blankSaved(), account: { username: '2026123456' } }, inactive: [] });
  const app = createSuperJLU(host, { now });
  await app.init();
  assert.equal(app.state.get().prefs.cohort, 2026);
  await app.settings.set('theme', 'dark');
  assert.equal(app.state.get().prefs.cohort, 2026);
});

r7('L7-3', '仅本周修改 → 一次撤销', async () => {
  const r = runtime(true, false, true);
  await r.a.app.sync.module('schedule');
  const original = r.a.app.state.get().slots[0]!;
  const edit = { op: 'edit' as const, id: original.id, week: 1, patch: { name: '本周新课名' } };
  await r.a.app.schedule.overlay(edit);
  const edited = r.a.app.state.get().slots;
  assert.equal(edited.find(slot => slot.weeks.includes(1))?.name, '本周新课名');
  assert.equal(edited.find(slot => slot.weeks.includes(2))?.name, original.name);
  await r.a.app.schedule.overlay({ op: 'undo' });
  assert.deepEqual(r.a.app.state.get().slots, [original]);
});

r7('L7-6', '未导入成绩单与无课表修改时，校验错误直接返回', async () => {
  const r = runtime(true, false, true);
  await r.a.app.init();
  await assert.rejects(r.a.app.grades.useSource('import'), /请先导入成绩单/);
  assert.equal(r.a.app.state.get().persistence.state, 'saved');
  await assert.rejects(r.a.app.schedule.overlay({ op: 'undo' }), /没有可以撤销/);
  assert.equal(r.a.app.state.get().persistence.state, 'saved');
});

r7('S8', '旧快照在无关写入后保留，重置后到达的发布由宿主拒绝', async () => {
  const r = runtime(true, false, true);
  await r.a.app.sync.module('calendar');
  await r.a.app.widgets.publish();
  const published = r.disk.record.widgets.at(-1);
  const basis = (await r.disk.host.store.getVersioned!('core_state')).rev;
  assert.ok(r.disk.bases.some(entry => entry.effect === 'widget' && entry.basis === basis));
  assert.ok(r.disk.bases.some(entry => entry.effect === 'notify' && entry.basis === basis));
  const unrelated = { ...r.archive()!, auxiliary: { other: 1 } };
  await r.disk.host.store.set('core_state', unrelated);
  assert.equal(r.disk.record.widgets.at(-1), published);
  const widget = gate(), notify = gate();
  const { publish } = r.a.host.widget, { schedule } = r.a.host.notify;
  const hold = (held: ReturnType<typeof gate>) => { let first = true; return async () => {
    if (first) { first = false; await held.hold(); }
  }; };
  const holdWidget = hold(widget), holdNotify = hold(notify);
  r.a.host.widget.publish = async (snapshot, basis) => { await holdWidget(); return publish(snapshot, basis); };
  r.a.host.notify.schedule = async (list, basis) => { await holdNotify(); return schedule(list, basis); };
  const pending = r.a.app.widgets.publish();
  await Promise.all([widget.entered, notify.entered]);
  await r.reset();
  widget.release(); notify.release();
  await pending;
  assert.deepEqual(r.disk.bases.filter(entry => !entry.accepted).map(entry => entry.effect).sort(), ['notify', 'widget']);
  assert.equal(r.disk.record.widgets.at(-1)?.termStart, null);
  assert.deepEqual(r.disk.record.notifications.at(-1), []);
});

const active = (keys: string[]) => keys.map(key => 'active.' + key);
const termKeys = ['term', 'termStarts', 'termSyncedAt', 'schoolCalendar', 'schoolSlots', 'adjustments', 'exams', 'history', 'overlay', 'edited'];
const noticeKeys = ['active.notices', ...active(['noticeMeta.details', 'noticeMeta.oaMembership', 'noticeMeta.oaChannelById',
  'noticeMeta.oaNames', 'noticeMeta.pins_verified'])];
const loginKeys = ['active.account', 'active.prefs.route', 'active.prefs.cohort', 'auth', 'legacySessionHandled'];
const migrationKeys = active([...termKeys, 'migration', 'account', 'prefs', 'schoolGrades', 'periods', 'officialGpa',
  'plan', 'completion', 'sync', 'subscriptions', 'schemes', ...noticeKeys.map(key => key.slice(7))]);
const setters = (key: string) => ['active.prefs.' + key, 'active.edited'];
type Effect = { paths: string[]; check?(before: StateArchive | undefined, after: StateArchive, action: Action): void };
const only = (...paths: string[]): Effect => ({ paths });
const effects = {
  init: only(...migrationKeys, 'auth', 'migrationOwner', 'auxiliary.gpa_endpoint', 'legacySessionHandled'),
  'sync.all': only(...active([...termKeys, 'sync', 'schoolGrades', 'periods', 'officialGpa', 'plan', 'completion',
    'account', 'prefs.cohort']), ...noticeKeys, 'auxiliary.gpa_endpoint'),
  'sync.schedule': { paths: active([...termKeys, 'sync.schedule', 'sync.calendar', 'sync.adjustments', 'sync.exams']), check(before, after) {
    if (before?.active.term !== after.active.term) return;
    for (const key of ['grades', 'calendar', 'adjustments', 'exams', 'officialGpa', 'periods', 'completion', 'plan', 'notices'] as const) {
      assert.deepEqual(after.active.sync[key], before.active.sync[key], '单项课表同步改变了 ' + key);
    }
  } },
  'sync.grades': only('active.sync.grades', 'active.schoolGrades', 'active.officialGpa', 'active.account', 'active.prefs.cohort'),
  'sync.officialGpa': only('active.sync.officialGpa', 'active.officialGpa', 'active.account', 'active.prefs.cohort', 'auxiliary.gpa_endpoint'),
  'check.vpn': only('auth.session.vpn', 'auth.session.siteChecks.vpn'),
  'check.jwxt': only('auth.session.direct', 'auth.session.webvpn', 'auth.session.cas', 'auth.session.vpn'),
  'clear.vpn': { paths: ['auth.session.vpn', 'auth.session.webvpn', 'auth.session.direct.cookies', 'auth.session.siteChecks.vpn', 'sessionClearRevisions.vpn'], check(before, after) {
    const direct = before?.auth?.session.direct;
    assert.deepEqual(after.auth?.session.direct, direct && { ...direct, cookies: direct.cookies.filter(cookie => cookie.domain !== 'vpn.jlu.edu.cn') });
    assert.equal(after.auth?.session.vpn, undefined);
  } },
  'clear.jwxt': only('auth.session.direct', 'auth.session.webvpn', 'auth.session.siteChecks.jwxt', 'sessionClearRevisions.jwxt'),
  'check.auth': only('auth.session.direct', 'auth.session.webvpn', 'auth.session.cas', 'auth.session.vpn'),
  forget: only('auth.credentials', 'credentialRevisions.student', 'forgotten'),
  login: only(...loginKeys),
  verify: only(...loginKeys),
  vpn: only(...loginKeys),
  logout: only(...loginKeys, 'sessionClearRevisions'),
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
  unsubscribe: only('active.subscriptions', 'active.edited', 'active.notices'),
  read: { paths: ['active.notices'], check(before, after) {
    assert.deepEqual(after.active.notices, before?.active.notices.map(item => item.id === '2000' ? { ...item, read: true } : item));
  } },
  oa: only(...noticeKeys),
  refresh: only(...noticeKeys),
  detail: only(...noticeKeys),
  watch: only(...noticeKeys, 'active.noticeMeta.seen', 'active.noticeMeta.claimed', 'active.noticeMeta.matches'),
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
  cancel: only(),
  pause: only(),
} satisfies Record<string, Effect>;
const actions = Object.keys(effects) as (keyof typeof effects)[];
type Boundary = 'read' | 'read-reply' | 'write' | 'write-reply' | 'network';
type Action = { op: keyof typeof effects; side: 0 | 1; arg: number; boundary?: Boundary | null;
  vpnChecked?: NonNullable<StateArchive['auth']>['session']['vpn']; subscriptionId?: string };

type ApiActions = keyof typeof effects | 'read-only';
const apiActions: Record<string, ApiActions> = {
  init: 'init',
  'auth.start': 'login', 'auth.captcha': 'read-only', 'auth.sendCode': 'login', 'auth.verify': 'verify',
  'auth.cancel': 'cancel', 'auth.logout': 'logout', 'auth.forgetAccount': 'forget', 'auth.check': 'check.auth',
  'vpn.start': 'vpn', 'vpn.captcha': 'read-only', 'vpn.sendCode': 'vpn', 'vpn.verify': 'vpn', 'vpn.cancel': 'cancel',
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
  const normalized = (snapshot: Omit<StateArchive, 'rev' | 'writeId' | 'parentWriteId'>) => {
    const { items, subscriptions, ...noticeMeta } = noticeCache(snapshot.active);
    return { ...snapshot, active: { ...snapshot.active, notices: items, subscriptions, noticeMeta }, storageGeneration: snapshot.storageGeneration ?? 0, legacyMigrationBlocked: !!snapshot.legacyMigrationBlocked,
    legacySessionHandled: !!snapshot.legacySessionHandled, storageResetAcknowledged: !!snapshot.storageResetAcknowledged,
    forgotten: snapshot.forgotten ?? [],
  }; };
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
  const switched = ['verify', 'login', 'vpn', 'logout'].includes(action?.op ?? '') &&
    previous.active.account?.username !== actual.active.account?.username;
  const permitted = [...maintenance, ...effect.paths, ...(switched ? ['active', 'inactive'] : [])];
  for (const key of changes) assert.ok(permitted.some(path => key === path || key.startsWith(path + '.')),
    'I2 ' + (action?.op ?? 'event') + ' 修改了未声明字段 ' + key);
  const reset = !before && after.legacyMigrationBlocked &&
    changes.every(key => maintenance.some(path => key === path || key.startsWith(path + '.')));
  if (action && !startup && !reset) effect.check?.(before, after, action);
  if (action?.op === 'check.vpn' && before?.auth?.session.vpn) {
    assert.deepEqual(before.auth.session.vpn, action.vpnChecked, 'VPN 检查只能提交到实际发起检查的分段');
    assert.equal(after.auth?.session.vpn?.state, 'ok');
    const expected = before.auth.session.vpn.cookies.filter(cookie => cookie.name !== 'vpn').map(cookie => [cookie.name, cookie.value]);
    assert.deepEqual(after.auth?.session.vpn?.cookies.map(cookie => [cookie.name, cookie.value]).sort(),
      [...expected, ['vpn', 'refreshed']].sort());
  }
  if (action?.op === 'unsubscribe' && before) {
    assert.deepEqual(after.active.subscriptions, before.active.subscriptions.filter(rule => rule.id !== action.subscriptionId));
    assert.deepEqual(after.active.notices, before.active.notices.map(item => ({ ...item, matched: item.matched.filter(id => id !== action.subscriptionId) })));
  }
  if (action && ['oa', 'refresh', 'watch', 'detail', 'cli', 'diagnostics'].includes(action.op)) {
    for (const notice of previous.active.notices.filter(item => item.read)) {
      assert.equal(actual.active.notices.find(item => item.id === notice.id)?.read, true, '刷新应保留已读');
    }
  }
}
type Coverage = { conflicts: Record<string, number>; scripted: number; delivered: number; dropped: number; loggedIn: number; commits: number };
const coverage = (): Coverage => ({ conflicts: {}, scripted: 0, delivered: 0, dropped: 0, loggedIn: 0, commits: 0 });
function conflict(counts: Coverage, operation: string) { counts.conflicts[operation] = (counts.conflicts[operation] ?? 0) + 1; }
const sampleSlot = { name: '个人课程', teacher: '', place: '', weeks: [1], weekday: 1, periods: [1, 2] } as const;
const overlay: OverlayOp = { op: 'add', slot: { ...sampleSlot, weeks: [1], periods: [1, 2] } };

async function model(atomic: boolean, sequence: Action[], counts: Coverage) {
  const inFlight: (Action | undefined)[] = [];
  let commitFailure: unknown;
  const r = runtime(atomic, true, true, (side, before, after) => {
    if (!after) { conflict(counts, inFlight[side]?.op ?? 'event'); return; }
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
  const pending = new Map<number, { boundary?: Boundary | null; finish: () => void; done: Promise<void> }>();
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
  async function begin(action: Action, operation: () => Promise<unknown>, complete?: (result: unknown) => void) {
    const { side, boundary } = action;
    const { host, school } = instances[side];
    const { request } = host.http, emap = school.client.emap, notice = school.client.request;
    const { store } = host;
    const { get, set, getVersioned, compareAndSet } = store;
    const held = Promise.withResolvers<void>();
    let paused = false;
    async function step(at: Boundary) {
      if (at !== boundary || paused) return;
      paused = true;
      await held.promise;
    }
    async function read<T>(name: string, run: () => Promise<T>) {
      if (name === 'core_state') await step('read');
      const value = await run();
      if (name === 'core_state') await step('read-reply');
      return value;
    }
    async function write<T>(name: string, run: () => Promise<T>) {
      if (name === 'core_state') await step('write');
      const result = await run();
      if (name === 'core_state') await step('write-reply');
      return result;
    }
    store.get = name => read(name, () => get(name));
    store.set = (name, value) => write(name, () => set(name, value));
    store.getVersioned = name => read(name, () => getVersioned!(name));
    store.compareAndSet = (name, rev, value) => write(name, () => compareAndSet!(name, rev, value));
    const network = async <T>(result: Promise<T>) => {
      const reply = await result;
      await step('network');
      return reply;
    };
    host.http.request = (...args) => {
      if (action.op === 'check.vpn') action.vpnChecked = r.archive()?.auth?.session.vpn;
      return network(request(...args));
    };
    school.client.emap = <T>(...args: Parameters<typeof emap>) => network(emap<T>(...args));
    school.client.request = (...args) => network(notice(...args));
    const start = generation;
    inFlight[side] = { ...action, op: 'init' };
    const done = (async () => {
      if (action.op !== 'init') await instances[side].app.init();
      inFlight[side] = action;
      return operation();
    })().then(result => {
      complete?.(result);
      if (start === generation) signal(side === 0 ? 1 : 0, changedEvent);
    }, error => {
      if (!atomic && error instanceof StorageConflict) { conflict(counts, action.op); return; }
      const expected = error === staleWrite || error instanceof SessionExpiredError || error instanceof NetworkError ||
        error instanceof ParseError && ['detail', 'rooms', 'rooms-day', 'rooms-search', 'rooms-meta', 'diagnostics'].includes(action.op) ||
        error instanceof Error && /^(请退出演示模式后|档案已重置，请重新)/.test(error.message);
      if (!expected) throw error;
    }).finally(() => {
      Object.assign(store, { get, set, getVersioned, compareAndSet });
      host.http.request = request;
      school.client.emap = emap;
      school.client.request = notice;
      inFlight[side] = undefined;
    });
    if (!boundary && (atomic || !pending.size)) return done;
    pending.set(side, { boundary, finish: held.resolve, done });
    void done.catch(() => {});
    await turn();
  }
  async function release(side: number) {
    const work = pending.get(side);
    if (!work) return;
    work.finish();
    if (atomic || pending.size === 1) {
      await work.done;
      pending.delete(side);
    } else await turn();
  }
  try {
    for (const action of sequence) {
      const { op, side, arg } = action;
      const { app } = instances[side];
      if (op === 'release') await release(side);
      else if (op === 'cancel') {
        if (arg % 2) app.auth.cancel(); else app.vpn.cancel();
      } else if (op === 'pause' && !pending.has(side)) {
        instances[side].emit({ type: 'pause' });
        await turn();
      }
      else if (op === 'reset') {
        // Plain storage serializes reset with issued writes. Only CAS can reject a write already sent to native.
        if (!atomic && [...pending.values()].some(work => work.boundary === 'write')) {
          for (const work of pending.values()) work.finish();
          await Promise.all([...pending.values()].map(work => work.done));
          pending.clear();
        }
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
        const run = (fn: () => Promise<unknown>, _delay?: boolean, complete?: (result: unknown) => void) =>
          begin(action, fn, complete);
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
          case 'sync.grades': await run(() => app.sync.module('grades')); break;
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
            await run(() => app.settings.set('theme', theme), false, () => { if (!app.state.get().demo) expectedTheme = theme; });
            break;
          }
          case 'subscribe': await run(async () => { if (!app.state.get().demo) await app.notices.subscribe('奖学金'); }); break;
          case 'unsubscribe': await run(async () => {
            await app.init();
            const id = app.state.get().subscriptions[0]?.id;
            action.subscriptionId = id;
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
    for (const work of pending.values()) work.finish();
    await Promise.all([...pending.values()].map(work => work.done));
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
  counts.scripted++;
}

for (const atomic of [true, false]) {
  test('多实例模型 · ' + (atomic ? 'CAS' : '普通写入'), async t => {
    const seed = REPORT_SEED + Number(atomic);
    const numRuns = Number(process.env.SUPERJLU_MODEL_RUNS ?? 120);
    const counts = coverage();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const start = performance.now();
    const operation = fc.record({
      op: fc.constantFrom(...actions, 'theme', 'gpa', 'reset', 'reset', 'deliver', 'deliver', 'drop', 'drop', 'verify', 'verify', 'publish'), side: fc.constantFrom(0 as const, 1 as const), arg: fc.integer({ min: 0, max: 7 }),
      boundary: fc.constantFrom(null, null, null, null, 'read', 'read-reply', 'write', 'write-reply', 'network'),
    });
    await fc.assert(fc.asyncProperty(fc.array(operation, { minLength: 1, maxLength: 18 }), async commands => {
      let complete = false;
      const run = model(atomic, commands as Action[], counts).finally(() => { complete = true; });
      void run.catch(() => {});
      while (!complete) { t.mock.timers.tick(64); await turn(); }
      await run;
    }), { seed, numRuns });
    if (!atomic) await ordinaryConflict(counts);
    t.diagnostic(JSON.stringify(counts));
    const minimum = Math.max(1, Math.floor(numRuns / 120));
    for (const key of ['commits', 'delivered', 'dropped', 'loggedIn'] as const) {
      assert.ok(counts[key] >= minimum, key + ': ' + JSON.stringify(counts));
    }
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
