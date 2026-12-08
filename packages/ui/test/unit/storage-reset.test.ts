// 契约 v1.3 宿主事件 storageReset（本机数据无法解密、宿主已重置）的一次性提示。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toast, toasts } from '../../src/app/toast.ts';
import { noticeStorageReset, STORAGE_RESET_TEXT } from '../../src/app/storageReset.ts';

const live = () => toasts.value.filter(x => !x.leaving);

test('storageReset：错误提示带「重新登录」，15 秒内不被随后的普通提示顶掉；同一次运行只提示一次', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  assert.equal(STORAGE_RESET_TEXT, '本机数据无法解密，已重置，请重新登录');
  assert.equal(noticeStorageReset(false), true);
  assert.deepEqual(live().map(x => [x.text, x.kind, x.action?.label]), [[STORAGE_RESET_TEXT, 'error', '重新登录']]);
  toast('同步完成', { kind: 'ok' });
  assert.deepEqual(live().map(x => x.text), [STORAGE_RESET_TEXT], '普通提示排队，不顶掉');
  assert.equal(noticeStorageReset(true), false, '宿主重复派发 / 以后核心状态字段再触发：不再提示');
  assert.equal(live().length, 1);
  t.mock.timers.tick(14_000);
  assert.deepEqual(live().map(x => x.text), [STORAGE_RESET_TEXT], '14 秒时仍在');
  t.mock.timers.tick(1_000);
  assert.deepEqual(live().map(x => x.text), ['同步完成'], '15 秒后淡出，排队的提示接着显示');
  t.mock.timers.tick(10_000);
});
