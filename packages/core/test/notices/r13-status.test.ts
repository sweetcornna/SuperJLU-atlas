// R13-UI3：手动刷新（notices.refresh）的成功 / 失败写进当前档案持久化的通知同步状态（与全量同步同一份 sync.notices），
// 重开 App 后横幅按它显示；「加载更多」的失败不改这份状态。
import assert from 'node:assert/strict';
import test from 'node:test';
import { createSuperJLU } from '../../src/app.ts';
import { makeHost } from '../app/fake.ts';
import { fakeClient, now, response } from '../network/fake.ts';

const SIZE = 15, TOTAL = 200;
const row = (i: number) => `<tr><td><a class="font14" href="PortalInformation!getInformation.action?id=${70000 + TOTAL - i}&amp;channelId=179577">通知 ${i}</a>
  <a href="#">学生处</a><span>昨天 08:20</span></td></tr>`;

function school() {
  let down = false;
  const client = fakeClient({ async request(_, url) {
    if (down) return response('', url, 503);
    const n = Number(new URL(url).searchParams.get('startPage')) || 1;
    const rows = Array.from({ length: SIZE }, (_, k) => (n - 1) * SIZE + k).filter(i => i < TOTAL).map(row).join('');
    return response(rows + `共 ${Math.ceil(TOTAL / SIZE)} 页`, url);
  } });
  return { opts: { client, now }, setDown(v: boolean) { down = v; } };
}
const saved = async (values: Map<string, unknown>) => (values.get('core_state') as { active: { sync: { notices: { status: string } } } }).active.sync.notices;

test('R13-UI3 手动刷新失败记为通知同步失败；之后手动刷新成功改记成功，重开 App 后仍是成功', async () => {
  const s = school();
  const { host, values } = makeHost();
  const app = createSuperJLU(host, s.opts);
  await app.init();
  s.setDown(true);
  await assert.rejects(app.notices.refresh());
  assert.equal(app.state.get().sync.notices.status, 'error', '手动刷新失败写进 sync.notices');
  assert.equal(app.state.get().sync.notices.error?.code, 'school-down');
  assert.equal((await saved(values)).status, 'error', '按档案持久化');
  s.setDown(false);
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
  s.setDown(true);
  await assert.rejects(app.notices.refresh({ more: true }));
  assert.deepEqual(app.state.get().sync.notices, after, '加载更多失败不写 sync.notices');
  s.setDown(false);
  await app.notices.refresh({ more: true });
  assert.deepEqual(app.state.get().sync.notices, after, '加载更多成功也不写');
  assert.equal(app.notices.search('').length, 150);
});
