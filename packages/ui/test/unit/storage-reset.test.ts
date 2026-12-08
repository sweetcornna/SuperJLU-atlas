// 契约 v1.3 storageReset（宿主重置了无法解密的本机数据；核心置 AppState.storageReset 等确认）的一次性提示。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toast, toasts } from '../../src/app/toast.ts';
import { noticeStorageReset, STORAGE_RESET_MS, STORAGE_RESET_TEXT } from '../../src/app/storageReset.ts';

const live = () => toasts.value.filter(x => !x.leaving);

test('storageReset：错误提示带「重新登录」，15 秒内不被普通提示顶掉；显示满 15 秒算看过（确认只调一次、失败不抛）；同一次运行只提示一次', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  assert.equal(STORAGE_RESET_TEXT, '本机数据无法解密，已重置，请重新登录');
  assert.equal(STORAGE_RESET_MS, 15_000);
  let seen = 0;
  // 确认写盘失败（返回被拒绝的 Promise）不能变成未处理的拒绝
  assert.equal(noticeStorageReset(false, () => { seen++; return Promise.reject(new Error('写盘失败')); }), true);
  assert.deepEqual(live().map(x => [x.text, x.kind, x.action?.label]), [[STORAGE_RESET_TEXT, 'error', '重新登录']]);
  toast('同步完成', { kind: 'ok' });
  assert.deepEqual(live().map(x => x.text), [STORAGE_RESET_TEXT], '普通提示排队，不顶掉');
  assert.equal(noticeStorageReset(true, () => { seen += 100; }), false, '宿主重复派发 / 状态再次变化：不再提示');
  assert.equal(live().length, 1);
  t.mock.timers.tick(14_000);
  assert.equal(seen, 0, '没看完不算确认');
  assert.deepEqual(live().map(x => x.text), [STORAGE_RESET_TEXT], '14 秒时仍在');
  t.mock.timers.tick(1_000);
  assert.equal(seen, 1, '满 15 秒算看过，确认一次');
  assert.deepEqual(live().map(x => x.text), ['同步完成'], '15 秒后淡出，排队的提示接着显示');
  t.mock.timers.tick(30_000);
  assert.equal(seen, 1);
  await Promise.resolve();
});
