// 轻提示队列：Android 真机上「登录成功，正在同步…」与「同步完成」两条叠在一起显示（复现 → 修复）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toast, toasts, dismissToast } from '../../src/app/toast.ts';

const visible = () => toasts.value.filter(t => !t.leaving).map(t => t.text);
function reset(t: { mock: { timers: { tick(ms: number): void } } }) { for (const x of toasts.value) dismissToast(x.id); t.mock.timers.tick(10_000); }

test('同一时间只显示一条：登录流程的两条提示不会叠放，后一条替换前一条', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  reset(t);
  toast('登录成功，正在同步…', { kind: 'ok' });
  toast('同步完成', { kind: 'ok' });
  assert.deepEqual(visible(), ['同步完成']);
  t.mock.timers.tick(200);
  assert.deepEqual(toasts.value.map(x => x.text), ['同步完成'], '旧的淡出后移除');
  t.mock.timers.tick(4000);
  t.mock.timers.tick(200);
  assert.deepEqual(toasts.value, [], '4 秒后自动消失');
});

test('同一流程用 key 或 replace 原位更新：id 不变、不新增', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  reset(t);
  const a = toast('正在导入…', { key: 'import', ms: 60_000 });
  const b = toast('已导入 3 门', { key: 'import', kind: 'ok' });
  assert.equal(a, b);
  assert.deepEqual(toasts.value.map(x => [x.id, x.text, x.kind]), [[a, '已导入 3 门', 'ok']]);
  const c = toast('完成', { replace: a });
  assert.equal(c, a);
  assert.deepEqual(visible(), ['完成']);
  t.mock.timers.tick(3999);
  assert.deepEqual(visible(), ['完成'], '替换后重新计时');
  t.mock.timers.tick(2);
  assert.deepEqual(visible(), []);
});

test('带操作（撤销）的提示不会被顶掉：新提示排队，等它结束再显示', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  reset(t);
  toast('已删除课程', { action: { label: '撤销', run() {} } });
  toast('同步完成');
  toast('另一条');
  assert.deepEqual(visible(), ['已删除课程']);
  t.mock.timers.tick(6000);
  assert.deepEqual(visible(), ['同步完成']);
  t.mock.timers.tick(4000);
  assert.deepEqual(visible(), ['另一条']);
  t.mock.timers.tick(4000);
  assert.deepEqual(visible(), []);
  // 手动关掉带操作的那条，排队的立即出现
  const u = toast('已删除', { action: { label: '撤销', run() {} } });
  toast('下一条');
  dismissToast(u);
  assert.deepEqual(visible(), ['下一条']);
});

test('错误提示不会被随后的普通提示顶掉：普通提示排队', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  reset(t);
  toast('同步失败：网络不可用', { kind: 'error' });
  toast('已保存');
  assert.deepEqual(visible(), ['同步失败：网络不可用']);
  t.mock.timers.tick(4000);
  assert.deepEqual(visible(), ['已保存']);
  // 同一流程的错误仍可原位更新
  const e = toast('正在同步…', { key: 'sync' });
  toast('同步失败', { key: 'sync', kind: 'error' });
  assert.deepEqual(visible(), ['同步失败']);
  assert.equal(toasts.value.find(x => !x.leaving)?.id, e);
});
