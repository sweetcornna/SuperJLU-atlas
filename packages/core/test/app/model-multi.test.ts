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
const injectedFailure = () => Object.assign(new Error('模拟磁盘写入失败'), { code: 'io' as const, injected: true });
const isInjected = (error: unknown) => !!(error as { injected?: boolean } | null)?.injected;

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
    // 'fail' 步骤布置的写入失败：下一次 core_state 写入在宿主执行前抛出 io 错误。
    const failure = { armed: false, fired: () => {} };
    const fail = (name: string) => {
      if (name !== 'core_state' || !failure.armed) return;
      failure.armed = false;
      failure.fired();
      throw injectedFailure();
    };
    host.store = { ...disk.host.store };
    if (atomic) {
      host.info = disk.host.info;
      const compare = host.store.compareAndSet!;
      host.store.compareAndSet = async (name, expected, value) => {
        fail(name);
        const before = archive(), written = await compare(name, expected, value);
        if (name === 'core_state') onCommit?.(instanceId, before, written === null ? null : value as StateArchive);
        return written;
      };
    } else {
      const write = host.store.set;
      host.store.set = async (name, value) => {
        fail(name);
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
      // 检查旧 WebVPN 会话（Cookie vpn=…）时学校续发 Cookie；登录流程与新会话的请求交给夹具服务器。
      const cookie = req.headers.find(([name]) => name.toLowerCase() === 'cookie')?.[1] ?? '';
      if (new URL(req.url).hostname === 'vpn.jlu.edu.cn' && /(?:^|;\s*)vpn=/.test(cookie)) {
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
      const body = new URL(url).pathname.includes('getInformation.action') ? '<div class="content_font">测试正文</div>' :
        '<tr><td><a class="font14" href="PortalInformation!getInformation.action?id=' + article +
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
    return { ...local, school, failure, app: createSuperJLU(host, { now, client: school.client }) };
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
  // 加载更多从第 2 页接着翻（翻页位置没被 B 的写入冲掉）。这里的模拟 OA 每页都是同一条通知：第 2 页全是已缓存条目，
  // R13-UI2 起加载更多在本次接着往后翻，到第 3 页遇到本次已读过的重复页停下
  assert.deepEqual(pages, ['1', '2', '3']);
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
  assert.deepEqual(JSON.parse(JSON.stringify(after.auth)), before.auth);
  assert.deepEqual(after.inactive, before.inactive);
  assert.equal(after.active.prefs.theme, 'dark');
});

r7('C7-1 后续登录', 'A 登录记密后回执挂起 → B 登录第三个账号 → 取消 A', async () => {
  const r = runtime(true, false, true, undefined, ['student', 'second', 'third']);
  r.remote.requireSecondFactor = false;
  await r.a.app.init();
  const receipt = gate(), compare = r.a.host.store.compareAndSet!;
  r.a.host.store.compareAndSet = async (...args) => {
    const result = await compare(...args);
    if ((args[2] as StateArchive).active.account?.username === 'second') await receipt.hold();
    return result;
  };
  const login = r.a.app.auth.start('second', 'good', true);
  await receipt.entered;
  assert.equal((await r.b.app.auth.start('third', 'good', true)).step, 'success');
  r.a.app.auth.cancel();
  receipt.release();
  assert.equal((await login).step, 'idle');
  const after = r.archive()!;
  assert.equal(after.active.account?.username, 'third');
  assert.equal(after.auth?.session.owner, 'third');
  assert.deepEqual(after.auth?.credentials?.accounts?.map(entry => entry.username), ['third', 'student']);
  assert.deepEqual(after.inactive.map(([owner]) => owner), ['student']);
});

r7('C7-3 / L7-1', 'A 检查 VPN → 响应挂起 → B 同账号 VPN 登录（记住/不记住密码） → A 收响应', async () => {
  // 不记住密码时凭据修订不变，只有会话分段修订能区分新旧会话。
  for (const remember of [true, false]) {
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
    assert.equal((await r.b.app.vpn.start('student', 'good', remember)).step, 'success');
    const vpn = r.archive()?.auth?.session.vpn;
    assert.ok(vpn?.cookies.some(cookie => cookie.value === 'ok'));
    response.release();
    await checked;
    assert.deepEqual(r.archive()?.auth?.session.vpn, vpn, 'remember=' + remember);
  }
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

r7('C7-7 代次缺省', 'A 主题写入失败 → 另一实例写入不带代次的档案 → 再写入代次 0 → A 收藏 → A 暂停', async () => {
  // 代次缺省与 0 是同一代（sameProfile 等处都按 ?? 0 比较），不能当成清盘把 A 的重试队列清空。
  const r = runtime(false, false, true);
  await r.a.app.init();
  const write = async (generation: number | undefined, gpaRule: 'auto' | 'reported') => {
    const before = r.archive()!, { storageGeneration: _, ...rest } = before;
    await r.disk.host.store.set('core_state', { ...rest, ...generation !== undefined && { storageGeneration: generation },
      rev: (before.rev ?? 0) + 1, writeId: 'other:' + gpaRule, parentWriteId: before.writeId,
      active: { ...before.active, prefs: { ...before.active.prefs, gpaRule } } });
  };
  await write(0, 'auto');
  await r.a.app.rooms.setFavorite!('B', true);
  await write(undefined, 'reported');
  r.a.failure.armed = true;
  await assert.rejects(r.a.app.settings.set('theme', 'dark'), /模拟磁盘写入失败/);
  await write(0, 'auto');
  await r.a.app.rooms.setFavorite!('A', true);
  assert.notEqual(r.a.app.state.get().persistence.state, 'saved', '主题仍在重试队列里');
  r.a.emit({ type: 'pause' });
  for (let i = 0; i < 8; i++) await turn();
  assert.equal(r.archive()?.active.prefs.theme, 'dark');
  assert.equal(r.a.app.state.get().persistence.state, 'saved');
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

r7('C7-7 重试键', '单实例：写盘失败的撤销 / 导入在暂停时不得盖掉之后成功的修改', async () => {
  const r = runtime(true, false, true);
  await r.a.app.sync.module('schedule');
  const original = r.a.app.state.get().slots[0]!;
  await r.a.app.schedule.overlay({ op: 'edit', id: original.id, patch: { name: '第一次修改' } });
  r.a.failure.armed = true;
  await assert.rejects(r.a.app.schedule.overlay({ op: 'undo' }), /模拟磁盘写入失败/);
  await r.a.app.schedule.overlay({ op: 'edit', id: r.a.app.state.get().slots[0]!.id, patch: { name: '第二次修改' } });
  r.a.failure.armed = true;
  await assert.rejects(r.a.app.grades.importFile('a.csv', csv(80)), /模拟磁盘写入失败/);
  await r.a.app.grades.useSource('school');
  r.a.emit({ type: 'pause' });
  for (let i = 0; i < 8; i++) await turn();
  assert.equal(r.archive()?.active.gradeSource ?? 'school', 'school', '失败的导入不得在用户改回教务成绩后重放');
  assert.equal(r.a.app.state.get().slots[0]?.name, '第二次修改', '失败的撤销不得撤掉之后的修改');
});

r7('C7-7 学期批次', '全同步的学期批次写盘失败 → 单独重新同步课表（课名已变）成功 → 暂停：旧批次不得盖掉新课表', async () => {
  const { host, emit } = makeHost(), school = makeSchool();
  const app = createSuperJLU(host, { now, client: school.client });
  await app.init();
  const set = host.store.set;
  let failed = false;
  host.store.set = async (name, value) => {
    const synced = (value as StateArchive | undefined)?.active?.termSyncedAt ?? {};
    if (name === 'core_state' && !failed && 'exams' in synced) { failed = true; throw new Error('模拟磁盘写入失败'); }
    return set(name, value);
  };
  await app.sync.all().catch(() => {});
  assert.ok(failed, '学期批次的写入应失败一次');
  school.responses.cxxszhxqkb![0]!.KCM = '新课名';
  await app.sync.module('schedule');
  assert.equal(app.state.get().slots[0]?.name, '新课名');
  emit({ type: 'pause' });
  for (let i = 0; i < 8; i++) await turn();
  assert.equal(app.state.get().slots[0]?.name, '新课名', '暂停重放的旧学期批次盖掉了之后同步的课表');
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

r7('S8 连续冲突', '宿主一直以 conflict 拒绝发布 → 重读重发三次后报内部错误；拒绝一次 → 重发后成功', async () => {
  const r = runtime(true, false, true);
  const { publish } = r.a.host.widget;
  let rejected = 0;
  r.a.host.widget.publish = async () => { rejected++; throw { code: 'conflict', message: '快照依据的修订已失效' }; };
  await r.a.app.sync.module('calendar');
  await r.a.app.widgets.publish().catch(() => {});
  rejected = 0;
  await assert.rejects(r.a.app.widgets.publish(), (error: { code?: string }) => error.code === 'internal');
  assert.equal(rejected, 3);
  let once = true;
  r.a.host.widget.publish = async (snapshot, basis) => {
    if (once) { once = false; throw { code: 'conflict', message: '快照依据的修订已失效' }; }
    return publish(snapshot, basis);
  };
  await r.a.app.widgets.publish();
  assert.equal(once, false);
  assert.equal(r.disk.bases.at(-1)?.basis, (await r.disk.host.store.getVersioned!('core_state')).rev);
});

const active = (keys: string[]) => keys.map(key => 'active.' + key);
const termKeys = ['term', 'termStarts', 'termSyncedAt', 'schoolCalendar', 'schoolSlots', 'adjustments', 'exams', 'examTerm', 'history', 'overlay', 'edited'];
const noticeKeys = ['active.notices', ...active(['noticeMeta.details', 'noticeMeta.oaMembership', 'noticeMeta.oaChannelById',
  'noticeMeta.oaNames', 'noticeMeta.pins_verified', 'noticeMeta.oaPages'])];
// 同账号登录只替换所走路由的分段、统一认证分段与凭据；换号时整份会话随档案切换（checkCommit 的 switched）。
const loginKeys = (route: 'direct' | 'webvpn') => ['active.account', 'active.prefs.route', 'active.prefs.cohort',
  'auth.session.' + route, 'auth.session.cas', 'auth.session.owner', 'auth.session.route', 'auth.session.siteChecks.cas',
  ...(route === 'webvpn' ? ['auth.session.vpn', 'auth.session.siteChecks.vpn'] : []),
  'auth.credentials', 'legacySessionHandled', 'loginCommit', 'sessionRevisions', 'credentialRevisions.student'];
const migrationKeys = active(['term', 'schoolCalendar', 'termStarts', 'migration', 'account']);
const setters = (key: string) => ['active.prefs.' + key, 'active.edited'];
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
type Effect = { paths: string[]; check?(before: StateArchive | undefined, after: StateArchive, action: Action): void };
const only = (...paths: string[]): Effect => ({ paths });
function unchangedSync(before: StateArchive | undefined, after: StateArchive, own: string[], label: string) {
  const previous = before?.active.sync ?? blankSaved().sync;
  for (const key of Object.keys(after.active.sync) as (keyof typeof previous)[]) {
    if (!own.includes(key)) assert.ok(same(after.active.sync[key], previous[key]), label + '改变了 ' + key + ' 的同步状态');
  }
}
function fallbackConsistent(after: StateArchive) {
  const { officialGpa, schoolGrades } = after.active;
  const grades = schoolGrades.filter(grade => grade.credit > 0 && grade.reportedPoint !== null);
  const credits = grades.reduce((sum, grade) => sum + grade.credit, 0);
  if (officialGpa?.source !== 'grades_jw_point' || !credits) return;
  assert.equal(officialGpa.items[0]?.value, (grades.reduce((sum, grade) => sum + grade.credit * grade.reportedPoint!, 0) / credits).toFixed(3),
    'C7-4 回退绩点须由同一份档案里的成绩算出');
}
function sessionMarks(before: StateArchive | undefined, after: StateArchive) {
  const a = before?.auth?.session, b = after.auth?.session;
  assert.equal(b?.owner, a?.owner, '会话检查不能换号');
  for (const part of ['direct', 'webvpn', 'cas', 'vpn'] as const) {
    if (same(a?.[part], b?.[part])) continue;
    const next = b?.[part];
    assert.ok(next && next.username === (a?.[part]?.username ?? next.username), '会话检查只能标记或续期已有分段 ' + part);
    const expired = next.state === 'expired' && same(next.cookies, a?.[part]?.cookies ?? []);
    assert.ok(expired || next.state === 'ok' && part !== 'vpn', '会话检查只能标记过期或续期 ' + part);
  }
}
const effects = {
  init: only(...migrationKeys, 'migrationOwner', 'auxiliary.gpa_endpoint', 'legacySessionHandled'),
  'sync.all': only(...active([...termKeys, 'sync', 'schoolGrades', 'periods', 'officialGpa', 'plan', 'completion',
    'account', 'prefs.cohort']), ...noticeKeys, 'auxiliary.gpa_endpoint'),
  'sync.schedule': { paths: active([...termKeys, 'sync.schedule', 'sync.calendar', 'sync.adjustments', 'sync.exams']), check(before, after) {
    if ((before?.active.term ?? '') !== after.active.term) return; // 换学期会按学期重置各学期模块状态
    unchangedSync(before, after, ['schedule'], '单项课表同步');
    for (const key of ['schoolCalendar', 'adjustments', 'exams'] as const) {
      assert.ok(same(after.active[key], before?.active[key] ?? blankSaved()[key]), '单项课表同步改变了 ' + key);
    }
  } },
  'sync.grades': { paths: ['active.sync.grades', 'active.schoolGrades', 'active.officialGpa', 'active.account', 'active.prefs.cohort'],
    check(before, after) { unchangedSync(before, after, ['grades'], '单项成绩同步'); fallbackConsistent(after); } },
  'sync.officialGpa': { paths: ['active.sync.officialGpa', 'active.officialGpa', 'active.account', 'active.prefs.cohort', 'auxiliary.gpa_endpoint'],
    check(before, after) { unchangedSync(before, after, ['officialGpa'], '单项官方绩点同步'); fallbackConsistent(after); } },
  'check.vpn': only('auth.session.vpn', 'auth.session.siteChecks.vpn', 'sessionRevisions.vpn'),
  'check.jwxt': { paths: ['auth.session.direct', 'auth.session.webvpn', 'auth.session.cas', 'auth.session.vpn', 'sessionRevisions'], check: sessionMarks },
  'clear.vpn': { paths: ['auth.session.vpn', 'auth.session.webvpn', 'auth.session.direct.cookies', 'auth.session.siteChecks.vpn', 'sessionClearRevisions.vpn', 'sessionRevisions'], check(before, after) {
    const direct = before?.auth?.session.direct;
    assert.deepEqual(after.auth?.session.direct, direct && { ...direct, cookies: direct.cookies.filter(cookie => cookie.domain !== 'vpn.jlu.edu.cn') });
    assert.equal(after.auth?.session.vpn, undefined);
  } },
  'clear.jwxt': only('auth.session.direct', 'auth.session.webvpn', 'auth.session.siteChecks.jwxt', 'sessionClearRevisions.jwxt', 'sessionRevisions.direct', 'sessionRevisions.webvpn'),
  'check.auth': { paths: ['auth.session.direct', 'auth.session.webvpn', 'auth.session.cas', 'auth.session.vpn', 'sessionRevisions'], check: sessionMarks },
  forget: { paths: ['auth.credentials', 'credentialRevisions.student', 'forgotten'], check(_before, after) {
    assert.ok(!after.auth?.credentials?.accounts?.some(entry => entry.username === 'student'), 'I1 忘记账号后仍保存密码');
  } },
  login: only(...loginKeys('direct')),
  verify: only(...loginKeys('direct')),
  vpn: only(...loginKeys('webvpn')),
  logout: only('auth.session', 'active.account', 'active.prefs.route', 'active.prefs.cohort', 'legacySessionHandled', 'loginCommit',
    'sessionRevisions', 'sessionClearRevisions'),
  theme: { paths: setters('theme'), check(_before, after, action) {
    assert.equal(after.active.prefs.theme, action.arg % 2 ? 'dark' : 'light', 'I2 主题意图');
  } },
  gpa: { paths: setters('gpaRule'), check(_before, after, action) {
    assert.equal(after.active.prefs.gpaRule, action.arg % 2 ? 'reported' : 'auto', 'I2 绩点规则意图');
  } },
  route: { paths: [...setters('route'), 'auth.session.route'], check(_before, after, action) {
    const route = action.arg % 2 ? 'webvpn' : 'direct';
    assert.equal(after.active.prefs.route, route, 'I2 连接方式意图');
    assert.equal(after.auth?.session.route ?? route, route, '会话路由须随连接方式');
  } },
  favorite: { paths: setters('roomFavorites'), check(before, after, action) {
    const id = String(action.arg >> 1), wanted = new Set(before?.active.prefs.roomFavorites ?? []);
    if (action.arg % 2) wanted.add(id); else wanted.delete(id);
    assert.deepEqual(after.active.prefs.roomFavorites, [...wanted], 'I2 楼宇收藏意图');
  } },
  'term-start': { paths: ['active.termStarts'], check(before, after, action) {
    const prior = before?.active.termStarts ?? {};
    const changed = Object.keys(after.active.termStarts).filter(term => !same(after.active.termStarts[term], prior[term]));
    assert.ok(changed.length <= 1, '开学日只改一个学期');
    if (changed.length) assert.equal(after.active.termStarts[changed[0]!], action.arg % 2 ? '2026-09-14' : '2026-09-07', 'I2 开学日意图');
  } },
  overlay: { paths: ['active.overlay', 'active.overlayUndo', 'active.edited'], check(before, after) {
    const prior = before?.active.overlay ?? blankSaved().overlay;
    const grown = Object.keys(after.active.overlay.terms).filter(term => (after.active.overlay.terms[term]?.length ?? 0) !== (prior.terms[term]?.length ?? 0));
    assert.equal(grown.length, 1, '添加课程只改一个学期的课表修改');
    assert.equal(after.active.overlay.terms[grown[0]!]!.length, (prior.terms[grown[0]!]?.length ?? 0) + 1, '添加课程恰好多一条修改');
    assert.ok(same(after.active.overlayUndo?.before, prior), '撤销快照须是写入前的课表修改');
  } },
  'overlay-import': only('active.overlay', 'active.overlayUndo', 'active.edited'),
  'grades-import': { paths: ['active.imported', 'active.gradeSource'], check(_before, after, action) {
    assert.equal(after.active.imported?.grades[0]?.score, 90 + action.arg);
    assert.equal(after.active.imported?.name, 'model-' + action.arg + '.csv');
    assert.equal(after.active.gradeSource, 'import');
  } },
  'grades-source': { paths: ['active.gradeSource'], check(_before, after) { assert.equal(after.active.gradeSource, 'school'); } },
  'scheme-save': { paths: ['active.schemes'], check(before, after) {
    assert.equal(after.active.schemes.filter(scheme => scheme.name === '模型').length, 1, '同名方案只保留一条');
    assert.deepEqual(after.active.schemes.filter(scheme => scheme.name !== '模型'), (before?.active.schemes ?? []).filter(scheme => scheme.name !== '模型'));
  } },
  'scheme-delete': { paths: ['active.schemes', 'active.edited', 'active.prefs.defaultScheme'], check(before, after, action) {
    assert.deepEqual(after.active.schemes, (before?.active.schemes ?? []).filter(scheme => scheme.id !== action.schemeId), '只删除指定方案');
  } },
  subscribe: { paths: ['active.subscriptions', 'active.noticeMeta.nextSubscription'], check(before, after) {
    assert.ok(after.active.subscriptions.length <= (before?.active.subscriptions.length ?? 0) + 1, '订阅一次最多新增一条规则');
    assert.ok(after.active.subscriptions.some(rule => (rule.keywords ?? [rule.keyword]).includes('奖学金')), '订阅规则须落盘');
  } },
  unsubscribe: { paths: ['active.subscriptions', 'active.edited', 'active.notices'], check(before, after, action) {
    assert.deepEqual(after.active.subscriptions, (before?.active.subscriptions ?? []).filter(rule => rule.id !== action.subscriptionId));
    assert.deepEqual(after.active.notices, (before?.active.notices ?? []).map(item => ({ ...item, matched: item.matched.filter(id => id !== action.subscriptionId) })));
  } },
  read: { paths: ['active.notices'], check(before, after) {
    assert.deepEqual(after.active.notices, before?.active.notices.map(item => item.id === '2000' ? { ...item, read: true } : item));
  } },
  oa: only(...noticeKeys),
  // R13-UI3：手动刷新把结果写进当前档案的通知同步状态
  refresh: only(...noticeKeys, 'active.sync.notices'),
  detail: only('active.notices', 'active.noticeMeta.details'),
  watch: only(...noticeKeys, 'active.noticeMeta.seen', 'active.noticeMeta.claimed', 'active.noticeMeta.matches'),
  rooms: only('auxiliary.rooms_meta'),
  'rooms-meta': only('auxiliary.rooms_meta'),
  'rooms-search': only('auxiliary.rooms_meta'),
  'rooms-day': only('auxiliary.rooms_meta'),
  dismiss: { paths: ['storageReset', 'storageResetAcknowledged'], check(_before, after) {
    assert.equal(after.storageReset, undefined);
    assert.equal(after.storageResetAcknowledged, true);
  } },
  'update-off': { paths: [...setters('updateChannel'), 'active.updateCheckRevision'], check(before, after) {
    assert.equal(after.active.prefs.updateChannel, 'off');
    assert.notEqual(after.active.updateCheckRevision, before?.active.updateCheckRevision, '关闭更新检查须推进令牌');
  } },
  'update-check': only(),
  enter: only(),
  exit: only(),
  'academic-start': only(...active(['completion', 'plan', 'sync.completion', 'sync.plan', 'account', 'prefs.cohort'])),
  'academic-job': only(),
  'diagnostics': only(...noticeKeys, 'auxiliary.rooms_meta'),
  cli: only(...noticeKeys),
  mcp: only(),
  publish: only(),
  reset: only(),
  deliver: only(),
  drop: only(),
  release: only(),
  cancel: only(),
  // 暂停时重试先前写入失败的操作：允许的字段为这些操作各自的字段（Action.retries）。
  pause: only(),
  fail: only(),
} satisfies Record<string, Effect>;
const actions = Object.keys(effects) as (keyof typeof effects)[];
type Op = keyof typeof effects;
type Boundary = 'read' | 'read-reply' | 'write' | 'write-reply' | 'network';
type Contender = 'theme' | 'favorite' | 'gpa';
type Action = { op: Op; side: 0 | 1; arg: number; boundary?: Boundary | null; competitor?: { op: Contender; arg: number } | null;
  // 以下为单次运行的簿记，model() 入口会复制动作，缩减重放时不会带入上一次运行的值。
  vpnChecked?: NonNullable<StateArchive['auth']>['session']['vpn']; vpnRevision?: string; vpnReply?: 'refreshed' | 'school';
  subscriptionId?: string; schemeId?: string; cancelled?: boolean; injected?: boolean; retries?: Op[];
  loginStarted?: { generation: number; forget: number; hadArchive: boolean }; loginWritten?: boolean;
  // 登录（含之后的回滚）提交改动的字段及其提交前的值；被其他操作的提交改过的字段随即移出。
  login?: Map<string, unknown>; untracked?: boolean;
  // 会话检查发出请求时的会话分段与分段修订；提交只能落在仍是这些分段的位置（C7-3 及 jwxt 同类路径）。
  sessionChecked?: { session?: NonNullable<StateArchive['auth']>['session']; revisions?: StateArchive['sessionRevisions'] } };
// 学校同步得到的数据：暂停重放不得覆盖失败之后别的提交写入的这些字段（重放的是旧数据）。
const fetchedPaths = active(['schoolGrades', 'officialGpa', 'schoolSlots', 'schoolCalendar', 'exams', 'adjustments', 'completion', 'plan',
  'periods', 'history']);
const loginOps: Op[] = ['login', 'verify', 'vpn'];
const intentOps: Op[] = ['theme', 'gpa', 'favorite', 'update-off'];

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


// 登录取消判据只比较业务字段；修订号、写入标识等簿记字段由产品自行推进。
const bookkeeping = ['rev', 'writeId', 'parentWriteId', 'loginCommit', 'sessionRevisions', 'credentialRevisions', 'storageGeneration',
  'sessionClearRevisions'];
const within = (key: string, path: string) => key === path || key.startsWith(path + '.');
const overlaps = (a: string, b: string) => within(a, b) || within(b, a);
function valueAt(value: unknown, path: string) {
  const found = path.split('.').reduce<unknown>((node, key) => node && typeof node === 'object' ? (node as Record<string, unknown>)[key] : undefined, value);
  // 首次写入会把旧格式档案的标志位补成默认值，这不是登录的改动。
  if (['legacyMigrationBlocked', 'legacySessionHandled', 'storageResetAcknowledged'].includes(path)) return !!found;
  return path === 'forgotten' ? found ?? [] : found ?? null;
}
const retryEffect = (action: Action): Effect => ({ paths: [...new Set((action.retries ?? []).flatMap(op => effects[op]?.paths ?? []))] });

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
  const effect: Effect = !action ? only() : action.op === 'pause' ? retryEffect(action) : effects[action.op];
  const switched = ['verify', 'login', 'vpn', 'logout'].includes(action?.op ?? '') &&
    previous.active.account?.username !== actual.active.account?.username;
  const permitted = [...maintenance, ...effect.paths, ...(switched ? ['active', 'inactive', 'auth'] : [])];
  for (const key of changes) assert.ok(permitted.some(path => within(key, path)),
    'I2 ' + (action?.op ?? 'event') + ' 修改了未声明字段 ' + key);
  const reset = !before && after.legacyMigrationBlocked && changes.every(key => maintenance.some(path => within(key, path)));
  // A host event handled while the operation is in flight (reset notice) commits maintenance fields only.
  const own = changes.some(key => !maintenance.some(path => within(key, path)));
  if (action && !startup && !reset && own) effect.check?.(before, after, action);
  if (action?.op === 'check.vpn' && before?.auth?.session.vpn && !same(before.auth.session.vpn, after.auth?.session.vpn)) {
    assert.deepEqual(before.auth.session.vpn, action.vpnChecked, 'C7-3 VPN 检查只能提交到实际发起检查的分段');
    assert.equal(before.sessionRevisions?.vpn, action.vpnRevision, 'C7-3 相同 Cookie 的新会话也是新的分段');
    const vpn = after.auth?.session.vpn;
    if (action.vpnReply === 'refreshed') {
      assert.equal(vpn?.state, 'ok');
      const expected = before.auth.session.vpn.cookies.filter(cookie => cookie.name !== 'vpn').map(cookie => [cookie.name, cookie.value]);
      assert.deepEqual(vpn?.cookies.map(cookie => [cookie.name, cookie.value]).sort(), [...expected, ['vpn', 'refreshed']].sort(),
        'C7-3 续期值须来自这次检查的回复');
    } else assert.ok(vpn?.state === 'expired' || vpn?.state === 'ok' && same(vpn.cookies, before.auth.session.vpn.cookies), 'VPN 检查只能标记状态');
  }
  if (action && ['check.vpn', 'check.jwxt', 'check.auth'].includes(action.op) && action.sessionChecked) {
    const { session, revisions } = action.sessionChecked;
    for (const part of ['direct', 'webvpn', 'cas', 'vpn'] as const) {
      if (same(before?.auth?.session[part], after.auth?.session[part])) continue;
      assert.ok(same(before?.auth?.session[part], session?.[part]) && before?.sessionRevisions?.[part] === revisions?.[part],
        'C7-3 ' + action.op + ' 的结果写到了检查之后换过的 ' + part + ' 分段');
    }
  }
  if (action && ['oa', 'refresh', 'watch', 'detail', 'cli', 'diagnostics'].includes(action.op)) {
    for (const notice of previous.active.notices.filter(item => item.read)) {
      assert.equal(actual.active.notices.find(item => item.id === notice.id)?.read, true, '刷新应保留已读');
    }
  }
}
type Coverage = { conflicts: Record<string, number>; competed: Record<string, number>; scripted: number; delivered: number; dropped: number;
  loggedIn: number; commits: number; failures: number; retried: number; cancelledLogins: number; intents: number };
const coverage = (): Coverage => ({ conflicts: {}, competed: {}, scripted: 0, delivered: 0, dropped: 0, loggedIn: 0, commits: 0,
  failures: 0, retried: 0, cancelledLogins: 0, intents: 0 });
function conflict(counts: Coverage, operation: string, competed = false) {
  counts.conflicts[operation] = (counts.conflicts[operation] ?? 0) + 1;
  if (competed) counts.competed[operation] = (counts.competed[operation] ?? 0) + 1;
}
const sampleSlot = { name: '个人课程', teacher: '', place: '', weeks: [1], weekday: 1, periods: [1, 2] } as const;
const overlay: OverlayOp = { op: 'add', slot: { ...sampleSlot, weeks: [1], periods: [1, 2] } };
const overlayBackup = JSON.stringify({ version: 2, terms: {
  '2025-2026-2': [{ id: 'model-backup', op: 'add', course: { name: '备份课程', weekday: 1, start: 1, end: 2, weeks: [1] } }],
} });
type Intent = { side: 0 | 1; key: string; value: unknown; read(archive: StateArchive | undefined): unknown };
function intentOf(action: Action): Intent | undefined {
  const prefs = (archive: StateArchive | undefined) => archive?.active.prefs;
  switch (action.op) {
    case 'theme': return { side: action.side, key: 'theme', value: action.arg % 2 ? 'dark' : 'light', read: a => prefs(a)?.theme };
    case 'gpa': return { side: action.side, key: 'gpaRule', value: action.arg % 2 ? 'reported' : 'auto', read: a => prefs(a)?.gpaRule };
    case 'update-off': return { side: action.side, key: 'updateChannel', value: 'off', read: a => prefs(a)?.updateChannel };
    case 'favorite': {
      const id = String(action.arg >> 1);
      return { side: action.side, key: 'roomFavorite:' + id, value: Boolean(action.arg % 2), read: a => !!prefs(a)?.roomFavorites.includes(id) };
    }
  }
  return undefined;
}

// 随机序列的初始档案：populated 先在实例 A 上刷 OA、订阅、保存方案（之后的通知、退订、删方案才有东西可写），
// corrupt 让磁盘带着未确认的重置提示（dismiss 才会写入）。
type Setup = { populated?: boolean; corrupt?: boolean };
const populate: Action[] = [{ op: 'oa', side: 0, arg: 0 }, { op: 'subscribe', side: 0, arg: 0 }, { op: 'scheme-save', side: 0, arg: 0 }];

async function model(atomic: boolean, commands: Action[], counts: Coverage, stratified = false, setup: Setup = {}) {
  // fast-check reuses generated values while shrinking: per-run bookkeeping must not leak into them.
  const sequence = [...setup.populated ? populate : [], ...commands].map(action => ({ ...action }));
  const inFlight: (Action | undefined)[] = [];
  let commitFailure: unknown;
  let intents: Intent[] = [];
  const failedOps = [new Set<Op>(), new Set<Op>()] as const;
  // 各实例自首次写入失败以来，自己之后的提交改过的字段（另一实例的新数据被重放覆盖属多实例交错，本轮不判）。
  const touched = [new Set<string>(), new Set<string>()] as const;
  const injectedCount = [0, 0];
  const logins = new Set<Action>();
  const r = runtime(atomic, true, true, (side, before, after) => {
    // 断言可能在产品吞掉错误的后台提交（暂停冲刷、自动发布）里触发：先记下，下一次 check() 再抛出。
    try { observeCommit(side, before, after); }
    catch (error) { commitFailure ??= error; throw error; }
  });
  function observeCommit(side: number, before: StateArchive | undefined, after: StateArchive | null) {
    const action = inFlight[side];
    if (process.env.SUPERJLU_MODEL_TRACE) console.log('commit', side, action?.op ?? 'event', after ? delta(before, after).join(',') : 'CONFLICT');
    if (!after) { conflict(counts, action?.op ?? 'event', !!action?.competitor); return; }
    counts.commits++;
    const paths = delta(before, after).filter(path => !bookkeeping.some(field => within(path, field)));
    if (action?.op === 'theme' || action?.op === 'pause' && action.retries?.includes('theme')) expectedTheme = after.active.prefs.theme as typeof expectedTheme;
    if (action?.op === 'forget' && before?.credentialRevisions?.student !== after.credentialRevisions?.student) {
      forget++;
      credentialsAllowed = false;
    }
    if (action?.op === 'clear.vpn') vpnAllowed = false;
    // 登录提交：这次登录首个改动会话或凭据的提交（不依赖产品的登录提交标识；同一操作里的清盘维护提交不算）。
    const signsIn = paths.some(path => within(path, 'auth.session') || within(path, 'auth.credentials'));
    if (action?.loginStarted && !action.loginWritten && signsIn) {
      const { generation: started, forget: revision, hadArchive } = action.loginStarted;
      if (atomic || hadArchive) assert.equal(started, generation, 'I1 reset 之后提交旧登录');
      assert.equal(revision, forget, 'I1 forget 之后提交旧登录');
      action.loginWritten = true;
      if (!accountAllowed) popupStart = r.popups.length;
      accountAllowed = true;
      if (after.auth?.credentials?.accounts?.some(c => c.username === 'student')) credentialsAllowed = true;
      if (action.op === 'vpn') vpnAllowed = true;
    }
    for (const s of [0, 1] as const) {
      if (s === side && action?.op === 'pause') {
        const stale = paths.filter(path => fetchedPaths.some(field => within(path, field)) && [...touched[s]].some(key => overlaps(key, path)));
        assert.deepEqual(stale, [], 'C7-7 实例 ' + side + ' 暂停重放覆盖了失败之后写入的数据');
      } else if (s === side && failedOps[s].size) for (const path of paths) touched[s].add(path);
    }
    for (const login of logins) {
      if (login === action || !login.login) continue;
      for (const path of [...login.login.keys()]) if (paths.some(key => overlaps(key, path))) login.login.delete(path);
    }
    if (action && loginOps.includes(action.op) && (action.login || signsIn)) {
      // 清盘后的首个提交没有可还原的旧档案，这次登录不做字段比对。
      if (!action.login) { action.login = new Map(); action.untracked = !before; logins.add(action); }
      if (!action.untracked) {
        for (const path of paths) if (![...action.login.keys()].some(key => overlaps(key, path))) action.login.set(path, valueAt(before, path));
      }
    }
    // 重试意图：同侧同键的成功提交取代旧意图；任何提交把该键改成别的值也使意图作废（之后不再断言）。
    const own = action && intentOf(action);
    if (before?.active.account?.username !== after.active.account?.username) intents = [];
    intents = intents.filter(intent => !(own && own.side === intent.side && own.key === intent.key) &&
      same(intent.read(before), intent.read(after)));
    checkCommit(before, after, action);
  }
  const instances = [r.a, r.b] as const;
  for (const side of [0, 1] as const) instances[side].failure.fired = () => {
    const running = inFlight[side];
    counts.failures++;
    injectedCount[side]++;
    failedOps[side].add(running?.op === 'pause' ? 'pause' : running?.op ?? ('event' as Op));
    if (!running) return;
    running.injected = true;
    if (running.op === 'pause') for (const op of running.retries ?? []) failedOps[side].add(op);
    const intent = intentOf(running);
    if (!intent) return;
    counts.intents++;
    intents = [...intents.filter(item => !(item.side === side && item.key === intent.key)), intent];
  };
  const events: { side: 0 | 1; event: HostEvent }[] = [];
  let generation = 0, forget = 0, credentialsAllowed = true, vpnAllowed = true, accountAllowed = true;
  let popupStart = 0;
  let expectedTheme: 'light' | 'dark' | undefined;
  let published = false;
  const memberships = new Map<string | null, Set<string>>();
  const pending = new Map<number, { boundary?: Boundary | null; finish: () => void; done: Promise<void> }>();
  const updateCancelled = new Set<number>();
  const legacy = { async list() { return ['data/calendar.json']; },
    async read() { return Buffer.from('{"term":"2026-2027-1","first_monday":"2026-09-07"}').toString('base64'); } };
  r.a.host.legacy = legacy;
  const target = stratified ? sequence.find(action => action.competitor) : undefined;
  if (target?.op === 'init') {
    instances[target.side].host.legacy = legacy;
    instances[target.side === 0 ? 1 : 0].host.legacy = undefined;
  }
  if (target?.op === 'dismiss' || setup.corrupt) r.disk.values.set('core_state', { ...r.archive(), storageReset: { reason: 'corrupt' } });
  function rolledBack(login: Action) {
    counts.cancelledLogins++;
    const archive = r.archive();
    for (const [path, value] of login.login ?? []) {
      assert.deepEqual(valueAt(archive, path), value, 'C7-1 取消的登录仍留在磁盘上: ' + path);
    }
  }
  function check() {
    if (commitFailure) throw commitFailure;
    const archive = r.archive();
    assert.ok(credentialsAllowed || !archive?.auth?.credentials?.accounts.some(c => c.username === 'student'), 'I1 凭据回写');
    assert.ok(vpnAllowed || !archive?.auth?.session.vpn?.cookies.length, 'I1 WebVPN 会话回写');
    if (!accountAllowed) assert.ok(![archive?.active, ...archive?.inactive.map(([, value]) => value) ?? []]
      .some(profile => profile?.account?.username === 'student'), 'I1 重置档案回写');
    if (atomic && expectedTheme) assert.equal(archive?.active.prefs.theme, expectedTheme, 'I2 已保存偏好丢失');
    // C7-7：报告"已保存"时，这一侧所有尚未作废的失败意图都必须已在磁盘上。
    for (const side of [0, 1] as const) {
      const state = instances[side].app.state.get();
      if (state.demo || state.persistence.state !== 'saved') continue;
      for (const intent of intents.filter(item => item.side === side)) {
        assert.deepEqual(intent.read(archive), intent.value, 'C7-7 实例 ' + side + ' 报告已保存，但失败的 ' + intent.key + ' 改动未落盘');
      }
    }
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
    let competing = false, pendingReads = 0;
    async function compete() {
      const contender = action.competitor;
      if (!contender || competing) return;
      competing = true;
      const other = side === 0 ? 1 : 0;
      if (inFlight[other] || pending.has(other)) return;
      const peer: Action = { ...contender, side: other };
      if (atomic) {
        inFlight[other] = peer;
        const app = instances[other].app;
        try {
          if (peer.op === 'theme') await app.settings.set('theme', peer.arg % 2 ? 'dark' : 'light');
          else if (peer.op === 'gpa') await app.settings.set('gpaRule', peer.arg % 2 ? 'reported' : 'auto');
          else await app.rooms.setFavorite!(String(peer.arg >> 1), Boolean(peer.arg % 2));
        } catch (error) {
          if (!isInjected(error) && !/^请退出演示模式后/.test((error as Error).message)) throw error;
        } finally { inFlight[other] = undefined; }
      } else {
        // The other process has its own plain writer queue. Run its durable commit between the two reads.
        const before = r.archive();
        if (!before) return;
        const { prefs } = before.active;
        const favorite = String(peer.arg >> 1);
        const key = peer.op === 'theme' ? 'theme' : peer.op === 'gpa' ? 'gpaRule' : 'roomFavorites';
        const after = { ...before, rev: (before.rev ?? 0) + 1, parentWriteId: before.writeId, writeId: 'peer:' + peer.arg,
          active: { ...before.active, edited: [...new Set([...before.active.edited ?? [], key])], prefs: { ...prefs,
            ...(peer.op === 'theme' ? { theme: peer.arg % 2 ? 'dark' as const : 'light' as const } :
              peer.op === 'gpa' ? { gpaRule: peer.arg % 2 ? 'reported' as const : 'auto' as const } : {
                roomFavorites: peer.arg % 2 ? [...new Set([...prefs.roomFavorites, favorite])] : prefs.roomFavorites.filter(id => id !== favorite),
              }),
          } } };
        await r.disk.host.store.set('core_state', after);
        for (const login of logins) for (const path of [...login.login?.keys() ?? []]) {
          if (delta(before, after).some(key => overlaps(key, path))) login.login!.delete(path);
        }
        intents = intents.filter(intent => same(intent.read(before), intent.read(after)));
        checkCommit(before, after, peer);
        conflict(counts, action.op, true);
      }
    }
    async function step(at: Boundary) {
      if (at !== boundary || paused) return;
      paused = true;
      await held.promise;
    }
    async function read<T>(name: string, run: () => Promise<T>) {
      if (!atomic && action.competitor && inFlight[side] === action && name === 'core_state' && instances[side].app.state.get().persistence.state === 'pending' &&
          ++pendingReads === 2) await compete();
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
    store.compareAndSet = (name, rev, value) => write(name, async () => {
      if (name === 'core_state' && inFlight[side] === action) await compete();
      return compareAndSet!(name, rev, value);
    });
    const network = async <T>(result: Promise<T>) => {
      const reply = await result;
      await step('network');
      return reply;
    };
    host.http.request = (...args) => {
      if (['check.vpn', 'check.jwxt', 'check.auth'].includes(action.op)) {
        action.sessionChecked = { session: r.archive()?.auth?.session, revisions: r.archive()?.sessionRevisions };
      }
      if (action.op === 'check.vpn') {
        action.vpnChecked = r.archive()?.auth?.session.vpn;
        action.vpnRevision = r.archive()?.sessionRevisions?.vpn;
        const [req] = args, cookie = req.headers.find(([name]) => name.toLowerCase() === 'cookie')?.[1] ?? '';
        action.vpnReply = new URL(req.url).hostname === 'vpn.jlu.edu.cn' && /(?:^|;\s*)vpn=/.test(cookie) ? 'refreshed' : 'school';
      }
      return network(request(...args));
    };
    school.client.emap = <T>(...args: Parameters<typeof emap>) => network(emap<T>(...args));
    school.client.request = (...args) => network(notice(...args));
    const start = generation, injectedBefore = injectedCount[side]!;
    inFlight[side] = { ...action, op: 'init' };
    const done = (async () => {
      if (action.op !== 'init') await instances[side].app.init();
      inFlight[side] = action;
      return operation();
    })().then(result => {
      complete?.(result);
      if (start === generation) signal(side === 0 ? 1 : 0, changedEvent);
    }, error => {
      if (!atomic && error instanceof StorageConflict) { if (!competing) conflict(counts, action.op); return; }
      // 注入的错误对象只可能来自 'fail' 步骤（首启写盘失败后这一实例的 init 会一直返回同一错误）；
      // 其他"改动尚未保存"类错误只在这一侧确实注入过失败时才算预期。
      const injected = isInjected(error) || injectedCount[side]! > injectedBefore && error instanceof Error && /^改动尚未保存/.test(error.message);
      const expected = error === staleWrite || error instanceof SessionExpiredError || error instanceof NetworkError || injected ||
        error instanceof ParseError && ['detail', 'rooms', 'rooms-day', 'rooms-search', 'rooms-meta', 'diagnostics'].includes(action.op) ||
        error instanceof Error && /^(请退出演示模式后|档案已重置，请重新|账号或模式已变更)/.test(error.message);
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
      else if (op === 'fail') instances[side].failure.armed = true;
      else if (op === 'cancel') {
        const running = inFlight[side];
        if (running && (arg % 2 ? ['login', 'verify'].includes(running.op) : running.op === 'vpn')) running.cancelled = true;
        if (arg % 2) app.auth.cancel(); else app.vpn.cancel();
      } else if (op === 'update-off' && inFlight[side]?.op === 'update-check' && pending.get(side)?.boundary === 'network' && (atomic || pending.size === 1)) {
        // 普通写入时另一实例挂着写入会让这次关闭排在它后面，模型不能在这里同步等待（否则死锁），按一般操作处理。
        const checking = inFlight[side];
        inFlight[side] = action;
        // 关闭写盘失败时关闭状态尚未持久化，在途检查按已持久化的状态返回（C7-11 只认已持久化的关闭）。
        const off = await app.settings.set('updateChannel', 'off').then(() => true, error => { if (!isInjected(error)) throw error; return false; });
        if (off) updateCancelled.add(side);
        inFlight[side] = checking;
      } else if (op === 'pause' && !pending.has(side) && !inFlight[side]) {
        // 暂停时写入器重试先前失败的改动；这些提交只能改动失败操作各自声明的字段。
        const retry: Action = { ...action, retries: [...failedOps[side]] };
        const waiting = intents.some(intent => intent.side === side);
        inFlight[side] = retry;
        instances[side].emit({ type: 'pause' });
        for (let i = 0; i < 16 || i < 96 && failedOps[side].size && app.state.get().persistence.state !== 'saved'; i++) await turn();
        if (inFlight[side] === retry) inFlight[side] = undefined;
        // 冲刷要么全部重放、要么再次失败（失败会重新登记这些操作）。
        if (!retry.injected) { failedOps[side].clear(); touched[side].clear(); }
        if (waiting && app.state.get().persistence.state === 'saved') counts.retried++;
      }
      else if (op === 'reset') {
        // Plain storage serializes reset with issued writes. Only CAS can reject a write already sent to native.
        if (!atomic && [...pending.values()].some(work => work.boundary === 'write')) {
          for (const work of pending.values()) work.finish();
          await Promise.all([...pending.values()].map(work => work.done));
          pending.clear();
        }
        await r.reset();
        // Without a durable generation, a first startup needs the event to distinguish an old read receipt from a new disk.
        if (!atomic) for (const instance of instances) {
          if (!instance.app.state.get().ready) instance.emit(resetEvent);
        }
        popupStart = r.popups.length;
        generation++;
        accountAllowed = credentialsAllowed = vpnAllowed = false;
        memberships.clear();
        expectedTheme = undefined;
        intents = [];
        // 清盘后，挂起中的登录不再有可还原的旧档案。
        for (const login of logins) { login.login = new Map(); login.untracked = true; }
        logins.clear();
        for (const s of [0, 1] as const) { failedOps[s].clear(); touched[s].clear(); }
        signal(0, resetEvent);
        signal(1, resetEvent);
      } else if (op === 'drop' || op === 'deliver') {
        if (events.length) {
          const [entry] = events.splice(arg % events.length, 1);
          if (op === 'deliver') instances[entry!.side].emit(entry!.event);
          if (entry!.event.type === 'storageReset') counts[op === 'deliver' ? 'delivered' : 'dropped']++;
        }
      } else if (!pending.has(side) && op !== 'pause') {
        const run = (fn: () => Promise<unknown>, _delay?: boolean, complete?: (result: unknown) => void) =>
          begin(action, fn, complete);
        const query = { date: '2026-09-07', campusId: '01', periods: [1, 2] as [number, number] };
        const loginStarted = () => { action.loginStarted = { generation, forget, hadArchive: !!r.archive() }; };
        const loginComplete = (result: unknown) => {
          const step = (result as { step: string }).step;
          // C7-1：取消后流程回到 idle，表示这次登录未生效；它提交过、且之后没有被别的操作改过的字段须恢复原值。
          if (action.cancelled && step === 'idle' && action.login?.size && action.injected) {
            // 撤销写入本身失败（磁盘 io 错误）不在本轮范围：只要求不报告已保存，不比对字段。
            assert.notEqual(app.state.get().persistence.state, 'saved', 'C7-1 取消登录的撤销未落盘却报告已保存');
            logins.delete(action);
            return;
          }
          if (action.cancelled && step === 'idle' && action.login?.size) rolledBack(action);
          logins.delete(action);
          if (step !== 'success' || app.state.get().demo) return;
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
          case 'overlay-import': await run(() => app.schedule.importOverlay(overlayBackup)); break;
          case 'grades-import': await run(() => app.grades.importFile('model-' + arg + '.csv', csv(90 + arg))); break;
          case 'grades-source': await run(() => app.grades.useSource('school')); break;
          case 'scheme-save': await run(() => app.grades.saveScheme({ name: '模型', base: null, selected: [] })); break;
          case 'scheme-delete': await run(async () => {
            await app.init();
            const scheme = app.state.get().schemes.find(item => item.name === '模型');
            action.schemeId = scheme?.id;
            if (scheme) await app.grades.deleteScheme(scheme.id);
          }); break;
          case 'dismiss': await run(() => app.notices.dismissStorageReset!()); break;
          case 'update-off': await run(() => app.settings.set('updateChannel', 'off')); break;
          case 'update-check': await run(() => app.update.check(), true, result => {
            if (updateCancelled.delete(side)) assert.equal(result, null, '关闭检查后不返回在途更新');
          }); break;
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
            if (app.state.get().demo) { app.notices.markRead('2000'); return; }
            const saved = Promise.withResolvers<void>();
            let writing = false;
            const unsubscribe = app.state.subscribe(state => {
              if (state.persistence.state === 'pending') writing = true;
              else if (writing) { unsubscribe(); saved.resolve(); }
            });
            app.notices.markRead('2000');
            await saved.promise;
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
          case 'sync.grades': await run(() => {
            instances[side].school.responses.xscjcx![0]!.XFJD = (arg % 4) + 1;
            return app.sync.module('grades');
          }); break;
          case 'sync.officialGpa': await run(() => {
            if (arg >= 4) instances[side].school.responses.rxylgpacxcx = [];
            return app.sync.module('officialGpa');
          }); break;
          case 'check.vpn': await run(() => app.sessions!.check('vpn'), true); break;
          case 'check.jwxt': await run(() => app.sessions!.check('jwxt'), true); break;
          case 'clear.vpn': await run(() => app.sessions!.clear('vpn')); break;
          case 'clear.jwxt': await run(() => app.sessions!.clear('jwxt')); break;
          case 'forget': await run(() => app.auth.forgetAccount('student')); break;
          case 'logout': await run(() => app.auth.logout()); break;
          case 'login': {
            await run(async () => {
              loginStarted();
              if (action.competitor || arg >= 4) r.remote.requireSecondFactor = false;
              // 奇数参数不记住密码：这时登录不推进凭据修订，过期检查只能靠会话分段修订识别新会话。
              const step = await app.auth.start('student', 'good', arg % 2 === 0);
              return step.step === 'need-second-factor' ? app.auth.sendCode() : step;
            }, false, loginComplete);
            break;
          }
          case 'verify':
          case 'vpn': {
            const flow = op === 'vpn' ? app.vpn : app.auth;
            await run(async () => {
              loginStarted();
              const started = await flow.start('student', 'good', arg % 2 === 0);
              if (started.step !== 'need-second-factor') return started;
              const sent = await flow.sendCode();
              return sent.step === 'code-sent' ? flow.verify('123456') : sent;
            }, true, loginComplete);
            break;
          }
          case 'theme': {
            const theme = arg % 2 ? 'dark' : 'light';
            await run(() => app.settings.set('theme', theme));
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
          case 'publish': await run(async () => { await app.widgets.publish(); published = true; }); break;
        }
      }
      check();
    }
    for (const work of pending.values()) work.finish();
    await Promise.all([...pending.values()].map(work => work.done));
    check();
    r.a.failure.armed = r.b.failure.armed = false;
    // 非只读实例的首次启动若写盘失败，会一直返回这次失败（需重启实例）；改用另一个实例核对。
    const usable = published && (await r.b.app.init().then(() => r.b, () => r.a.app.init().then(() => r.a, error => {
      if (!isInjected(error)) throw error;
    })));
    // 清盘后进入演示的实例会把演示课表发布到共用的小组件；核对前两个实例都退出演示。
    if (usable) for (const instance of [r.a, r.b]) {
      if (instance.app.state.get().demo) await instance.app.demo.exit().catch(error => { if (!isInjected(error)) throw error; });
    }
    if (usable) {
      const { app } = usable;
      await app.widgets.publish();
      const state = app.state.get(), profile = r.archive()?.active;
      if (!atomic && !profile && !r.disk.record.widgets.length) return;
      const sessions = termSessions(state.slots, state.calendar, state.periods);
      const confirmed = profile?.termSyncedAt?.schedule && state.calendar ?
        Math.max(profile.schoolCalendar?.weeks ?? 0, ...profile.schoolSlots.flatMap(slot => slot.weeks)) : undefined;
      assert.deepEqual(r.disk.record.widgets.at(-1), widgetSnapshot(now(), state.calendar, sessions, state.exams, confirmed),
        'I5 小组件须匹配完整磁盘快照');
      assert.deepEqual((r.disk.record.notifications.at(-1) ?? (!profile && !atomic ? [] : undefined)), classNotifications(sessions, state.prefs.classReminderMinutes, now()),
        'I5 提醒计划须匹配完整磁盘快照');
    }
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

async function playWith(t: { mock: { timers: { enable(options: { apis: 'setTimeout'[] }): void; tick(ms: number): void } } },
  atomic: boolean, commands: Action[], counts: Coverage, stratified = false, setup: Setup = {}) {
  let complete = false;
  const run = model(atomic, commands, counts, stratified, setup).finally(() => { complete = true; });
  void run.catch(() => {});
  while (!complete) { t.mock.timers.tick(64); await turn(); }
  await run;
}

// 回放随机反例：SUPERJLU_MODEL_REPLAY 为 {atomic, sequence, setup?}；普通写入的反例有时依赖前几轮遗留的写入队列，
// 可用 SUPERJLU_MODEL_REPEAT 在同一进程连续回放，或用 SUPERJLU_MODEL_PATH（失败报告里的 path）直接重跑随机序列。
if (process.env.SUPERJLU_MODEL_REPLAY) test('模型反例回放', async t => {
  const { atomic, sequence, stratified, setup } = JSON.parse(process.env.SUPERJLU_MODEL_REPLAY!) as
    { atomic: boolean; sequence: Action[]; stratified?: boolean; setup?: Setup };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (let i = 0; i < Number(process.env.SUPERJLU_MODEL_REPEAT ?? 1); i++) await playWith(t, atomic, sequence, coverage(), stratified, setup);
});

// 变红取证得到的最短序列（各修复回退后由模型找到，记录见 red.log）；修复后须全部通过。
const r7Replays: { bug: string; atomic: boolean; setup?: Setup; sequence: Action[] }[] = [
  { bug: 'C7-1', atomic: true, sequence: [{ op: 'init', side: 0, arg: 0 }, { op: 'route', side: 0, arg: 0 },
    { op: 'login', side: 0, arg: 4, boundary: 'write-reply' }, { op: 'gpa', side: 1, arg: 0 }, { op: 'cancel', side: 0, arg: 1 }, { op: 'release', side: 0, arg: 0 }] },
  ...[true, false].map(atomic => ({ bug: 'C7-3 / L7-1', atomic, sequence: [{ op: 'init', side: 0, arg: 0 }, { op: 'route', side: 1, arg: 1 },
    { op: 'check.vpn', side: 0, arg: 0, boundary: 'network' }, { op: 'vpn', side: 1, arg: atomic ? 3 : 7 }, { op: 'release', side: 0, arg: 0 }] as Action[] })),
  ...[true, false].map(atomic => ({ bug: 'C7-4', atomic, sequence: [{ op: 'sync.grades', side: 0, arg: 0 },
    { op: 'sync.officialGpa', side: 0, arg: 4, boundary: 'network' }, { op: 'sync.grades', side: 1, arg: 1 }, { op: 'release', side: 0, arg: 0 }] as Action[] })),
  ...[true, false].map(atomic => ({ bug: 'C7-7 / L7-5', atomic, sequence: [{ op: 'init', side: 0, arg: 0 }, { op: 'fail', side: 0, arg: 0 },
    { op: 'theme', side: 0, arg: 0 }, { op: atomic ? 'update-off' : 'favorite', side: 0, arg: 0 }, { op: 'pause', side: 0, arg: 0 }, { op: 'pause', side: 0, arg: 0 }] as Action[] })),
  // 逐条重试引入的回归：同步结果写入失败后重新同步成功，暂停时旧结果被重放（单实例即可触发）。
  ...[true, false].map(atomic => ({ bug: 'C7-7 同步结果重放', atomic, sequence: [{ op: 'init', side: 0, arg: 0 }, { op: 'fail', side: 0, arg: 0 },
    { op: 'sync.grades', side: 0, arg: 0 }, { op: 'sync.grades', side: 0, arg: 2 }, { op: 'pause', side: 0, arg: 0 }] as Action[] })),
  { bug: 'C7-7 / L7-5 随机', atomic: true, sequence: [{ op: 'fail', side: 1, arg: 0 },
    { op: 'init', side: 0, arg: 0, competitor: { op: 'gpa', arg: 3 } }, { op: 'sync.officialGpa', side: 1, arg: 0 }] },
  { bug: 'C7-7 / L7-5 随机', atomic: false, setup: { populated: true }, sequence: [{ op: 'fail', side: 1, arg: 0 },
    { op: 'theme', side: 1, arg: 0 }, { op: 'detail', side: 1, arg: 0 }, { op: 'init', side: 0, arg: 0 }] },
];
test('R7 模型最短反例回放', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const { bug, atomic, setup, sequence } of r7Replays) {
    await playWith(t, atomic, sequence, coverage(), false, setup).catch(error => {
      throw Object.assign(error, { message: bug + (atomic ? ' · CAS' : ' · 普通写入') + ': ' + error.message });
    });
  }
});

const other = (side: 0 | 1) => side === 0 ? 1 as const : 0 as const;
const contender = fc.record({ op: fc.constantFrom('gpa' as const, 'theme' as const, 'favorite' as const), arg: fc.integer({ min: 0, max: 7 }) });
// 定向族：固定交错形状、参数随机，保证 R7 各类竞态在任何规模都被走到（计入"定向"，不计入随机下限）。
const families: Record<string, fc.Arbitrary<Action[]>> = {
  // C7-1：登录写入已执行、回执未返回时另一实例写入，然后取消登录。
  'login-cancel': fc.record({ side: fc.constantFrom(0 as const, 1 as const), op: fc.constantFrom<Op>('login', 'verify', 'vpn'),
    peer: contender, boundary: fc.constantFrom<Boundary>('write-reply', 'write', 'network'), arg: fc.integer({ min: 4, max: 5 }) })
    .map(({ side, op, peer, boundary, arg }) => [
    { op: 'init', side, arg: 0 }, { op: 'route', side, arg: op === 'vpn' ? 1 : 0 }, { op, side, arg, boundary },
    { op: peer.op, side: other(side), arg: peer.arg }, { op: 'cancel', side, arg: op === 'vpn' ? 0 : 1 }, { op: 'release', side, arg: 0 }]),
  // C7-3：会话检查的回复挂起期间另一实例重新登录同一账号。
  'session-check': fc.record({ side: fc.constantFrom(0 as const, 1 as const), check: fc.constantFrom<Op>('check.vpn', 'check.jwxt', 'check.auth'),
    login: fc.constantFrom<Op>('vpn', 'verify'), arg: fc.integer({ min: 0, max: 7 }) }).map(({ side, check, login, arg }) => [
    { op: 'init', side, arg: 0 }, { op: 'route', side: other(side), arg: login === 'vpn' ? 1 : 0 }, { op: check, side, arg: 0, boundary: 'network' },
    { op: login, side: other(side), arg }, { op: 'release', side, arg: 0 }]),
  // C7-4：官方绩点回退计算挂起期间另一实例同步了新成绩。
  'gpa-fallback': fc.record({ side: fc.constantFrom(0 as const, 1 as const), first: fc.integer({ min: 0, max: 3 }), second: fc.integer({ min: 0, max: 3 }),
    boundary: fc.constantFrom<Boundary>('network', 'read-reply') }).map(({ side, first, second, boundary }) => [
    { op: 'sync.grades', side, arg: first }, { op: 'sync.officialGpa', side, arg: 4, boundary },
    { op: 'sync.grades', side: other(side), arg: second }, { op: 'release', side, arg: 0 }]),
  // C7-7 / L7-5：写入失败进入重试队列后，同一实例的其他写入成功、或暂停冲刷再次失败。
  'retry-queue': fc.record({ side: fc.constantFrom(0 as const, 1 as const), first: fc.constantFrom<Op>(...intentOps), second: fc.constantFrom<Op>(...intentOps),
    firstArg: fc.integer({ min: 0, max: 7 }), secondArg: fc.integer({ min: 0, max: 7 }), failSecond: fc.boolean(), failFlush: fc.boolean() })
    .map(({ side, first, second, firstArg, secondArg, failSecond, failFlush }) => [
      { op: 'init', side, arg: 0 }, { op: 'fail', side, arg: 0 }, { op: first, side, arg: firstArg },
      ...(failSecond ? [{ op: 'fail' as Op, side, arg: 0 }] : []), { op: second, side, arg: secondArg },
      ...(failFlush ? [{ op: 'fail' as Op, side, arg: 0 }] : []), { op: 'pause', side, arg: 0 }, { op: 'pause', side, arg: 0 }]),
  // C7-7 重试策略：同步结果写入失败后，同一实例重新同步成功，再暂停（不得用旧数据覆盖新结果）。
  'stale-replay': fc.record({ side: fc.constantFrom(0 as const, 1 as const), op: fc.constantFrom<Op>('sync.grades', 'sync.schedule', 'sync.officialGpa', 'sync.all'),
    first: fc.integer({ min: 0, max: 7 }), second: fc.integer({ min: 0, max: 7 }) }).map(({ side, op, first, second }) => [
    { op: 'init', side, arg: 0 }, { op: 'fail', side, arg: 0 }, { op, side, arg: first },
    { op: 'sync.grades', side, arg: second }, { op: 'sync.officialGpa', side, arg: second }, { op: 'sync.schedule', side, arg: second },
    { op: 'pause', side, arg: 0 }]),
};

for (const atomic of [true, false]) {
  test('多实例模型 · ' + (atomic ? 'CAS' : '普通写入'), async t => {
    const seed = REPORT_SEED + Number(atomic);
    const numRuns = Number(process.env.SUPERJLU_MODEL_RUNS ?? 1000);
    const counts = coverage();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const start = performance.now();
    const play = (commands: Action[], stats: Coverage, stratified = false, setup: Setup = {}) => playWith(t, atomic, commands, stats, stratified, setup);
    const operation = fc.record({
      op: fc.constantFrom(...actions, 'theme', 'gpa', 'reset', 'reset', 'deliver', 'deliver', 'drop', 'drop', 'verify', 'verify', 'publish',
        'fail', 'fail', 'pause', 'pause', 'pause', 'pause', 'pause', 'cancel', 'cancel', 'release', 'release', 'academic-start'),
      side: fc.constantFrom(0 as const, 1 as const), arg: fc.integer({ min: 0, max: 7 }),
      boundary: fc.constantFrom(null, null, null, null, 'read', 'read-reply', 'write', 'write-reply', 'network'),
      // 随机给约三分之一的操作附一个在其写入窗口内提交的另一实例写入。
      competitor: fc.oneof({ weight: 2, arbitrary: fc.constant(null) }, { weight: 1, arbitrary: contender }),
    });
    // 变红取证时可只跑随机序列（random）或只跑定向族（families）；默认全部运行并检查下限。
    const pass = process.env.SUPERJLU_MODEL_PASS ?? 'all';
    const setup = fc.record({ populated: fc.boolean(), corrupt: fc.boolean() });
    if (pass !== 'families') await fc.assert(fc.asyncProperty(setup, fc.array(operation, { minLength: 1, maxLength: 18 }), async (initial, commands) => {
      await play(commands as Action[], counts, false, initial);
    }), { seed, numRuns, ...process.env.SUPERJLU_MODEL_PATH && { path: process.env.SUPERJLU_MODEL_PATH, endOnFailure: true } });
    const stratified = coverage();
    const writers = actions.filter(op => effects[op].paths.length && (atomic || !op.startsWith('rooms')));
    const draws = fc.record({ side: fc.constantFrom(0 as const, 1 as const), arg: fc.integer({ min: 0, max: 7 }), competitor: contender });
    const warmup: Partial<Record<Op, Op>> = {
      'scheme-delete': 'scheme-save', unsubscribe: 'subscribe', detail: 'oa', read: 'oa',
    };
    const order = fc.sample(fc.shuffledSubarray(writers, { minLength: writers.length, maxLength: writers.length }), { seed, numRuns: 1 })[0]!;
    for (const [index, op] of pass === 'all' ? order.entries() : []) {
      await fc.assert(fc.asyncProperty(draws, async draw => {
        const prime = warmup[op];
        const sequence: Action[] = [...(prime ? [{ op: prime, side: draw.side, arg: 0 }] : []), { op, ...draw }];
        await play(sequence, stratified, true);
      }), { seed: seed + index, numRuns: 2 });
    }
    const targeted = coverage();
    const familyRuns = Math.max(48, Math.floor(numRuns / 20));
    for (const [index, [name, family]] of pass === 'random' ? [] : Object.entries(families).entries()) {
      await fc.assert(fc.asyncProperty(family, async sequence => { await play(sequence, targeted); }), { seed: seed + 100 + index, numRuns: familyRuns })
        .catch(error => { throw Object.assign(error, { message: '定向族 ' + name + ': ' + error.message }); });
    }
    if (!atomic) await ordinaryConflict(counts);
    const natural = Object.fromEntries(Object.entries(counts.conflicts).map(([op, count]) => [op, count - (counts.competed[op] ?? 0)]));
    t.diagnostic('随机序列 · 自然冲突 ' + JSON.stringify(natural));
    t.diagnostic('随机序列 · 随机附加竞争者的冲突 ' + JSON.stringify(counts.competed));
    t.diagnostic('随机序列 · 其他 ' + JSON.stringify({ ...counts, conflicts: undefined, competed: undefined }));
    t.diagnostic('按写操作分层（强制竞争者） ' + JSON.stringify(stratified.conflicts));
    t.diagnostic('定向族 ' + JSON.stringify({ ...targeted, conflicts: undefined, competed: undefined }) + ' 冲突 ' + JSON.stringify(targeted.conflicts));
    t.diagnostic('脚本化冲突 ' + counts.scripted);
    if (pass !== 'all') return;
    const minimum = Math.max(1, Math.floor(numRuns / 120));
    for (const key of ['commits', 'delivered', 'dropped', 'loggedIn', 'failures', 'intents'] as const) {
      assert.ok(counts[key] >= minimum, key + ': ' + JSON.stringify(counts));
    }
    // 失败后暂停重放、取消已提交的登录需要多个随机步骤凑齐，随机序列只在大规模时要求；任何规模都由定向族保证。
    for (const key of ['retried', 'cancelledLogins'] as const) {
      assert.ok(counts[key] >= Math.floor(numRuns / 10000), key + ': ' + JSON.stringify(counts));
    }
    // 下限只计随机序列（自然冲突 + 随机附加的竞争者），不计分层、定向族与脚本化用例。
    const floor = Math.max(1, Math.floor(numRuns / 4000));
    const missing = writers.filter(op => (counts.conflicts[op] ?? 0) < floor);
    assert.deepEqual(missing, [], '随机冲突低于每操作下限 ' + floor + ': ' + JSON.stringify(counts.conflicts));
    for (const op of writers) assert.ok(stratified.conflicts[op], op + ' 无分层冲突: ' + JSON.stringify(stratified.conflicts));
    assert.ok(targeted.cancelledLogins >= 1 && targeted.retried >= 1 && targeted.intents >= 1, '定向族未走到取消登录或重试: ' + JSON.stringify(targeted));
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
