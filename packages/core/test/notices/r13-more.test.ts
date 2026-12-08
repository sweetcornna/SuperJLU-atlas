// R13-UI2：学校通知列表变动（新增、撤下）后「加载更多」不能漏通知，也不能提前报告来源到底。
// 以前刷新后翻页游标保留旧的较大页码（R12-UI1 只往后走）；页边界随增删移动后，从旧页码 +1 续翻会跨过还没读到的通知。
// 现在刷新把游标放回刷新读到的页之后；加载更多读到的页全是已缓存条目时，在本次调用内继续往后翻（有上限），hasMore 按来源判断。
// 矩阵：OA 列表变化（无变化 / 顶部新增 3 条 / 新增 80 条 / 撤下靠前 1 条 / 撤下已读范围末尾 1 条）
//     × 操作（同一次使用里刷新后加载更多到底 / 关 App 期间变化、重开后刷新再加载更多到底）。
import assert from 'node:assert/strict';
import test from 'node:test';
import { createSuperJLU } from '../../src/app.ts';
import { makeHost } from '../app/fake.ts';
import { fakeClient, now, response } from '../network/fake.ts';

const SIZE = 15;
const row = (id: number) => `<tr><td><a class="font14" href="PortalInformation!getInformation.action?id=${id}&amp;channelId=179577">通知 ${id}</a>
  <a href="#">学生处</a><span>昨天 08:20</span></td></tr>`;

/** 模拟 OA：oa 是当前列表（越新越靠前），每页 15 条，页尾写「共 N 页」。 */
function school(initial: number) {
  const oa = Array.from({ length: initial }, (_, i) => 70000 + initial - i);
  const calls: number[] = [];
  let down = false;
  const client = fakeClient({ async request(_, url) {
    const n = Number(new URL(url).searchParams.get('startPage')) || 1;
    calls.push(n);
    if (down) return response('', url, 503);
    return response(oa.slice((n - 1) * SIZE, n * SIZE).map(row).join('') + `共 ${Math.ceil(oa.length / SIZE)} 页`, url);
  } });
  return { oa, calls, opts: { client, now }, setDown(v: boolean) { down = v; } };
}

type Change = (oa: number[]) => number[]; // 返回被撤下的 id
const changes: [string, Change][] = [
  ['无变化', () => []],
  ['顶部新增 3 条', oa => { oa.unshift(80003, 80002, 80001); return []; }],
  ['新增 80 条', oa => { oa.unshift(...Array.from({ length: 80 }, (_, i) => 80080 - i)); return []; }],
  ['撤下靠前 1 条', oa => oa.splice(2, 1)],
  ['撤下已读范围末尾 1 条', oa => oa.splice(149, 1)],
];

async function loadToEnd(notices: ReturnType<typeof createSuperJLU>['notices'], covered: () => boolean) {
  const results: boolean[] = [];
  for (let k = 0; k < 30; k++) {
    const { hasMore } = await notices.refresh({ more: true });
    results.push(hasMore);
    // 到底才说没有更多：报告 hasMore=false 时 OA 里的每一条都已取到
    if (!hasMore) { assert.ok(covered(), '报告来源到底时还有没取到的通知'); return results; }
  }
  assert.fail('加载更多 30 次仍未到底');
}

for (const [name, change] of changes) {
  for (const reopen of [false, true]) {
    test(`R13-UI2 ${name} × ${reopen ? '重开 App 后刷新再加载更多到底' : '刷新后加载更多到底'}：取全 OA、无重复、到底才报告没有更多`, async () => {
      const s = school(200);
      const { host } = makeHost();
      let app = createSuperJLU(host, s.opts);
      await app.notices.refresh();
      await app.notices.refresh({ more: true });
      assert.equal(app.notices.search('').length, 150, '前提：已加载到第 10 页');
      const removed = new Set(change(s.oa));
      if (reopen) { // 关 App 期间学校列表变化：上面的加载更多已等写盘完成，直接用存下的状态重开
        app = createSuperJLU(host, s.opts);
        await app.init();
        assert.equal(app.notices.search('').length, 150, '重开后是缓存的 150 条');
      }
      await app.notices.refresh();
      const ids = () => app.notices.search('').map(item => Number(item.id));
      const covered = () => { const have = new Set(ids()); return s.oa.every(id => have.has(id)); };
      const results = await loadToEnd(app.notices, covered);
      const all = ids();
      assert.equal(new Set(all).size, all.length, '列表里没有重复条目');
      // 学校撤下的通知仍留在本机缓存（既有行为）；除此之外，列表就是 OA 全集
      assert.deepEqual(all.filter(id => !removed.has(id)).sort(), [...s.oa].sort(), '最终条目 = OA 全集');
      assert.ok(results.slice(0, -1).every(Boolean), '到底之前一直报告还有下一页');
      assert.deepEqual(await app.notices.refresh({ more: true }), { hasMore: false });
    });
  }
}

test('R13-UI2 来源没变化时，刷新后加载更多不重复请求已缓存的页以外的太多页：一次点击最多 10 页', async () => {
  const s = school(600); // 40 页
  const { host } = makeHost();
  const app = createSuperJLU(host, s.opts).notices;
  await app.refresh();
  for (let k = 0; k < 5; k++) await app.refresh({ more: true }); // 读到第 30 页
  assert.equal(app.search('').length, 450);
  s.calls.length = 0;
  await app.refresh();
  assert.deepEqual(s.calls.splice(0), [1, 2, 3, 4, 5]);
  // 第 6–30 页都已缓存：每次点击最多翻 10 页，没拿到新通知也保留「加载更多」
  assert.deepEqual(await app.refresh({ more: true }), { hasMore: true });
  assert.deepEqual(s.calls.splice(0), [6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
  assert.equal(app.search('').length, 450);
  assert.deepEqual(await app.refresh({ more: true }), { hasMore: true });
  assert.deepEqual(s.calls.splice(0), [16, 17, 18, 19, 20, 21, 22, 23, 24, 25]);
  // 第 26–30 页已缓存、第 31–35 页是新的：本次取够 5 页新通知
  assert.deepEqual(await app.refresh({ more: true }), { hasMore: true });
  assert.deepEqual(s.calls.splice(0), [26, 27, 28, 29, 30, 31, 32, 33, 34, 35]);
  assert.equal(app.search('').length, 525);
});
