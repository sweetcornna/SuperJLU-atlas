import assert from 'node:assert/strict';
import test from 'node:test';
import { createAcademicModule } from '../../src/academic/index.ts';
import { fakeClient, response } from '../network/fake.ts';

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
