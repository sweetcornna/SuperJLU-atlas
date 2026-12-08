import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { createSuperJLU } from '../../src/index.ts';
import type { SavedState, StateArchive } from '../../src/state.ts';
import { blankSaved } from '../../src/state.ts';
import type { CoreApp } from '../../src/app.ts';
import type { AppState } from '../../src/api.ts';
import { createFixtureServer } from '../net/flow-fixtures.ts';
import { makeHost, makeSchool } from './fake.ts';

const now = () => new Date('2026-09-06T23:30:00Z');
const account = (app: CoreApp) => app.state.get().account?.username ?? '';
const slot = { teacher: '', place: '', weekday: 1 as const, periods: [3, 4] as [number, number], weeks: [1] };
const fixture = { id: 'n', source: 'oa' as const, title: '通知', dept: '', publishedAt: null, pinned: false, url: '', read: false, matched: [] };
const csv = (owner: string) => Buffer.from('课程,成绩,学分\n' + owner + ':import,90,2').toString('base64');

test('R2-6：取消卡在宿主写入的登录，放行后重启维持原账号', async () => {
  const { host, values } = makeHost();
  const fake = createFixtureServer();
  fake.requireSecondFactor = false;
  Object.assign(host, { http: fake.host.http, image: fake.host.image });
  values.set('core_state', { ...blankSaved(), account: { username: 'A' } });
  const app = createSuperJLU(host, { now });
  await app.init();
  const writing = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const set = host.store.set;
  host.store.set = async (name, value) => {
    if (JSON.stringify(value).includes('"student"')) {
      writing.resolve();
      await release.promise;
    }
    await set(name, value);
  };
  const login = app.auth.start('student', 'good', false);
  await writing.promise;
  app.auth.cancel();
  const restarted = createSuperJLU(host, { now });
  const reopening = restarted.init();
  release.resolve();
  assert.equal((await login).step, 'idle');
  await reopening;
  assert.equal(account(restarted), 'A');
});

test('R2-9：单模块和全量同步共用同一学期的课表请求', async () => {
  const { host } = makeHost();
  const school = makeSchool();
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const emap = school.client.emap;
  let count = 0;
  school.client.emap = async (id, path, form) => {
    if (path.endsWith('/cxxszhxqkb.do')) {
      count++;
      entered.resolve();
      await release.promise;
    }
    return emap(id, path, form);
  };
  const app = createSuperJLU(host, { now, client: school.client });
  const single = app.sync.module('schedule');
  await entered.promise;
  const all = app.sync.all();
  await new Promise(resolve => setImmediate(resolve));
  release.resolve();
  const [one, many] = await Promise.all([single, all]);
  assert.deepEqual([count, one.status, many.schedule.status], [1, 'ok', 'ok']);
});

function runtime(scheduler: fc.Scheduler) {
  const disk = new Map<string, unknown>();
  const fake = createFixtureServer(true, ['A', 'B', 'C']);
  fake.sendResult = 'success';
  let errorWrite = false, errorHttp = false;
  let current: CoreApp;
  const storage = makeHost().host.store;
  storage.get = async name => structuredClone(disk.get(name) ?? null);
  storage.set = async (name, value) => {
    await scheduler.schedule(Promise.resolve(), 'store:' + name);
    if (errorWrite) { errorWrite = false; throw new Error('store fixture unavailable'); }
    disk.set(name, structuredClone(value));
  };
  storage.delete = async name => { disk.delete(name); };
  storage.list = async () => [...disk.keys()];
  function start() {
    const { host, record, emit } = makeHost();
    host.store = storage;
    host.image = fake.host.image;
    host.http.request = request => {
      record.network++;
      return scheduler.scheduleFunction(async () => {
        if (errorHttp) throw { code: 'network', message: 'HTTP fixture unavailable' };
        return fake.host.http.request(request);
      })();
    };
    current = createSuperJLU(host, { now });
    return { app: current, emit, record };
  }
  disk.set('core_state', { ...blankSaved(), notices: [fixture] });
  return {
    ...start(), start, disk,
    failWrite() { errorWrite = true; },
    failHttp() { errorHttp = true; },
    clearHttp() { errorHttp = false; },
    async drain<T>(promise: Promise<T>): Promise<T> { return scheduler.waitFor(promise); },
    async settle() { await new Promise(resolve => setImmediate(resolve)); await scheduler.waitIdle(); },
    async restart() { Object.assign(this, start()); await scheduler.waitFor(this.app.init()); },
    async probeRestart() {
      const previous = current;
      const { app } = start();
      current = previous;
      await scheduler.waitFor(app.init());
      return app.state.get();
    },
  };
}

type Real = ReturnType<typeof runtime>;
type Model = {
  owner: string; demo: boolean; pending: string; sent: boolean;
  subscriptions: Map<string, Set<string>>;
};
type Operation = 'init' | 'signin' | 'start' | 'send' | 'verify' | 'cancel' | 'logout' | 'forget' |
  'sync-all' | 'sync-module' | 'switch-sync' | 'settings' | 'read' | 'subscribe' | 'unsubscribe' | 'overlay' |
  'import' | 'scheme' | 'term-start' | 'widget' | 'mcp' | 'enter' | 'exit' | 'pause' | 'resume' | 'restart' | 'write-failure' | 'http-failure';

function ownerData(state: AppState) {
  return { owner: state.account?.username, grades: state.grades, slots: state.slots, imported: state.importedFile,
    scheme: state.schemes, subscriptions: state.subscriptions, notices: state.notices, start: state.calendar?.termStart, theme: state.prefs.theme };
}

class Command implements fc.AsyncCommand<Model, Real> {
  readonly op: Operation;
  readonly username: string;
  constructor(op: Operation, username: string) { this.op = op; this.username = username; }
  check(m: Readonly<Model>) {
    return !(['subscribe', 'unsubscribe'].includes(this.op) && (m.demo || !m.owner))
      && !(this.op === 'write-failure' && m.demo)
      && !(this.op === 'scheme' && m.demo);
  }
  async run(m: Model, r: Real) {
    const { app, record, emit } = r;
    const owner = m.owner || 'local';
    const savedRules = () => m.subscriptions.get(m.owner) ?? new Set<string>();
    switch (this.op) {
      case 'init': await app.init(); break;
      case 'signin':
        await r.drain(app.auth.start(this.username, 'good', true));
        await r.drain(app.auth.sendCode());
        assert.equal((await r.drain(app.auth.verify('123456'))).step, 'success');
        m.owner = this.username; m.pending = ''; m.sent = false; m.demo = false;
        break;
      case 'start':
        m.pending = this.username; m.sent = false; m.demo = false;
        await r.drain(app.auth.start(this.username, 'good', true)); break;
      case 'send':
        if (!m.demo && m.pending) m.sent = true;
        await r.drain(app.auth.sendCode()); m.demo = false; break;
      case 'verify': {
        const step = await r.drain(app.auth.verify('123456'));
        m.demo = false;
        if (m.sent && m.pending) { assert.equal(step.step, 'success'); m.owner = m.pending; m.pending = ''; m.sent = false; }
        break;
      }
      case 'cancel': app.auth.cancel(); m.pending = ''; m.sent = false; break;
      case 'logout': await r.drain(app.auth.logout()); m.owner = ''; m.pending = ''; m.sent = false; break;
      case 'forget': await r.drain(app.auth.forgetAccount(this.username));
        if (m.pending === this.username) { m.pending = ''; m.sent = false; }
        assert.ok(!app.state.get().savedAccounts.includes(this.username));
        break;
      case 'sync-all': {
        const results = await r.drain(Promise.all([app.sync.all(), app.sync.module('schedule')]));
        assert.equal(results[0].schedule.status, results[1].status);
        break;
      }
      case 'sync-module': await r.drain(app.sync.module('grades')); break;
      case 'switch-sync': {
        await r.drain(app.auth.start(this.username, 'good', true));
        await r.drain(app.auth.sendCode());
        const [login] = await r.drain(Promise.all([app.auth.verify('123456'), app.sync.module('grades')]));
        assert.equal(login.step, 'success');
        m.owner = this.username; m.pending = ''; m.sent = false; m.demo = false;
        break;
      }
      case 'settings': await r.drain(app.settings.set('classReminderMinutes', this.username === 'A' ? 5 : null)); break;
      case 'read': app.notices.markRead(app.state.get().notices[0]?.id ?? 'n'); break;
      case 'subscribe': {
        await r.drain(app.notices.subscribe(owner + ':' + this.username));
        const rules = savedRules(); rules.add(owner + ':' + this.username); m.subscriptions.set(m.owner, rules);
        break;
      }
      case 'unsubscribe': {
        const entry = app.state.get().subscriptions[0];
        if (entry) { await r.drain(app.notices.unsubscribe(entry.id)); savedRules().delete(entry.keyword); }
        break;
      }
      case 'overlay': await r.drain(app.schedule.overlay({ op: 'add', slot: { ...slot, name: owner + ':overlay' } })); break;
      case 'import': await r.drain(app.grades.importFile(owner + '.csv', csv(owner))); break;
      case 'scheme':
        if (app.state.get().grades.length) await r.drain(app.grades.saveScheme({ name: owner + ':scheme', base: 'comprehensive',
          selected: [app.state.get().grades[0]!.key] }));
        break;
      case 'term-start': await r.drain(app.schedule.setTermStart({ A: '2026-09-07', B: '2026-09-14', C: '2026-09-21' }[owner] ?? '2026-09-28')); break;
      case 'widget': {
        await app.widgets.publish();
        const calendar = app.state.get().calendar;
        const firstDay = Date.UTC(2026, 8, 7);
        const termStart = calendar?.termStart ? Date.parse(calendar.termStart) : firstDay;
        const boundary = termStart + (calendar?.weeks ?? 0) * 604_800_000;
        assert.equal(record.widgets.at(-1)?.termBoundary, calendar?.termStart && calendar.weeks
          ? new Date(boundary).toISOString().slice(0, 10) : null);
        const expected = Array.from({ length: Math.max(0, (boundary - firstDay) / 86_400_000) }, (_, i) =>
          new Date(firstDay + i * 86_400_000).toISOString().slice(0, 10))
          .flatMap(day => app.schedule.day(day).filter(item => item.adjusted?.kind !== 'cancelled' && item.start))
          .map(item => [item.name, item.start]).sort();
        assert.deepEqual(record.widgets.at(-1)!.sessions.map(item => [item.title, item.start]).sort(), expected);
        if (!m.demo) {
          const minutes = app.state.get().prefs.classReminderMinutes;
          const reminders = record.notifications.at(-1)!.map(item => item.title).sort();
          assert.deepEqual(reminders, minutes === null ? [] : expected.map(item => item[0]!).sort());
        }
        break;
      }
      case 'mcp': {
        if (m.demo) break;
        const before = record.network;
        await app.mcp.handle({ jsonrpc: '2.0', id: 1, method: 'initialize',
          params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'model', version: '1' } } });
        await app.mcp.handle({ jsonrpc: '2.0', method: 'notifications/initialized' });
        const reply = await app.mcp.handle({ jsonrpc: '2.0', id: 2, method: 'tools/call',
          params: { name: 'courses_today', arguments: {} } }) as { result?: unknown };
        assert.ok(reply.result);
        assert.equal(record.network, before);
        break;
      }
      case 'enter': {
        await app.widgets.publish();
        const original = record.notifications.length;
        await app.demo.enter(); m.demo = true; m.pending = ''; m.sent = false;
        assert.equal(record.notifications.length, original);
        break;
      }
      case 'exit': await app.demo.exit(); m.demo = false; break;
      case 'pause': emit({ type: 'pause' }); await r.settle(); break;
      case 'resume': emit({ type: 'resume' }); break;
      case 'restart': {
        const expected = m.demo ? undefined : ownerData(app.state.get());
        emit({ type: 'pause' });
        await r.settle();
        await r.restart();
        m.demo = false; m.pending = ''; m.sent = false;
        if (expected) assert.deepEqual(ownerData(r.app.state.get()), expected);
        break;
      }
      case 'write-failure':
        emit({ type: 'pause' });
        await r.settle();
        const committed = ownerData(app.state.get());
        r.failWrite();
        await assert.rejects(r.drain(app.settings.set('theme', app.state.get().prefs.theme === 'dark' ? 'light' : 'dark')), /fixture unavailable/);
        assert.equal(app.state.get().persistence.state, 'error');
        assert.deepEqual(ownerData(await r.probeRestart()), committed);
        emit({ type: 'pause' });
        await r.settle();
        assert.equal(app.state.get().persistence.state, 'saved');
        break;
      case 'http-failure':
        r.failHttp();
        try { await r.drain(app.sync.module('grades')); } finally { r.clearHttp(); }
        break;
    }
    const disk = r.disk.get('core_state') as StateArchive | SavedState;
    if (disk.version === 2) {
      const records = [disk.active, ...disk.inactive.map(([, item]) => item)];
      for (const state of records) {
        const owner = state.account?.username ?? 'local';
        const edits = Object.values(state.overlay.terms).flat().flatMap(op => op.op === 'add' ? [op.course.name] : []);
        const names = [...state.schoolGrades, ...state.imported?.grades ?? [], ...state.schemes].map(row => row.name).concat(edits);
        assert.ok(names.filter(name => name.includes(':')).every(name => name.startsWith(owner + ':')));
        assert.ok(state.subscriptions.every(rule => rule.keyword.startsWith(owner + ':')));
      }
      const session = disk.auth?.session;
      if (session) {
        assert.equal(session.owner, disk.active.account?.username ?? null);
        for (const part of [session.direct, session.webvpn, session.cas, session.vpn]) {
          if (part) assert.equal(part.username, session.owner);
        }
      }
    }
    if (!m.demo) {
      const state = r.app.state.get();
      assert.equal(account(r.app), m.owner);
      assert.deepEqual(new Set(state.subscriptions.map(rule => rule.keyword)), savedRules());
      for (const item of [...state.grades, ...state.slots, ...state.schemes].map(row => row.name).filter(name => name.includes(':'))) {
        assert.equal(item.split(':')[0], m.owner || 'local');
      }
      if (state.importedFile) assert.equal(state.importedFile, (m.owner || 'local') + '.csv');
    }
  }
  toString() { return this.op + '(' + this.username + ')'; }
}

const operations: Operation[] = [
  'init', 'signin', 'signin', 'start', 'send', 'verify', 'cancel', 'logout', 'forget', 'sync-all', 'sync-module', 'switch-sync',
  'settings', 'read', 'subscribe', 'unsubscribe', 'overlay', 'import', 'scheme', 'term-start', 'widget', 'mcp',
  'enter', 'exit', 'pause', 'resume', 'restart', 'write-failure', 'http-failure',
];

test('FX-R2：账号与重启状态模型', async t => {
  const seed = Number(process.env.CORE_MODEL_SEED ?? 20261208);
  const numRuns = Number(process.env.CORE_MODEL_RUNS ?? 2000);
  const timer = globalThis.setTimeout;
  // Advance only the writer's batching timer. The scheduler controls host completion.
  globalThis.setTimeout = ((fn: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) =>
    timer(fn, delay === 16 ? 0 : delay, ...args)) as typeof setTimeout;
  try {
    await fc.assert(fc.asyncProperty(fc.scheduler(), fc.commands([
      fc.tuple(fc.constantFrom(...operations), fc.constantFrom('A', 'B', 'C')).map(([op, user]) => new Command(op, user)),
    ], { maxCommands: 28 }), async (scheduler, commands) => {
      const real = runtime(scheduler);
      await real.drain(real.app.init());
      const model: Model = { owner: '', demo: false, pending: '', sent: false, subscriptions: new Map() };
      try { await fc.asyncModelRun(() => ({ model, real }), commands); }
      finally {
        real.emit({ type: 'pause' });
        await real.settle();
      }
    }), { seed, numRuns });
    t.diagnostic(`seed=${seed} runs=${numRuns}`);
  } finally {
    globalThis.setTimeout = timer;
  }
});

function replay() {
  const shell = makeHost();
  const remote = createFixtureServer(true, ['A', 'B', 'C', 'student']);
  remote.requireSecondFactor = false;
  remote.sendResult = 'success';
  Object.assign(shell.host, { http: remote.host.http, image: remote.host.image });
  const open = () => createSuperJLU(shell.host, { now });
  return { ...shell, remote, open };
}

test('R2-1：切换写盘期间旧教务请求使用旧账号 Cookie，迟到结果过期', async () => {
  const { host, open } = replay();
  const app = open();
  assert.equal((await app.auth.start('A', 'good', true)).step, 'success');
  const set = host.store.set;
  const saving = Promise.withResolvers<void>(), saved = Promise.withResolvers<void>();
  host.store.set = async (key, value) => {
    if (key === 'core_state' && (value as StateArchive).auth?.session.owner === 'B') {
      saving.resolve();
      await saved.promise;
    }
    await set(key, value);
  };
  const request = host.http.request;
  const fetching = Promise.withResolvers<void>(), fetched = Promise.withResolvers<void>();
  host.http.request = async req => {
    if (req.url.endsWith('/xscjcx.do')) {
      assert.match(req.headers.find(([key]) => key === 'Cookie')?.[1] ?? '', /JSESSIONID=edu-0-A/);
      fetching.resolve();
      await fetched.promise;
    }
    return request(req);
  };
  const login = app.auth.start('B', 'good', true);
  await saving.promise;
  assert.equal(account(app), 'A');
  const grades = app.sync.module('grades');
  await fetching.promise;
  saved.resolve();
  assert.equal((await login).step, 'success');
  fetched.resolve();
  assert.equal((await grades).status, 'stale');
  assert.equal(account(app), 'B');
  assert.equal(app.state.get().grades.length, 0);
  assert.equal((await app.auth.start('A', 'good', false)).step, 'success');
  assert.equal(app.state.get().grades.length, 0);
});

test('R2-2：写入拒绝保留原会话、账号档案与记住的账号', async () => {
  const { host, open, values } = replay();
  const app = open();
  assert.equal((await app.auth.start('A', 'good', true)).step, 'success');
  await app.grades.importFile('A.csv', csv('A'));
  const original = structuredClone(values.get('core_state'));
  const set = host.store.set;
  host.store.set = async (key, value) => {
    const next = value as StateArchive;
    if (key === 'core_state' && next.auth?.session.owner === 'B') throw { code: 'io', message: 'fixture write failed' };
    await set(key, value);
  };
  assert.equal((await app.auth.start('B', 'good', true)).step, 'error');
  assert.equal(account(app), 'A');
  assert.equal(app.state.get().importedFile, 'A.csv');
  assert.deepEqual(app.state.get().savedAccounts, ['A']);
  assert.deepEqual(values.get('core_state'), original);
  const next = open();
  await next.init();
  assert.deepEqual([account(next), next.state.get().session.jwxt, next.state.get().savedAccounts], ['A', 'ok', ['A']]);
});

test('R2-3 / R2-14：补迁保留登出及默认设置选择，仍导入延迟出现的资料', async () => {
  const { host, open, values } = replay();
  let available = false;
  const files: Record<string, string> = {
    'credentials.json': '{"username":"A","password":"good"}',
    'session.json': JSON.stringify({ username: 'A', cookies: [{ name: 'JSESSIONID', value: 'edu-0-A',
      domain: 'iedu.jlu.edu.cn', path: '/', secure: true }] }),
    'network-route.json': '{"mode":"webvpn"}',
    'data/grades.csv': '课程,成绩,学分\nA:school,90,2',
  };
  host.legacy = {
    async list() { return Object.keys(files); },
    async read(path) { return available || path === 'credentials.json' ? Buffer.from(files[path]!).toString('base64') : null; },
  };
  const app = open();
  await app.init();
  assert.equal(account(app), '');
  assert.deepEqual(app.state.get().savedAccounts, ['A']);
  await app.settings.set('route', 'webvpn');
  await app.settings.set('route', 'direct');
  await app.auth.logout({ forgetPassword: true });
  available = true;
  const restarted = open();
  await restarted.init();
  assert.equal(account(restarted), '');
  assert.equal(restarted.state.get().prefs.route, 'direct');
  assert.equal(restarted.state.get().session.jwxt, 'none');
  assert.deepEqual(restarted.state.get().savedAccounts, []);
  const archive = values.get('core_state') as StateArchive;
  assert.deepEqual(archive.active.schoolGrades.map(row => row.name), ['A:school']);
});

test('R2-8：登出后迟到的会话检查过期，断网检查没有成功时间', async () => {
  const { host, open } = replay();
  const app = open();
  await app.auth.start('A', 'good', false);
  const request = host.http.request;
  const checked = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  host.http.request = async req => {
    checked.resolve();
    await release.promise;
    return request(req);
  };
  const result = assert.rejects(app.auth.check(), /过期|切换/);
  await checked.promise;
  await app.auth.logout();
  release.resolve();
  await result;
  assert.deepEqual(app.state.get().session, { jwxt: 'none', vpn: 'none', checkedAt: null });
  host.http.request = request;
  await app.auth.start('A', 'good', false);
  host.http.request = async () => { throw { code: 'network', message: 'fixture offline' }; };
  const output: string[] = [];
  assert.equal(await app.cli.run(['status', '--check', '--json'], { out: line => output.push(line), err: line => output.push(line) }), 1);
  assert.equal(app.state.get().session.checkedAt, null);
  assert.equal(app.state.get().session.jwxt, 'ok');
  assert.match(output.join(''), /网络/);
});

test('R2-10 / R2-11：订阅和已读只写账号档案，演示与暂停后重启均保留', async () => {
  const { host, open, values, emit } = replay();
  values.set('core_state', { ...blankSaved(), account: { username: 'A' }, notices: [fixture] });
  const app = open();
  await app.init();
  await app.notices.subscribe('A:通知');
  await app.demo.enter();
  await app.demo.exit();
  assert.deepEqual(app.state.get().subscriptions.map(item => item.keyword), ['A:通知']);
  const set = host.store.set;
  const failed = Promise.withResolvers<void>();
  let fail = true;
  host.store.set = async (key, value) => {
    if (fail) { fail = false; failed.resolve(); throw new Error('fixture write failed'); }
    await set(key, value);
  };
  app.notices.markRead('n');
  await failed.promise;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.state.get().persistence.state, 'error');
  emit({ type: 'pause' });
  const restarted = open();
  await restarted.init();
  assert.equal(restarted.state.get().notices[0]?.read, true);
  assert.equal((await restarted.auth.start('B', 'good', false)).step, 'success');
  assert.deepEqual(restarted.state.get().subscriptions, []);
  assert.deepEqual(restarted.state.get().notices, []);
  assert.equal(values.has('notices'), false);
  const b = open();
  await b.init();
  assert.equal(account(b), 'B');
  assert.deepEqual(b.state.get().subscriptions, []);
});

test('R2-12：同步写盘失败时 Widget 和提醒仍使用当次发布的课表', async () => {
  const { host, record, emit } = makeHost();
  const school = makeSchool();
  const app = createSuperJLU(host, { now, client: school.client });
  await app.settings.set('classReminderMinutes', 5);
  const set = host.store.set;
  host.store.set = async () => { throw new Error('fixture write failed'); };
  await assert.rejects(app.sync.all(), /fixture write failed/);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(record.widgets.at(-1)?.sessions.some(item => item.title === '数学'));
  assert.ok(record.notifications.at(-1)?.some(item => item.title === '数学'));
  assert.equal(app.state.get().persistence.state, 'error');
  host.store.set = set;
  emit({ type: 'pause' });
  const restarted = createSuperJLU(host, { now, client: school.client });
  await restarted.init();
  assert.equal(restarted.state.get().slots[0]?.name, '数学');
});

test('R2-15：公开 WebVPN 入口继续使用已经验证的同账号 CAS', async () => {
  const { remote, open } = replay();
  remote.requireSecondFactor = true;
  remote.failTicketCallback = true;
  const app = open();
  assert.equal((await app.auth.start('A', 'good', true)).step, 'need-second-factor');
  assert.equal((await app.auth.sendCode()).step, 'code-sent');
  const verified = await app.auth.verify('123456');
  assert.equal(verified.step === 'error' && verified.error.code, 'need-vpn');
  assert.equal(account(app), '');
  assert.equal((await app.vpn.start('A', '', true)).step, 'success');
  assert.equal(account(app), 'A');
  assert.equal(app.state.get().prefs.route, 'webvpn');
  assert.equal(remote.otpSubmissions, 1);
});

test('R2-14：旧偏好延迟可读时保留用户明确选择的默认值', async () => {
  const { host, open } = replay();
  let available = false;
  const raw: Record<string, string> = {
    'network-route.json': '{"mode":"webvpn"}',
    'data/ui_prefs.json': '{"jlu-theme":"dark","jlu-room-favorites":"[\\"A1\\"]"}',
  };
  host.legacy = { async list() { return Object.keys(raw); },
    async read(path) { return available ? Buffer.from(raw[path]!).toString('base64') : null; } };
  const first = open();
  await first.init();
  await first.settings.set('route', 'webvpn');
  await first.settings.set('route', 'direct');
  await first.settings.set('theme', 'dark');
  await first.settings.set('theme', 'system');
  await first.settings.set('roomFavorites', []);
  available = true;
  const second = open();
  await second.init();
  const { route, theme, roomFavorites } = second.state.get().prefs;
  assert.deepEqual([route, theme, roomFavorites], ['direct', 'system', []]);
});

test('R2-17：sessions clear 说明并保留已同步的资料', async () => {
  const { open } = replay();
  const app = open();
  await app.auth.start('A', 'good', true);
  await app.grades.importFile('A.csv', csv('A'));
  const lines: string[] = [];
  assert.equal(await app.cli.run(['sessions', 'clear'], { out: line => lines.push(line), err: line => lines.push(line) }), 0);
  assert.match(lines.join(''), /已同步的资料会保留/);
  assert.equal(await app.cli.run(['sessions', '--help'], { out: line => lines.push(line), err: line => lines.push(line) }), 0);
  assert.match(lines.at(-1)!, /已同步的资料会保留/);
  assert.equal(account(app), '');
  assert.equal((await app.auth.start('A', '', false)).step, 'success');
  assert.equal(app.state.get().importedFile, 'A.csv');
});

test('R2-6：调用刚排队的登录后立刻取消，认证流不再启动', async () => {
  const { remote, open } = replay();
  const app = open();
  const pending = app.auth.start('A', 'good', true);
  app.auth.cancel();
  assert.equal((await pending).step, 'idle');
  assert.equal(account(app), '');
  assert.equal(remote.requests.length, 0);
});

test('R2-6：忘记账号会截断仍在发出的该账号验证结果', async () => {
  const { host, remote, open } = replay();
  const app = open();
  await app.auth.start('A', 'good', true);
  remote.requireSecondFactor = true;
  await app.auth.start('B', 'good', true);
  await app.auth.sendCode();
  const request = host.http.request;
  const sent = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  host.http.request = async req => {
    sent.resolve();
    await release.promise;
    return request(req);
  };
  const verified = app.auth.verify('123456');
  await sent.promise;
  await app.auth.forgetAccount('B');
  release.resolve();
  assert.equal((await verified).step, 'idle');
  const next = open();
  await next.init();
  assert.equal(account(next), 'A');
  assert.deepEqual(next.state.get().savedAccounts, ['A']);
});

test('R3W-1 / R3A-1 / Apple P3-11：CLI 订阅后，桌面并发保存设置不覆盖档案', async () => {
  const { host, values, emit } = makeHost();
  const desktop = createSuperJLU(host, { now });
  const cli = createSuperJLU({ ...host, store: { ...host.store } }, { now });
  await Promise.all([desktop.init(), cli.init()]);
  assert.equal(await cli.cli.run(['oa', 'subscribe', 'add', '-k', '离线审查样例'], { out() {}, err() {} }), 0);
  await Promise.all([desktop.settings.set('theme', 'dark'), cli.settings.set('classReminderMinutes', 5)]);
  const reopened = createSuperJLU(host, { now });
  await reopened.init();
  const current = reopened.state.get();
  assert.deepEqual([current.subscriptions.map(item => item.keyword), current.prefs.theme, current.prefs.classReminderMinutes],
    [['离线审查样例'], 'dark', 5]);

  await cli.settings.set('applyAdjustments', false);
  const refreshed = Promise.withResolvers<void>();
  const stop = desktop.state.subscribe(state => { if (!state.prefs.applyAdjustments) refreshed.resolve(); });
  emit({ type: 'resume' });
  await refreshed.promise;
  stop();
  assert.ok(((values.get('core_state') as StateArchive & { rev?: number }).rev ?? 0) >= 4);
});

test('R3A-1：两实例同时新增个人课程，各自的课程和撤销记录按写入顺序保存', async () => {
  const { host } = makeHost();
  const other = { ...host, store: { ...host.store } };
  const first = createSuperJLU(host, { now });
  const second = createSuperJLU(other, { now });
  await Promise.all([first.init(), second.init()]);
  await Promise.all([
    first.schedule.overlay({ op: 'add', slot: { ...slot, name: '甲课' } }),
    second.schedule.overlay({ op: 'add', slot: { ...slot, name: '乙课' } }),
  ]);
  const reopened = createSuperJLU(host, { now });
  await reopened.init();
  assert.deepEqual(reopened.state.get().slots.map(item => item.name).sort(), ['乙课', '甲课']);
  await reopened.schedule.overlay({ op: 'undo' });
  assert.equal(reopened.state.get().slots.length, 1);
});

test('R3W-1 / R3A-1 / R3C-1 / ui-B8：双实例交错保存、写失败、未落盘退出与真实会话归属模型', async t => {
  const command = fc.constantFrom('settings', 'courses', 'failed-write', 'crash', 'switch-sync');
  const runs = 60;
  await fc.assert(fc.asyncProperty(fc.array(command, { minLength: 8, maxLength: 18 }), async commands => {
    const { host, values } = makeHost();
    const network = createFixtureServer(true, ['A', 'B']);
    network.requireSecondFactor = false;
    Object.assign(host, { http: network.host.http, image: network.host.image });
    let block: 'none' | 'fail' | 'crash' = 'none';
    const temp = new Map<string, unknown>();
    const write = host.store.set;
    let held = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const wrap = () => ({ ...host.store, async set(key: string, value: unknown) {
      if (key === 'core_state' && block !== 'none') {
        const failure = block;
        block = 'none';
        temp.set(key, structuredClone(value));
        held.resolve();
        if (failure === 'crash') await release.promise;
        throw new Error('暂存后中止，正式档案仍在');
      }
      await write(key, value);
    } });
    let a = createSuperJLU({ ...host, store: wrap() }, { now });
    const b = createSuperJLU({ ...host, store: wrap() }, { now });
    assert.equal((await a.auth.start('A', 'good', true)).step, 'success');
    assert.equal((await a.sync.module('grades')).status, 'ok');
    assert.equal(a.state.get().grades[0]?.name, 'A:school');
    await a.grades.importFile('A.csv', csv('A'));
    await a.grades.saveScheme({ name: 'A:模板', base: null, selected: [a.state.get().grades[0]!.key] });
    await b.init();
    let active = 'A';
    const edits = new Map([['A', new Set<string>()], ['B', new Set<string>()]]);
    for (const [index, op] of commands.entries()) {
      if (op === 'settings') {
        await Promise.all([a.settings.set('theme', 'dark'), b.settings.set('classReminderMinutes', index)]);
        await a.init();
        assert.deepEqual([a.state.get().prefs.theme, a.state.get().prefs.classReminderMinutes], ['dark', index]);
      } else if (op === 'courses') {
        const names = [active + ':A:' + index, active + ':B:' + index];
        await Promise.all(names.map((name, i) => [a, b][i]!.schedule.overlay({ op: 'add', slot: { ...slot, name } })));
        for (const name of names) edits.get(active)!.add(name);
      } else if (op === 'switch-sync') {
        const next = active === 'A' ? 'B' : 'A';
        const [login] = await Promise.all([b.auth.start(next, 'good', true), a.sync.module('grades')]);
        assert.equal(login.step, 'success');
        active = next;
        assert.equal((await b.sync.module('grades')).status, 'ok');
        assert.equal(b.state.get().grades[0]?.name, next + (next === 'A' ? ':import' : ':school'));
      } else {
        const committed = structuredClone(values.get('core_state'));
        const valid = a.state.get().prefs.theme === 'light' ? 'dark' : 'light';
        block = op === 'crash' ? 'crash' : 'fail';
        held = Promise.withResolvers<void>(); release = Promise.withResolvers<void>();
        const changed = a.settings.set('theme', valid);
        const failed = assert.rejects(changed, /暂存后中止/);
        await held.promise;
        assert.notDeepEqual(temp.get('core_state'), committed);
        assert.deepEqual(values.get('core_state'), committed);
        release.resolve();
        await failed;
        // Drop the writer with its dirty memory. No pause/flush is emitted.
        a = createSuperJLU({ ...host, store: wrap() }, { now });
        await a.init();
        assert.equal(a.state.get().prefs.theme, (committed as StateArchive).active.prefs.theme);
      }
      const latest = values.get('core_state') as StateArchive;
      assert.equal(latest.active.account?.username, active);
      assert.equal(latest.auth?.session.owner, active);
      for (const record of [latest.active, ...latest.inactive.map(([, profile]) => profile)]) {
        const user = record.account?.username;
        if (!user) continue;
        if (user === 'A') assert.deepEqual([record.imported?.name, record.schemes[0]?.name], ['A.csv', 'A:模板']);
        assert.ok(record.schoolGrades.every(grade => grade.name === user + ':school'));
        const names = Object.values(record.overlay.terms).flat().flatMap(edit => edit.op === 'add' ? [edit.course.name] : []);
        assert.deepEqual(new Set(names), edits.get(user));
      }
    }
  }), { seed: 20261208, numRuns: runs });
  t.diagnostic(`${runs} 组，每组 8–18 条交错命令`);
});

test('core-B18：两个站点检查交错持久化，重开后都保留检查时间', async () => {
  const { host, open, remote } = replay();
  const app = open();
  assert.equal((await app.vpn.start('A', 'good', true)).step, 'success');
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), saving = Promise.withResolvers<void>();
  const request = host.http.request;
  host.http.request = async req => {
    if (new URL(req.url).hostname === 'vpn.jlu.edu.cn') entered.resolve();
    return request(req);
  };
  const set = host.store.set;
  let writers = 0;
  host.store.set = async (key, value) => {
    assert.equal(++writers, 1);
    const checks = (value as StateArchive).auth?.session.siteChecks;
    if (checks?.cas && !checks.vpn) { saving.resolve(); await release.promise; }
    await set(key, value);
    writers--;
  };
  const checking = Promise.all([app.sessions!.check('cas'), app.sessions!.check('vpn')]);
  await Promise.all([entered.promise, saving.promise]);
  release.resolve();
  await checking;
  const reopened = open();
  await reopened.init();
  assert.ok(reopened.state.get().savedAccounts.includes('A'));
  for (const site of ['cas', 'vpn']) assert.ok(reopened.sessions!.list().find(entry => entry.id === site)?.checkedAt);
  assert.ok(remote.requests.length);
});

test('Android R3A-6：宿主返回成功但没有换档时，写后核验报告保存失败', async () => {
  const { host, values } = makeHost();
  const app = createSuperJLU(host, { now });
  await app.settings.set('theme', 'dark');
  const prior = values.get('core_state');
  host.store.set = async () => {};
  await assert.rejects(app.settings.set('theme', 'light'), { code: 'io' });
  assert.equal(app.state.get().persistence.state, 'error');
  assert.deepEqual(values.get('core_state'), prior);
  const reopened = createSuperJLU(host, { now });
  await reopened.init();
  assert.equal(reopened.state.get().prefs.theme, 'dark');
});
