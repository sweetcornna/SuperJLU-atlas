import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { createSuperJLU } from '../../src/index.ts';
import { blankSaved } from '../../src/state.ts';
import type { CoreApp, CoreDependencies } from '../../src/app.ts';
import type { AppState, LoginStep } from '../../src/api.ts';
import { createFixtureServer } from '../net/flow-fixtures.ts';
import { makeHost, makeSchool } from './fake.ts';

const now = () => new Date('2026-09-06T23:30:00Z');
const idle = { step: 'idle' } as const;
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
  release.resolve();
  assert.equal((await login).step, 'idle');
  const restarted = createSuperJLU(host, { now });
  await restarted.init();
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
  const school = makeSchool();
  let active = '', pending = '', stage: LoginStep['step'] = 'idle';
  let errorWrite = false, errorHttp = false;
  const createNetwork: NonNullable<CoreDependencies['createNetwork']> = () => {
    const auth = {
      async start(username: string) { pending = username; stage = 'need-second-factor'; return { step: stage } as LoginStep; },
      async sendCode() {
        if (!pending) return idle;
        stage = 'code-sent';
        return { step: stage } as LoginStep;
      },
      async verify() {
        if (stage !== 'code-sent') return idle;
        active = pending;
        pending = '';
        stage = 'idle';
        return { step: 'success', username: active } as const;
      },
      cancel() { pending = ''; stage = 'idle'; },
      async logout() { active = ''; auth.cancel(); },
      async forgetAccount() { auth.cancel(); },
      async check() { return active ? 'ok' as const : 'none' as const; },
    };
    return { auth, vpn: auth, client: school.client, async restore() { pending = ''; stage = 'idle'; },
      session: () => ({ jwxt: active ? 'ok' : 'none', vpn: 'none', checkedAt: null }),
      username: () => undefined, savedAccounts: () => [], async setRoute() {} };
  };
  const emap = school.client.emap;
  school.client.emap = async (id, path, form) => {
    const owner = active || 'local';
    await scheduler.schedule(Promise.resolve(), path);
    if (errorHttp) throw new Error('HTTP fixture unavailable');
    if (path.endsWith('/xscjcx.do')) return { code: '0', datas: { xscjcx: { rows: [
      { KCM: owner + ':school', XF: 2, ZCJ: 94, XNXQDM: '2025-2026-2' },
    ] } } } as never;
    return emap(id, path, form);
  };
  function start() {
    const { host, record, emit } = makeHost();
    host.store.get = async name => structuredClone(disk.get(name) ?? null);
    host.store.set = async (name, value) => {
      await scheduler.schedule(Promise.resolve(), 'store:' + name);
      if (errorWrite) { errorWrite = false; throw new Error('store fixture unavailable'); }
      disk.set(name, structuredClone(value));
    };
    const app = createSuperJLU(host, { now, dependencies: { createNetwork } });
    return { app, emit, record };
  }
  disk.set('core_state', { ...blankSaved(), notices: [fixture] });
  return {
    ...start(), start, disk,
    failWrite() { errorWrite = true; },
    failHttp() { errorHttp = true; },
    clearHttp() { errorHttp = false; },
    async drain<T>(promise: Promise<T>): Promise<T> { return scheduler.waitFor(promise); },
    async restart() { Object.assign(this, start()); await this.app.init(); active = account(this.app); },
  };
}

type Real = ReturnType<typeof runtime>;
type Model = {
  owner: string; demo: boolean; pending: string; sent: boolean;
  subscriptions: Map<string, Set<string>>;
};
type Operation = 'init' | 'signin' | 'start' | 'send' | 'verify' | 'cancel' | 'logout' | 'forget' |
  'sync-all' | 'sync-module' | 'settings' | 'read' | 'subscribe' | 'unsubscribe' | 'overlay' |
  'import' | 'scheme' | 'term-start' | 'enter' | 'exit' | 'pause' | 'resume' | 'restart' | 'write-failure' | 'http-failure';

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
        await app.auth.start(this.username, 'fixture', false);
        await app.auth.sendCode();
        assert.equal((await r.drain(app.auth.verify('123456'))).step, 'success');
        m.owner = this.username; m.pending = ''; m.sent = false; m.demo = false;
        break;
      case 'start':
        m.pending = this.username; m.sent = false; m.demo = false;
        await app.auth.start(this.username, 'fixture', false); break;
      case 'send':
        if (m.pending) m.sent = true;
        await app.auth.sendCode(); m.demo = false; break;
      case 'verify': {
        const step = await r.drain(app.auth.verify('123456'));
        m.demo = false;
        if (m.sent && m.pending) { assert.equal(step.step, 'success'); m.owner = m.pending; m.pending = ''; m.sent = false; }
        break;
      }
      case 'cancel': app.auth.cancel(); m.pending = ''; m.sent = false; break;
      case 'logout': await r.drain(app.auth.logout()); m.owner = ''; m.pending = ''; m.sent = false; break;
      case 'forget': await r.drain(app.auth.forgetAccount(this.username)); m.pending = ''; m.sent = false; break;
      case 'sync-all': {
        const results = await r.drain(Promise.all([app.sync.all(), app.sync.module('schedule')]));
        assert.equal(results[0].schedule.status, results[1].status);
        break;
      }
      case 'sync-module': await r.drain(app.sync.module('grades')); break;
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
      case 'enter': {
        const original = record.notifications.length;
        await app.demo.enter(); m.demo = true;
        assert.equal(record.notifications.length, original);
        break;
      }
      case 'exit': await app.demo.exit(); m.demo = false; break;
      case 'pause': emit({ type: 'pause' }); break;
      case 'resume': emit({ type: 'resume' }); break;
      case 'restart': {
        const expected = m.demo ? undefined : ownerData(app.state.get());
        emit({ type: 'pause' });
        await r.drain(app.widgets.publish());
        await r.restart();
        m.demo = false; m.pending = ''; m.sent = false;
        if (expected) assert.deepEqual(ownerData(r.app.state.get()), expected);
        break;
      }
      case 'write-failure':
        r.failWrite();
        await assert.rejects(r.drain(app.settings.set('theme', 'dark')), /fixture unavailable/);
        emit({ type: 'pause' });
        break;
      case 'http-failure':
        r.failHttp();
        try { await r.drain(app.sync.module('grades')); } finally { r.clearHttp(); }
        break;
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
  'init', 'signin', 'signin', 'start', 'send', 'verify', 'cancel', 'logout', 'forget', 'sync-all', 'sync-module',
  'settings', 'read', 'subscribe', 'unsubscribe', 'overlay', 'import', 'scheme', 'term-start',
  'enter', 'exit', 'pause', 'resume', 'restart', 'write-failure', 'http-failure',
];

test('FX-R2：账号与重启状态模型', async () => {
  const timer = globalThis.setTimeout;
  // Advance only the writer's batching timer. The scheduler controls host completion.
  globalThis.setTimeout = ((fn: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) =>
    timer(fn, delay === 16 ? 0 : delay, ...args)) as typeof setTimeout;
  try {
    await fc.assert(fc.asyncProperty(fc.scheduler(), fc.commands([
      fc.tuple(fc.constantFrom(...operations), fc.constantFrom('A', 'B', 'C')).map(([op, user]) => new Command(op, user)),
    ], { maxCommands: 28 }), async (scheduler, commands) => {
      const real = runtime(scheduler);
      await real.app.init();
      const model: Model = { owner: '', demo: false, pending: '', sent: false, subscriptions: new Map() };
      await fc.asyncModelRun(() => ({ model, real }), commands);
      await scheduler.waitIdle();
    }), { seed: 20261208, numRuns: Number(process.env.CORE_MODEL_RUNS ?? 2000) });
  } finally {
    globalThis.setTimeout = timer;
  }
});
