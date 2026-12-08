import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import type { CoreApp } from '../../src/app.ts';
import type { HostEvent } from '../../src/host.ts';
import type { StateArchive } from '../../src/state.ts';
import { createSuperJLU } from '../../src/index.ts';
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

function runtime(atomic: boolean, migration = false, instant = false) {
  const disk = atomic ? makeCasHost() : makeHost();
  const initial: StateArchive = { version: 2, active: { ...blankSaved(), account: { username: 'student' },
    migration: { complete: !migration, at: now().toISOString(), imported: [], skipped: [], issues: [] } }, inactive: [],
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
    const local = makeHost(), school = makeSchool();
    const { host } = local;
    host.store = { ...disk.host.store };
    host.info = disk.host.info;
    host.notify = { ...disk.host.notify, async show(n) { popups.push(n.id); } };
    host.widget = { ...disk.host.widget };
    host.image = remote.host.image;
    host.http.request = async req => {
      if (new URL(req.url).hostname === 'vpn.jlu.edu.cn') {
        return { status: 200, url: req.url, headers: [['set-cookie', 'vpn=refreshed; Path=/; Secure']], body: '' };
      }
      return remote.host.http.request(req);
    };
    school.client.request = async (_method, url) => {
      const body = '<tr><td><a class="font14" href="PortalInformation!getInformation.action?id=' + article +
        '&amp;channelId=179577">奖学金</a><span>昨天 08:20</span></td></tr>';
      return { status: 200, url, headers: new Map(), text: () => body, bytes: () => Buffer.from(body),
        json: <T>() => JSON.parse(body) as T, timing: undefined };
    };
    if (instant) school.client.emap = async <T>(_app, path) => {
      const key = path.split('/').pop()!.slice(0, -3);
      if (key === 'kxjscx') return { fields: ['SFKT'] } as T;
      const rows = school.responses[key] ?? [];
      return { code: '0', datas: { [key]: { rows, totalSize: rows.length } } } as T;
    };
    return { ...local, school, app: createSuperJLU(host, { now, client: school.client }) };
  }
  const a = instance(), b = instance();
  return { a, b, disk, remote, popups, nextArticle() { article = '2001'; },
    archive: () => disk.values.get('core_state') as StateArchive | undefined,
    async reset() { for (const key of new Set(['core_state', ...disk.values.keys()])) await disk.host.store.delete(key); },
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
  } else {
    const write = store.set;
    store.set = async (...args) => { await pause(...args); return write(...args); };
  }
  return held;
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
  const add = (app: CoreApp, id: string) => (app.rooms as CoreApp['rooms'] & { setFavorite?(id: string, favorite: boolean): Promise<void> }).setFavorite
    ? (app.rooms as CoreApp['rooms'] & { setFavorite(id: string, favorite: boolean): Promise<void> }).setFavorite(id, true) : app.settings.set('roomFavorites', [id]);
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

const actions = ['init', 'sync.all', 'sync.schedule', 'sync.officialGpa', 'check.vpn', 'check.jwxt',
  'clear.vpn', 'clear.jwxt', 'forget', 'login', 'verify', 'theme', 'subscribe', 'unsubscribe',
  'oa', 'watch', 'rooms', 'publish', 'reset', 'deliver', 'drop', 'release'] as const;
type Action = { op: typeof actions[number]; side: 0 | 1; arg: number };

async function model(atomic: boolean, sequence: Action[]) {
  const r = runtime(atomic, true, true);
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
  function begin(side: 0 | 1, app: CoreApp, operation: () => Promise<unknown>, delayed: boolean, complete?: (result: unknown) => void) {
    const { host, school } = instances[side];
    const { request } = host.http, emap = school.client.emap, notice = school.client.request;
    const held = Promise.withResolvers<void>();
    if (delayed) {
      host.http.request = async (...args) => { await held.promise; return request(...args); };
      school.client.emap = async <T>(...args: Parameters<typeof emap>) => { await held.promise; return emap<T>(...args); };
      school.client.request = async (...args) => { await held.promise; return notice(...args); };
    }
    const start = generation;
    const done = operation().then(result => {
      complete?.(result);
      if (start === generation) signal(side === 0 ? 1 : 0, changedEvent);
    }, error => {
      if (error instanceof assert.AssertionError || !(error instanceof Error) && typeof error?.message !== 'string') throw error;
    }).finally(() => {
      host.http.request = request;
      school.client.emap = emap;
      school.client.request = notice;
      if (delayed) pending.delete(side);
    });
    if (delayed) {
      pending.set(side, { finish: held.resolve, done });
      void done.catch(() => {});
    }
    return delayed ? turn() : done;
  }
  async function release(side: number) {
    const work = pending.get(side);
    work?.finish();
    await work?.done;
  }
  try {
    for (const { op, side, arg } of sequence) {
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
        }
      } else if (!pending.has(side)) {
        const run = (fn: () => Promise<unknown>, delayed = false, complete?: (result: unknown) => void) =>
          begin(side, app, fn, delayed && arg % 2 === 1, complete);
        switch (op) {
          case 'init': await run(() => app.init()); break;
          case 'sync.all': await run(() => app.sync.all(), true); break;
          case 'sync.schedule': await run(() => app.sync.module('schedule'), true); break;
          case 'sync.officialGpa': await run(() => app.sync.module('officialGpa'), true); break;
          case 'check.vpn': await run(() => app.sessions!.check('vpn'), true); break;
          case 'check.jwxt': await run(() => app.sessions!.check('jwxt'), true); break;
          case 'clear.vpn': await run(() => app.sessions!.clear('vpn'), false, () => { vpnAllowed = false; }); break;
          case 'clear.jwxt': await run(() => app.sessions!.clear('jwxt')); break;
          case 'forget': await run(() => app.auth.forgetAccount('student'), false, () => { forget++; credentialsAllowed = false; }); break;
          case 'login': {
            await run(async () => { await app.auth.start('student', 'good', true); await app.auth.sendCode(); });
            break;
          }
          case 'verify': {
            const start = generation, revision = forget;
            await run(() => app.auth.verify('123456'), true, result => {
              if ((result as { step: string }).step === 'success') {
                assert.equal(start, generation, 'I1 reset 之后完成旧登录');
                assert.equal(revision, forget, 'I1 forget 之后完成旧登录');
                if (!accountAllowed) popupStart = r.popups.length;
                credentialsAllowed = accountAllowed = true;
              }
            });
            break;
          }
          case 'theme': {
            const theme = arg % 2 ? 'dark' : 'light';
            await run(() => app.settings.set('theme', theme), false, () => { expectedTheme = theme; });
            break;
          }
          case 'subscribe': await run(() => app.notices.subscribe('奖学金')); break;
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
          case 'rooms': await run(() => app.rooms.query({ date: '2026-09-07', campusId: '01', periods: [1, 2] }), true); break;
          case 'publish': await run(async () => {
            await app.init();
            await app.widgets.publish();
            const last = r.disk.record.widgets.at(-1);
            if (last?.termStart) {
              const profile = r.archive()?.active;
              assert.equal(last.termStart, profile?.termStarts[profile.term] ?? profile?.schoolCalendar?.termStart, 'I5 小组件日期未经提交');
            }
          }); break;
        }
      }
      check();
    }
    await release(0);
    await release(1);
    check();
  } finally {
    for (const work of pending.values()) work.finish();
    await Promise.allSettled([...pending.values()].map(work => work.done));
  }
}

for (const atomic of [true, false]) {
  test('多实例模型 · ' + (atomic ? 'CAS' : '普通写入'), async t => {
    const seed = REPORT_SEED + Number(atomic);
    const numRuns = Number(process.env.SUPERJLU_MODEL_RUNS ?? 120);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const start = performance.now();
    const operation = fc.record({
      op: fc.constantFrom(...actions), side: fc.constantFrom(0 as const, 1 as const), arg: fc.integer({ min: 0, max: 7 }),
    });
    await fc.assert(fc.asyncProperty(fc.array(operation, { minLength: 1, maxLength: 18 }), async commands => {
      let complete = false;
      const run = model(atomic, commands).finally(() => { complete = true; });
      void run.catch(() => {});
      while (!complete) { t.mock.timers.tick(64); await turn(); }
      await run;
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
