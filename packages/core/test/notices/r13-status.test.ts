// R13-UI3：手动刷新（notices.refresh）的成功 / 失败写进当前档案持久化的通知同步状态（与全量同步同一份 sync.notices），
// 重开 App 后横幅按它显示；「加载更多」的失败不改这份状态。
import assert from 'node:assert/strict';
import test from 'node:test';
import { createSuperJLU } from '../../src/app.ts';
import { NetworkError } from '../../src/internal.ts';
import { makeHost } from '../app/fake.ts';
import { fakeClient, now, response } from '../network/fake.ts';

const SIZE = 15, TOTAL = 200;
const row = (i: number) => `<tr><td><a class="font14" href="PortalInformation!getInformation.action?id=${70000 + TOTAL - i}&amp;channelId=179577">通知 ${i}</a>
  <a href="#">学生处</a><span>昨天 08:20</span></td></tr>`;

function school() {
  let failure: { page: number; offline: boolean } | undefined;
  const calls: number[] = [];
  const client = fakeClient({ async request(_, url) {
    const n = Number(new URL(url).searchParams.get('startPage')) || 1;
    calls.push(n);
    if (failure?.page === n) {
      if (failure.offline) throw new NetworkError('offline', '校园网已断开');
      return response('', url, 503);
    }
    const rows = Array.from({ length: SIZE }, (_, k) => (n - 1) * SIZE + k).filter(i => i < TOTAL).map(row).join('');
    return response(rows + `共 ${Math.ceil(TOTAL / SIZE)} 页`, url);
  } });
  return { opts: { client, now }, calls, failAt(page: number, offline = false) { failure = { page, offline }; },
    recover() { failure = undefined; } };
}
const saved = async (values: Map<string, unknown>) => (values.get('core_state') as { active: { sync: { notices: { status: string } } } }).active.sync.notices;

test('R13-UI3 手动刷新失败记为通知同步失败；之后手动刷新成功改记成功，重开 App 后仍是成功', async () => {
  const s = school();
  const { host, values } = makeHost();
  const app = createSuperJLU(host, s.opts);
  await app.init();
  s.failAt(1);
  await assert.rejects(app.notices.refresh());
  assert.equal(app.state.get().sync.notices.status, 'error', '手动刷新失败写进 sync.notices');
  assert.equal(app.state.get().sync.notices.error?.code, 'school-down');
  assert.equal((await saved(values)).status, 'error', '按档案持久化');
  s.recover();
  assert.deepEqual(await app.notices.refresh(), { hasMore: true });
  const ok = app.state.get().sync.notices;
  assert.equal(ok.status, 'ok', '手动刷新成功盖住之前的失败');
  assert.ok(ok.at, '记下成功时间');
  assert.equal(ok.error, undefined);
  assert.equal((await saved(values)).status, 'ok');
  const reopened = createSuperJLU(host, s.opts);
  await reopened.init();
  assert.equal(reopened.state.get().sync.notices.status, 'ok', '重开 App 后不回到旧的失败');
  assert.equal(reopened.notices.search('').length, 75);
});

test('R13-UI3 「加载更多」失败不改刷新结果；之后加载更多成功也不改', async () => {
  const s = school();
  const { host } = makeHost();
  const app = createSuperJLU(host, s.opts);
  await app.init();
  await app.notices.refresh();
  const after = app.state.get().sync.notices;
  assert.equal(after.status, 'ok');
  s.failAt(6);
  await assert.rejects(app.notices.refresh({ more: true }));
  assert.deepEqual(app.state.get().sync.notices, after, '加载更多失败不写 sync.notices');
  s.recover();
  await app.notices.refresh({ more: true });
  assert.deepEqual(app.state.get().sync.notices, after, '加载更多成功也不写');
  assert.equal(app.notices.search('').length, 150);
});

for (const [label, offline, code] of [['断网', true, 'offline'], ['HTTP 503', false, 'school-down']] as const) {
  test(`R15-3：手动刷新第 2 页${label}后，重开仍显示部分更新和失败，加载更多接着翻`, async () => {
    const s = school();
    const { host } = makeHost();
    const first = createSuperJLU(host, s.opts);
    s.failAt(1, !offline);
    await assert.rejects(first.notices.refresh());
    s.calls.length = 0;
    s.failAt(2, offline);
    const result = await first.notices.refresh();
    assert.deepEqual(s.calls, [1, 2]);
    assert.equal(first.notices.search('').length, 15);
    assert.equal(result.hasMore, true);
    assert.ok('partial' in result && result.partial === true);
    assert.ok('error' in result && result.error instanceof NetworkError);
    const failure = first.state.get().sync.notices;
    assert.equal(failure.status, 'error');
    assert.equal(failure.error?.code, code);
    assert.ok('partial' in failure && failure.partial === true);

    const reopened = createSuperJLU(host, s.opts);
    await reopened.init();
    assert.equal(reopened.notices.search('').length, 15);
    assert.deepEqual(reopened.state.get().sync.notices, failure);
    s.calls.length = 0;
    s.failAt(3, offline);
    const more = await reopened.notices.refresh({ more: true });
    assert.deepEqual(s.calls, [2, 3]);
    assert.equal(reopened.notices.search('').length, 30);
    assert.ok('partial' in more && more.partial === true);
    assert.ok('error' in more && more.error instanceof NetworkError);
    assert.deepEqual(reopened.state.get().sync.notices, failure);

    s.calls.length = 0;
    s.recover();
    assert.deepEqual(await reopened.notices.refresh({ more: true }), { hasMore: true });
    assert.deepEqual(s.calls, [3, 4, 5, 6, 7]);
    assert.equal(reopened.notices.search('').length, 105);
    assert.deepEqual(reopened.state.get().sync.notices, failure);
  });
}

test('R15-3：全量同步所用的通知同步入口也保存后续页错误', async () => {
  const s = school();
  const { host } = makeHost();
  const app = createSuperJLU(host, s.opts);
  s.failAt(2);
  const outcome = await app.sync.module('notices');
  assert.equal(outcome.status, 'error');
  assert.equal(outcome.error?.code, 'school-down');
  assert.ok('partial' in outcome && outcome.partial === true);
  assert.equal(app.notices.search('').length, 15);
});
