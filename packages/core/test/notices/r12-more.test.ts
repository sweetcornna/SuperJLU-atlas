// R12-UI1：「加载更多」的翻页位置随通知缓存保存——重开 App、或中途刷新（同步只读前 5 页）之后，从已缓存的页继续往后翻，
// 并告诉界面来源是否还有下一页（界面不再用"条数没增加"猜到底）。
import assert from 'node:assert/strict';
import test from 'node:test';
import { createSuperJLU } from '../../src/app.ts';
import { makeHost } from '../app/fake.ts';
import { fakeClient, now, response } from '../network/fake.ts';

const TOTAL = 200, SIZE = 15, PAGES = Math.ceil(TOTAL / SIZE); // 200 条，每页 15 条，共 14 页
const row = (i: number) => `<tr><td><a class="font14" href="PortalInformation!getInformation.action?id=${70000 + TOTAL - i}&amp;channelId=179577">通知 ${i}</a>
  <a href="#">学生处</a><span>昨天 08:20</span></td></tr>`;

function oa() {
  const calls: number[] = [];
  const client = fakeClient({ async request(_, url) {
    const n = Number(new URL(url).searchParams.get('startPage'));
    calls.push(n);
    const rows = Array.from({ length: SIZE }, (_, k) => (n - 1) * SIZE + k).filter(i => i < TOTAL).map(row).join('');
    return response(rows + `共 ${PAGES} 页`, url);
  } });
  return { calls, opts: { client, now } };
}
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, k) => a + k);

test('R12-UI1 重开 App 后「加载更多」从已缓存的第 11 页继续，到最后一页时报告没有下一页', async () => {
  const { calls, opts } = oa();
  const { host } = makeHost();
  const first = createSuperJLU(host, opts).notices;
  const before = [await first.refresh(), await first.refresh({ more: true })];
  assert.equal(first.search('').length, 150);
  assert.deepEqual(calls.splice(0), range(1, 10));
  const reopened = createSuperJLU(host, opts);
  await reopened.init();
  assert.equal(reopened.notices.search('').length, 150);
  const more = await reopened.notices.refresh({ more: true });
  assert.deepEqual(calls.splice(0), range(11, PAGES), '不重读已缓存的第 1–10 页');
  assert.equal(reopened.notices.search('').length, TOTAL);
  assert.deepEqual([...before, more], [{ hasMore: true }, { hasMore: true }, { hasMore: false }], '来源是否还有下一页');
  assert.deepEqual(await reopened.notices.refresh({ more: true }), { hasMore: false });
  assert.deepEqual(calls, [], '到底后不再请求');
});

// R13-UI2 改了这条的口径：刷新把翻页位置放回它读到的第 5 页（学校增删通知会移动页边界，旧页码续翻会漏），
// 之后的加载更多重读已缓存的第 6–10 页时不算数、在同一次里接着取到第 11–14 页（不漏、也不多点一次空的）。
test('R12-UI1 / R13-UI2 加载更多之后再刷新（同步只读前 5 页），再加载更多：跳过已缓存的页，同一次取到末页', async () => {
  const { calls, opts } = oa();
  const { host } = makeHost();
  const app = createSuperJLU(host, opts).notices;
  await app.refresh();
  await app.refresh({ more: true });
  const refreshed = await app.refresh();
  const more = await app.refresh({ more: true });
  assert.deepEqual(calls, [...range(1, 10), ...range(1, 5), ...range(6, PAGES)]);
  assert.equal(app.search('').length, TOTAL);
  assert.deepEqual([refreshed, more], [{ hasMore: true }, { hasMore: false }]);
});
