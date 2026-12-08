import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { createSuperJLU } from '../../src/index.ts';
import type { SavedState, StateArchive } from '../../src/state.ts';
import { blankSaved } from '../../src/state.ts';
import { gpaPaths } from '../../src/jwxt/official.ts';
import type { CoreApp } from '../../src/app.ts';
import type { AppState } from '../../src/api.ts';
import { createFixtureServer } from '../net/flow-fixtures.ts';
import { makeCasHost, makeHost, makeSchool } from './fake.ts';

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
        if (m.demo && r.disk.has('core_state')) break;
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
        await r.drain(app.mcp.handle({ jsonrpc: '2.0', id: 1, method: 'initialize',
          params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'model', version: '1' } } }));
        await app.mcp.handle({ jsonrpc: '2.0', method: 'notifications/initialized' });
        const reply = await r.drain(app.mcp.handle({ jsonrpc: '2.0', id: 2, method: 'tools/call',
          params: { name: 'courses_today', arguments: {} } })) as { result?: unknown };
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
        await r.settle();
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

test('R5 #5 / R2-12：同步写盘失败时 Widget 和提醒只读取已提交的课表', async () => {
  const { host, record, emit } = makeHost();
  const school = makeSchool();
  const app = createSuperJLU(host, { now, client: school.client });
  await app.settings.set('classReminderMinutes', 5);
  const set = host.store.set;
  host.store.set = async () => { throw new Error('fixture write failed'); };
  await assert.rejects(app.sync.all(), /fixture write failed/);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(!record.widgets.at(-1)?.sessions.some(item => item.title === '数学'));
  assert.ok(!record.notifications.at(-1)?.some(item => item.title === '数学'));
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

test('FX-R5 / R3W-1 / R3A-1 / Apple P3-11：双实例和三实例从同一修订号提交，冲突后逐项重放', async t => {
  const runs = 24;
  let conflicts = 0;
  const roundTimes: number[] = [];
  for (const count of [2, 3]) {
    await fc.assert(fc.asyncProperty(fc.array(fc.shuffledSubarray(['overlay', 'subscription', 'setting'], { minLength: count, maxLength: count }),
      { minLength: 3, maxLength: 7 }), async rounds => {
      const { host, attempts } = makeCasHost();
      const apps = Array.from({ length: count }, () => createSuperJLU({ ...host }, { now }));
      await Promise.all(apps.map(app => app.init()));
      const compare = host.store.compareAndSet!;
      const overlays: string[] = [], subscriptions: string[] = [];
      let reminder = 0;
      for (const [round, operations] of rounds.entries()) {
        const arrived: (() => void)[] = [];
        const original = attempts.length;
        host.store.compareAndSet = async (name, expected, value) => {
          if (arrived.length < count) {
            await new Promise<void>(resolve => { arrived.push(resolve); if (arrived.length === count) arrived.forEach(done => done()); });
          }
          return compare(name, expected, value);
        };
        const started = performance.now();
        await Promise.all(apps.map((app, i) => ({
          overlay: () => {
            const name = `课程 ${round}:${i}`;
            overlays.push(name);
            return app.schedule.overlay({ op: 'add', slot: { ...slot, name } });
          }, subscription: async () => {
            const keyword = `通知 ${round}:${i}`;
            subscriptions.push(keyword);
            await app.notices.subscribe(keyword);
          }, setting: () => app.settings.set('classReminderMinutes', reminder = round + 1),
        })[operations[i] as 'overlay' | 'subscription' | 'setting']()));
        roundTimes.push(performance.now() - started);
        const writes = attempts.slice(original);
        assert.equal(writes.length >= count * 2 - 1, true);
        assert.equal(new Set(writes.slice(0, count).map(write => write.expected)).size, 1);
        conflicts += writes.filter(write => write.written === null).length;
        const restored = createSuperJLU(host, { now });
        await restored.init();
        assert.deepEqual(restored.state.get().slots.map(item => item.name).sort(), [...overlays].sort());
        assert.deepEqual(restored.state.get().subscriptions.map(item => item.keyword).sort(), [...subscriptions].sort());
        assert.equal(restored.state.get().prefs.classReminderMinutes, reminder || null);
      }
    }), { seed: 20261208, numRuns: runs });
  }
  roundTimes.sort((a, b) => a - b);
  t.diagnostic(`${runs * 2} 组并发模型，${roundTimes.length} 轮，${conflicts} 次原子写入冲突，每轮耗时中位数 ${roundTimes[Math.floor(roundTimes.length / 2)]!.toFixed(2)} ms`);
});

test('FX-R5：持续冲突结束于保存错误，GPA 缓存也使用条件写入', async t => {
  const { host, attempts, values } = makeCasHost();
  const app = createSuperJLU(host, { now, client: makeSchool().client });
  assert.equal((await app.sync.module('officialGpa')).status, 'ok');
  assert.ok(attempts.some(write => write.name === 'core_state' && write.written !== null));
  assert.ok(gpaPaths.includes((values.get('core_state') as StateArchive).auxiliary?.gpa_endpoint as string));
  const before = values.get('core_state');
  const expected: number[] = [];
  host.store.compareAndSet = async (name, rev) => {
    assert.equal(name, 'core_state');
    expected.push(rev);
    await host.store.set(name, before);
    return null;
  };
  const started = performance.now();
  await assert.rejects(app.settings.set('theme', 'dark'), { code: 'io' });
  assert.ok(expected.length > 1);
  assert.deepEqual(expected, expected.map((_, i) => expected[0]! + i));
  assert.equal(app.state.get().persistence.state, 'error');
  assert.deepEqual(values.get('core_state'), before);
  t.diagnostic(`${expected.length} 次竞争写入后报错，含批处理等待 ${(performance.now() - started).toFixed(2)} ms`);
});

test('FX-R5：收到外部档案变更时立即刷新订阅和设置，已经发起的成绩同步正常提交', async () => {
  const { host, emit } = makeCasHost();
  const school = makeSchool();
  const app = createSuperJLU(host, { now, client: school.client });
  const other = createSuperJLU({ ...host, on: makeHost().host.on }, { now });
  await app.init();
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const emap = school.client.emap;
  school.client.emap = async (...args) => {
    if (args[1].endsWith('/xscjcx.do')) { entered.resolve(); await release.promise; }
    return emap(...args);
  };
  const syncing = app.sync.module('grades');
  await entered.promise;
  try {
    await other.notices.subscribe('外部订阅');
    await other.settings.set('theme', 'dark');
    let notified = false;
    const stop = app.state.subscribe(() => { notified = true; });
    emit({ type: 'storeChanged', names: ['gpa_endpoint'] });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(notified, false);
    emit({ type: 'storeChanged', names: ['core_state'] });
    await new Promise(resolve => setImmediate(resolve));
    stop();
    assert.ok(notified);
    assert.equal(app.state.get().sync.grades.status, 'running');
    assert.equal(app.state.get().prefs.theme, 'dark');
    assert.equal(app.state.get().subscriptions[0]?.keyword, '外部订阅');
  } finally { release.resolve(); }
  assert.equal((await syncing).status, 'ok');
  await other.init();
  assert.equal(other.state.get().grades[0]?.name, '数学');
  assert.equal(other.state.get().subscriptions[0]?.keyword, '外部订阅');
});

test('FX-R5 / core-B18：同一账号的外部会话检查不会打断已经发出的教务请求', async () => {
  const { host, emit } = makeCasHost();
  const school = createFixtureServer(true, ['A', 'B']);
  school.requireSecondFactor = false;
  Object.assign(host, { http: school.host.http, image: school.host.image });
  const app = createSuperJLU(host, { now });
  const other = createSuperJLU({ ...host, on: makeHost().host.on }, { now });
  assert.equal((await app.auth.start('A', 'good', true)).step, 'success');
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const request = host.http.request;
  host.http.request = async req => {
    if (req.url.endsWith('/xscjcx.do')) { entered.resolve(); await release.promise; }
    return request(req);
  };
  const syncing = app.sync.module('grades');
  await entered.promise;
  try {
    assert.ok((await other.sessions!.check('cas')).checkedAt);
    emit({ type: 'storeChanged', names: ['core_state'] });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.state.get().sync.grades.status, 'running');
  } finally { release.resolve(); }
  const result = await syncing;
  assert.equal(result.status, 'ok', JSON.stringify(result));
  assert.equal(app.state.get().grades[0]?.name, 'A:school');
});

test('FX-R5 / core-B18：不同实例同时保存 CAS 和 VPN 检查时间', async () => {
  const { host, attempts } = makeCasHost();
  const school = createFixtureServer(true, ['A']);
  school.requireSecondFactor = false;
  Object.assign(host, { http: school.host.http, image: school.host.image });
  const app = createSuperJLU(host, { now });
  const other = createSuperJLU({ ...host, on: makeHost().host.on }, { now });
  assert.equal((await app.vpn.start('A', 'good', true)).step, 'success');
  await other.init();
  const compare = host.store.compareAndSet!;
  const waiting: (() => void)[] = [];
  host.store.compareAndSet = async (...args) => {
    if (waiting.length < 2) await new Promise<void>(resolve => { waiting.push(resolve); if (waiting.length === 2) waiting.forEach(done => done()); });
    return compare(...args);
  };
  await Promise.all([app.sessions!.check('cas'), other.sessions!.check('vpn')]);
  assert.ok(attempts.some(write => write.written === null));
  const reopened = createSuperJLU(host, { now });
  await reopened.init();
  for (const site of ['cas', 'vpn']) assert.ok(reopened.sessions!.list().find(entry => entry.id === site)?.checkedAt);
});

test('FX-R5：初始化读档期间收到的外部写入会在首屏前重读', async () => {
  const { host, emit, values } = makeCasHost();
  const app = createSuperJLU(host, { now });
  const get = host.store.getVersioned!;
  host.store.getVersioned = async key => {
    const loaded = await get(key);
    host.store.getVersioned = get;
    const active = blankSaved();
    active.prefs.theme = 'dark';
    await host.store.set(key, { version: 2, active, inactive: [] });
    emit({ type: 'storeChanged', names: [key] });
    return loaded;
  };
  await app.init();
  assert.ok(values.has('core_state'));
  assert.equal(app.state.get().prefs.theme, 'dark');
});

test('FX-R5：迁入旧版绩点路径时保留其他实例刚发现的路径', async () => {
  const { host, values } = makeCasHost();
  const compare = host.store.compareAndSet!;
  const get = host.store.get;
  const discovered = gpaPaths[1]!;
  host.legacy = {
    async list() { return ['data/gpa_endpoint.txt']; },
    async read() { return Buffer.from(gpaPaths[0]!).toString('base64'); },
  };
  host.store.set = async (name, value) => {
    assert.notEqual(name, 'gpa_endpoint', '共享缓存必须通过 CAS 写入');
    values.set(name, value);
  };
  host.store.get = async name => {
    if (name === 'gpa_endpoint') assert.fail('从同一修订号判断路径是否存在');
    return get(name);
  };
  let competing = false;
  host.store.compareAndSet = async (name, rev, value) => {
    const archive = value as StateArchive;
    if (name === 'core_state' && archive.auxiliary?.gpa_endpoint && !competing) {
      competing = true;
      assert.equal(await compare(name, rev, { ...archive, auxiliary: { gpa_endpoint: discovered } }), rev + 1);
    }
    return compare(name, rev, value);
  };
  await createSuperJLU(host, { now }).init();
  assert.ok(competing);
  assert.equal((values.get('core_state') as StateArchive).auxiliary?.gpa_endpoint, discovered);
});

test('FX-R5：教室元数据变更刷新内存缓存', async () => {
  const { host, emit } = makeCasHost();
  const meta = (name: string) => ({ at: now().getTime(), route: 'direct',
    protocol: { fields: [], dicts: {}, action: 'modules/kxjscx/cxkxjs.do' },
    data: { campuses: [{ id: '01', name }], buildings: [], types: [] } });
  await host.store.set('rooms_meta', meta('旧校区'));
  const app = createSuperJLU(host, { now });
  assert.equal((await app.rooms.meta()).campuses[0]?.name, '旧校区');
  await host.store.set('rooms_meta', meta('新校区'));
  emit({ type: 'storeChanged', names: ['rooms_meta'] });
  assert.equal((await app.rooms.meta()).campuses[0]?.name, '新校区');
});

test('FX-R5 / Apple P1-1：启动读档期间收到存储重置，提示保留到用户确认并重启', async () => {
  const { host, emit } = makeCasHost();
  for (const name of ['get', 'getVersioned'] as const) {
    const get = host.store[name]!;
    host.store[name] = async key => {
      host.store[name] = get;
      emit({ type: 'storageReset', reason: 'key-missing' });
      return get(key);
    };
  }
  const app = createSuperJLU(host, { now });
  await app.init();
  assert.deepEqual(app.state.get().storageReset, { reason: 'key-missing', at: '2026-09-07T07:30:00' });
  await app.settings.set('theme', 'dark');
  const reopened = createSuperJLU(host, { now });
  await reopened.init();
  assert.deepEqual(reopened.state.get().storageReset, app.state.get().storageReset);
  await reopened.notices.dismissStorageReset!();
  emit({ type: 'storageReset', reason: 'key-missing' });
  await app.init();
  assert.equal(app.state.get().storageReset, undefined);
  assert.equal(app.state.get().prefs.theme, 'dark');
  const confirmed = createSuperJLU(host, { now });
  await confirmed.init();
  assert.equal(confirmed.state.get().storageReset, undefined);
});

test('FX-R5：运行中存储重置会丢弃尚未落盘的旧档案改动', async () => {
  const { host, emit, values } = makeCasHost();
  values.set('core_state', { ...blankSaved(), account: { username: 'old' } });
  const app = createSuperJLU(host, { now });
  await app.init();
  const pending = Promise.withResolvers<void>(), released = Promise.withResolvers<void>();
  const compare = host.store.compareAndSet!;
  host.store.compareAndSet = async (...args) => {
    host.store.compareAndSet = compare;
    pending.resolve();
    await released.promise;
    return compare(...args);
  };
  const editing = app.settings.set('theme', 'dark');
  await pending.promise;
  await host.store.delete('core_state');
  emit({ type: 'storageReset', reason: 'corrupt' });
  released.resolve();
  await editing.catch(() => {});
  await app.init();
  const reopened = createSuperJLU(host, { now });
  await reopened.init();
  assert.equal(reopened.state.get().account, null);
  assert.equal(reopened.state.get().prefs.theme, 'system');
  assert.equal(reopened.state.get().storageReset?.reason, 'corrupt');
});

test('FX-R5：存储在条件写入途中重置时，旧保存操作收到错误', async () => {
  const { host, emit } = makeCasHost();
  const app = createSuperJLU(host, { now });
  await app.settings.set('theme', 'light');
  const compare = host.store.compareAndSet!;
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  host.store.compareAndSet = async (...args) => {
    host.store.compareAndSet = compare;
    entered.resolve();
    await release.promise;
    return compare(...args);
  };
  const editing = assert.rejects(app.settings.set('theme', 'dark'), { code: 'io' });
  await entered.promise;
  await host.store.delete('core_state');
  emit({ type: 'storageReset', reason: 'corrupt' });
  release.resolve();
  await editing;
  await app.init();
  assert.equal(app.state.get().prefs.theme, 'system');
  assert.equal(app.state.get().storageReset?.reason, 'corrupt');
});

test('R4-1：重置与首启补迁交错后旧账号和密码不会回写', async () => {
  await fc.assert(fc.asyncProperty(fc.boolean(), async pauseRead => {
    const { host, emit, values } = makeCasHost();
    const active = { ...blankSaved(), account: { username: 'student' },
      migration: { complete: false, at: now().toISOString(), imported: [], skipped: [], issues: [] } };
    const credential = { username: 'student', password: 'fixture-password' };
    await host.store.set('core_state', { version: 2, active, inactive: [],
      auth: { session: { version: 3, owner: null, route: 'direct' }, credentials: { ...credential, accounts: [credential] } } });
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    host.legacy = {
      async list() {
        if (!pauseRead) { entered.resolve(); await release.promise; }
        return ['credentials.json', 'data/calendar.json'];
      },
      async read(path) {
        if (pauseRead && path === 'data/calendar.json') { entered.resolve(); await release.promise; }
        return Buffer.from(path.endsWith('calendar.json') ? '{"term":"2026-2027-1","first_monday":"2026-09-07"}'
          : '{"username":"student","password":"fixture-password"}').toString('base64');
      },
    };
    const app = createSuperJLU(host, { now });
    const starting = app.init();
    await entered.promise;
    await host.store.delete('core_state');
    emit({ type: 'storageReset', reason: 'corrupt' });
    release.resolve();
    await starting;
    assert.equal(app.state.get().account, null);
    assert.deepEqual(app.state.get().savedAccounts, []);
    assert.equal(app.state.get().storageReset?.reason, 'corrupt');
    assert.doesNotMatch(JSON.stringify(values.get('core_state')), /student|fixture-password/);
    const reopened = createSuperJLU(host, { now });
    await reopened.init();
    assert.deepEqual(reopened.state.get().savedAccounts, []);
  }), { numRuns: 6, examples: [[false], [true]] });
});

test('R4-2：忘记与迟到验证交错，通知有无都不恢复密码', async () => {
  await fc.assert(fc.asyncProperty(fc.boolean(), async observed => {
    const { host, values, emit } = makeCasHost();
    const remote = createFixtureServer();
    remote.requireSecondFactor = false;
    remote.sendResult = 'success';
    Object.assign(host, { http: remote.host.http, image: remote.host.image });
    const a = createSuperJLU(host, { now }), b = createSuperJLU(host, { now });
    assert.equal((await a.auth.start('student', 'good', true)).step, 'success');
    remote.requireSecondFactor = true;
    assert.equal((await b.auth.start('student', '', true)).step, 'need-second-factor');
    assert.equal((await b.auth.sendCode()).step, 'code-sent');
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const request = host.http.request;
    host.http.request = async req => {
      if (req.body && new URLSearchParams(Buffer.from(req.body, 'base64').toString()).has('WxCode')) {
        entered.resolve();
        await release.promise;
      }
      return request(req);
    };
    const verifying = b.auth.verify('123456');
    await entered.promise;
    await a.auth.forgetAccount('student');
    if (observed) {
      emit({ type: 'storeChanged', names: ['core_state'] });
      await b.init();
      assert.deepEqual(b.state.get().savedAccounts, []);
    }
    release.resolve();
    assert.equal((await verifying).step, 'idle');
    assert.equal((values.get('core_state') as StateArchive).auth?.credentials, null);
    assert.deepEqual(b.state.get().savedAccounts, []);
    remote.requireSecondFactor = false;
    assert.equal((await b.auth.start('student', 'good', true)).step, 'success');
    assert.deepEqual(b.state.get().savedAccounts, ['student']);
  }), { numRuns: 6, examples: [[false], [true]] });
});

test('R4-3：学期切换与迟到课表交错，旧课表进入归档', async () => {
  await fc.assert(fc.asyncProperty(fc.boolean(), async observed => {
    const { host, values, emit } = makeCasHost();
    const oldTerm = '2026-2027-1', newTerm = '2026-2027-2';
    const old = makeSchool(), next = makeSchool();
    next.responses.dqxnxq = [{ DM: newTerm }];
    next.responses.cxxszhxqkb![0]!.KCM = '新学期课程';
    const a = createSuperJLU(host, { now, client: old.client });
    const b = createSuperJLU(host, { now, client: next.client });
    await a.sync.module('schedule');
    old.responses.cxxszhxqkb![0]!.KCM = '旧学期迟到课程';
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const emap = old.client.emap;
    old.client.emap = async <T>(app, path, form) => {
      if (path.endsWith('/cxxszhxqkb.do')) { entered.resolve(); await release.promise; }
      return emap<T>(app, path, form);
    };
    const delayed = a.sync.module('schedule');
    await entered.promise;
    assert.equal((await b.sync.module('schedule')).status, 'ok');
    if (observed) {
      emit({ type: 'storeChanged', names: ['core_state'] });
      await a.init();
      assert.equal(a.state.get().calendar?.termId, newTerm);
    }
    release.resolve();
    assert.equal((await delayed).status, 'stale');
    const active = (values.get('core_state') as StateArchive).active;
    assert.equal(active.term, newTerm);
    assert.equal(active.schoolSlots[0]?.name, '新学期课程');
    assert.equal(active.history?.[oldTerm]?.schedule?.slots[0]?.name, '旧学期迟到课程');
    assert.equal(a.state.get().calendar?.termId, newTerm);
  }), { numRuns: 6, examples: [[false], [true]] });
});

test('R4-5：合并或重读开学日期与提醒后发布最终计划', async () => {
  const { host, record } = makeCasHost();
  const first = createSuperJLU(host, { now, client: makeSchool().client });
  const second = createSuperJLU(host, { now, client: makeSchool().client });
  await first.sync.module('schedule');
  await first.schedule.setTermStart('2026-09-07');
  await second.init();
  const compare = host.store.compareAndSet!;
  const held = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let blocked = false;
  host.store.compareAndSet = async (name, rev, value) => {
    if ((value as StateArchive).active?.prefs.classReminderMinutes === 10 && !blocked) {
      blocked = true;
      held.resolve();
      await release.promise;
    }
    return compare(name, rev, value);
  };
  const reminder = first.settings.set('classReminderMinutes', 10);
  await held.promise;
  await second.schedule.setTermStart('2026-09-14');
  release.resolve();
  await reminder;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(record.notifications.at(-1)?.[0]?.at, '2026-09-14T07:50:00');
  const beforeReread = record.notifications.length;
  await second.init();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(record.notifications.slice(beforeReread).map(plan => plan[0]?.at), ['2026-09-14T07:50:00']);
});

test('R4-6：双实例监视只认领一次同项命中并保留独立命中', async () => {
  await fc.assert(fc.asyncProperty(fc.boolean(), async sameArticle => {
    const { host, values } = makeCasHost(), shown: string[] = [];
    host.notify.show = async item => { shown.push(item.id); };
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    let count = 0, watch = false;
    const client = (id: string) => {
      const { client } = makeSchool();
      client.request = async (_method, url) => {
        if (watch) {
          if (++count === 2) entered.resolve();
          await release.promise;
        }
        const item = watch ? id : '2000';
        const body = `<tr><td><a class="font14" href="PortalInformation!getInformation.action?id=${item}&amp;channelId=179577">奖学金</a><span>昨天 08:20</span></td></tr>`;
        return { status: 200, url, headers: new Map(), text: () => body, bytes: () => Buffer.from(body),
          json: <T>() => JSON.parse(body) as T, timing: undefined };
      };
      return client;
    };
    const a = createSuperJLU(host, { now, client: client('2001') });
    const b = createSuperJLU(host, { now, client: client(sameArticle ? '2001' : '2002') });
    await a.notices.subscribe('奖学金');
    assert.deepEqual(await a.notices.watch!(), []);
    await b.init();
    watch = true;
    const runs = [a.notices.watch!(), b.notices.watch!()];
    await entered.promise;
    release.resolve();
    const hits = (await Promise.all(runs)).flat();
    const history = (values.get('core_state') as StateArchive).active.noticeMeta?.matches ?? [];
    const expected = sameArticle ? ['2001'] : ['2001', '2002'];
    assert.deepEqual(hits.map(item => item.id).sort(), expected);
    assert.deepEqual(history.map(item => item.id).sort(), expected);
    assert.deepEqual(shown.map(id => id.split(':').at(-1)).sort(), expected);
  }), { numRuns: 8, examples: [[false], [true]] });
});

test('R4-7：非条件写入检测到外部覆盖并公开宿主限制', async () => {
  const { host, emit, values } = makeHost();
  const app = createSuperJLU(host, { now });
  await app.settings.set('theme', 'dark');
  const archive = values.get('core_state') as StateArchive;
  const external = { ...archive, writeId: 'another-instance:1', active: { ...archive.active, prefs: blankSaved().prefs } };
  await host.store.set('core_state', external);
  emit({ type: 'storeChanged', names: ['core_state'] });
  await app.init();
  assert.equal(app.state.get().persistence.state, 'error');
  assert.match(app.state.get().persistence.message!, /冲突/);
  assert.equal(app.state.get().persistence.multiInstanceSafe, false);
  assert.equal(app.state.get().persistence.warning, '该宿主不支持多实例安全写入');
});

test('R4-8：重置中断教室元数据的条件写入重试', async () => {
  const { host, emit, values } = makeCasHost();
  const { client } = makeSchool();
  let metaRequests = 0;
  client.emap = async <T>() => { metaRequests++; return { fields: ['SFKT'] } as T; };
  const app = createSuperJLU(host, { now, client });
  const compare = host.store.compareAndSet!;
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  host.store.compareAndSet = async (key, rev, value) => {
    if (key === 'core_state' && (value as StateArchive).auxiliary?.rooms_meta) { entered.resolve(); await release.promise; }
    return compare(key, rev, value);
  };
  const old = assert.rejects(app.rooms.meta(), /过期/);
  await entered.promise;
  await host.store.delete('rooms_meta');
  await host.store.delete('core_state');
  emit({ type: 'storageReset', reason: 'corrupt' });
  release.resolve();
  await old;
  await app.init();
  assert.equal(values.has('rooms_meta'), false);
  assert.equal((values.get('core_state') as StateArchive).auxiliary?.rooms_meta, undefined);
  assert.equal((await app.rooms.meta()).campuses[0]?.id, '01');
  assert.equal(metaRequests, 2);
});

test('R4-7：写前发现已被另一个实例更新时拒绝旧记录', async () => {
  const { host, values } = makeHost();
  const app = createSuperJLU(host, { now });
  await app.settings.set('theme', 'dark');
  await app.widgets.publish();
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const get = host.store.get;
  const stop = app.state.subscribe(state => {
    if (state.persistence.state !== 'pending') return;
    stop();
    host.store.get = async name => {
      host.store.get = get;
      const value = await get(name);
      entered.resolve();
      await release.promise;
      return value;
    };
  });
  const result = assert.rejects(app.settings.set('classReminderMinutes', 10), /冲突/);
  await entered.promise;
  const old = values.get('core_state') as StateArchive;
  await host.store.set('core_state', { ...old, rev: old.rev! + 1, parentWriteId: old.writeId,
    writeId: 'external:2', active: { ...old.active, prefs: { ...old.active.prefs, theme: 'light' } } });
  release.resolve();
  await result;
  assert.equal((values.get('core_state') as StateArchive).active.prefs.theme, 'light');
  assert.equal(app.state.get().persistence.state, 'error');
});
