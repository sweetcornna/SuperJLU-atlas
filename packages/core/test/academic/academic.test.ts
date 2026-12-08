import assert from 'node:assert/strict';
import test from 'node:test';
import { createAcademicModule } from '../../src/academic/index.ts';
import { createSuperJLU } from '../../src/app.ts';
import { makeHost } from '../app/fake.ts';
import { fakeClient, response } from '../network/fake.ts';

test('F-7：学业重算 200 HTML 提示中文解析错误并保留提交未确认状态', async () => {
  const client = fakeClient({
    async emap<T>() { return { datas: { cxxsscfa: [{ XH: 'test', PYFADM: 'plan' }] } } as T; },
    async request(_method, url) { return response('<html>maintenance</html>', url); },
  });
  const academic = createAcademicModule({ client, clock: { now: () => new Date() } });
  const { jobId } = await academic.recalculate(true);
  await new Promise<void>(resolve => setImmediate(resolve));
  const job = await academic.job(jobId);
  assert.equal(job.state, 'error');
  assert.match(job.message ?? '', /学业重算.*不是 JSON.*尚未确认教务计算完成/);
});

test('ui-B17：只提交一次，返回进度，旧 100% 不提前完成', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let completed = '';
  let poll = 0;
  const turns = async () => { await new Promise<void>(resolve => setImmediate(resolve)); };
  const client = fakeClient({
    async emap<T>(_app: string, path: string) {
      assert.ok(path.endsWith('cxxsscfa.do'));
      return { datas: { cxxsscfa: { rows: [{ XH: 'test', PYFADM: 'plan', CZSJ: poll >= 3 ? 'T2' : 'T1' }] } } } as T;
    },
    async request(method, url, options) {
      assert.equal(method, 'POST');
      if (url.endsWith('/bysc.do')) {
        assert.equal(completed, '');
        completed = 'submitted';
        assert.equal(options?.idempotent, false);
        assert.equal(options?.followRedirects, false);
        assert.deepEqual(options?.form, { XH: 'test', PYFADM: 'plan', BYNJDM: '-', SCLBDM: '04' });
        return response('{"code":0}', url);
      }
      assert.ok(url.endsWith('/byscjd.do'));
      poll++;
      return response(JSON.stringify({ datas: { byscjd: { rows: [{ ZS: '4', YWCS: poll === 1 ? '1' : '4' }] } } }), url);
    },
  });
  const mod = createAcademicModule({ client, clock: { now: () => new Date() }, onCalculated: async () => { completed = 'synced'; } });
  await assert.rejects(mod.recalculate(false as true));
  const { jobId } = await mod.recalculate(true);
  assert.deepEqual(await mod.recalculate(true), { jobId });
  await turns();
  assert.equal(poll, 0);
  t.mock.timers.tick(2000);
  await turns();
  assert.equal((await mod.job(jobId)).progress, 25);
  t.mock.timers.tick(2000);
  await turns();
  assert.equal((await mod.job(jobId)).state, 'running');
  t.mock.timers.tick(2000);
  await turns();
  assert.equal((await mod.job(jobId)).state, 'done');
  assert.equal(completed, 'synced');
});

test('提交状态不明时不重发；两分钟后结束未确认任务', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  for (const fail of [true, false]) {
    let writes = 0;
    const client = fakeClient({
      async emap<T>() { return { datas: { cxxsscfa: [{ XH: 'x', PYFADM: 'y' }] } } as T; },
      async request(_method, url) {
        if (url.endsWith('/bysc.do')) {
          writes++;
          if (fail) throw new Error('断线');
        }
        return response('{"code":"0","datas":{"byscjd":{"rows":[]}}}', url);
      },
    });
    const mod = createAcademicModule({ client, clock: { now: () => new Date() } });
    const { jobId } = await mod.recalculate(true);
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(120_000);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal((await mod.job(jobId)).state, 'error');
    assert.equal(writes, 1);
  }
});

test('确认后切换账号时，旧培养方案不会用新会话提交', async () => {
  let epoch = 1;
  let unblock!: () => void;
  const wait = new Promise<void>(resolve => { unblock = resolve; });
  let writes = 0;
  const client = fakeClient({
    async emap<T>() {
      await wait;
      return { datas: { cxxsscfa: [{ XH: 'before', PYFADM: 'old-plan' }] } } as T;
    },
    async request(_method, url) { writes++; return response('{"code":0}', url); },
  });
  const module = createAcademicModule({ client, clock: { now: () => new Date() }, sessionEpoch: () => epoch });
  const { jobId } = await module.recalculate(true);
  epoch++;
  unblock();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(writes, 0);
  assert.equal((await module.job(jobId)).state, 'error');
});

test('REV2-3 switching sessions during recalculation refresh never completes the old job', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let epoch = 7;
  let polled = false;
  const refreshing = Promise.withResolvers<unknown>();
  const unblock = Promise.withResolvers<void>();
  const mod = createAcademicModule({
    sessionEpoch: () => epoch, clock: { now: () => new Date() },
    onCalculated: async (...args: unknown[]) => { refreshing.resolve(args[0]); await unblock.promise; },
    client: fakeClient({
      async emap<T>() {
        return { rows: [{ XH: 's1', PYFADM: 'p1', CZSJ: polled ? 'T2' : 'T1' }] } as T;
      },
      async request(_, url) {
        if (url.endsWith('/bysc.do')) return response('{"code":0}', url);
        polled = true;
        return response('{"rows":[{"ZS":"4","YWCS":"4"}]}', url);
      },
    }),
  });
  const { jobId } = await mod.recalculate(true);
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(2_000);
  const context = await refreshing.promise;
  epoch++;
  unblock.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await mod.job(jobId)).state, 'error');
  assert.deepEqual(context, { epoch: 7, studentId: 's1' });
});

test('REV2-3 assembled app discards recalculation refresh results after a route change', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { host } = makeHost();
  const refresh = Promise.withResolvers<void>();
  const unblock = Promise.withResolvers<void>();
  let summaries = 0;
  const core = createSuperJLU(host, { client: fakeClient({
    async emap<T>(_app: string, path: string) {
      const key = path.split('/').pop()!.slice(0, -3);
      if (key === 'cxxsscfa') {
        if (++summaries === 3) {
          refresh.resolve();
          await unblock.promise;
        }
        return { datas: { [key]: { rows: [{ XH: 's1', PYFADM: 'p1', CZSJ: 'T' + summaries, YQXF: '100' }] } } } as T;
      }
      return { datas: { [key]: { rows: [], totalSize: 0 } } } as T;
    },
    async request(_, url) {
      return url.endsWith('/bysc.do') ? response('{"code":0}', url) : response('{"rows":[{"ZS":"4","YWCS":"4"}]}', url);
    },
  }) });
  const { jobId } = await core.academic.recalculate(true);
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(2_000);
  await refresh.promise;
  const switching = core.network.setRoute('webvpn');
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(16);
  await switching;
  unblock.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await core.academic.job(jobId)).state, 'error');
  assert.notEqual(core.state.get().sync.completion.status, 'ok');
  assert.notEqual(core.state.get().sync.plan.status, 'ok');
});

test('R3-9：教务已重算，学业数据刷新失败单独报告', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let summaries = 0;
  const core = createSuperJLU(makeHost().host, { client: fakeClient({
    async emap<T>(_app, path) {
      if (path.endsWith('cxxsscfa.do') && ++summaries <= 2) {
        return { datas: { cxxsscfa: { rows: [{ XH: 's1', PYFADM: 'p1', CZSJ: 'T' + summaries }] } } } as T;
      }
      throw new Error('模拟刷新失败');
    },
    async request(_, url) {
      return response(url.endsWith('/bysc.do') ? '{"code":0}' : '{"rows":[{"ZS":"4","YWCS":"4"}]}', url);
    },
  }) });
  const { jobId } = await core.academic.recalculate(true);
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(2_000);
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(16);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(core.state.get().sync.plan.status, 'error');
  const job = await core.academic.job(jobId);
  assert.equal(job.state, 'error');
  assert.match(job.message ?? '', /已重新计算.*刷新失败/);
});

test('core-B31：确认请求沿用原客户端，确认失败只保留一次提交', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const summaries: string[] = [];
  const session = { owner: 's1', cookie: 'fixture-session' };
  let writes = 0;
  let confirm = false;
  const client = fakeClient({
    async emap<T>() {
      summaries.push(session.owner + '/' + session.cookie);
      if (confirm) throw new Error('确认响应中断');
      return { rows: [{ XH: session.owner, PYFADM: 'p1', CZSJ: 'T1' }] } as T;
    },
    async request(_, url) {
      if (url.endsWith('/bysc.do')) { writes++; return response('{"code":0}', url); }
      confirm = true;
      return response('{"rows":[{"ZS":"1","YWCS":"1"}]}', url);
    },
  });
  const academic = createAcademicModule({ client, clock: { now: () => new Date() } });
  const { jobId } = await academic.recalculate(true);
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(2_000);
  await new Promise(resolve => setImmediate(resolve));
  const result = await academic.job(jobId);
  assert.deepEqual(summaries, ['s1/fixture-session', 's1/fixture-session']);
  assert.equal(writes, 1);
  assert.equal(result.state, 'error');
  assert.match(result.message ?? '', /尚未确认/);
});
