// 2.0.1 实机：iOS 软键盘遮住登录 sheet。--kb 按 visualViewport 计算，小抖动不算键盘，收起后归零。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keyboardInset, startKeyboardInset, KEYBOARD_MIN } from '../../src/app/keyboard.ts';

test('keyboardInset：布局视口底部被遮住的高度，非负取整，坏值为 0', () => {
  assert.equal(keyboardInset(844, 844, 0), 0);
  assert.equal(keyboardInset(844, 508, 0), 336);
  assert.equal(keyboardInset(844, 508, 120), 216);
  assert.equal(keyboardInset(844, 900, 0), 0);
  assert.equal(keyboardInset(844, 507.6, 0), 336);
  for (const bad of [NaN, Infinity]) assert.equal(keyboardInset(844, bad, 0), 0);
});

function fakeEnv(innerHeight: number) {
  const vv = Object.assign(new EventTarget(), { height: innerHeight, offsetTop: 0 });
  const w = Object.assign(new EventTarget(), { innerHeight, visualViewport: vv, setTimeout: (fn: () => void) => { fn(); return 0; } });
  const props = new Map<string, string>(), attrs = new Set<string>();
  const root = {
    style: { setProperty: (k: string, v: string) => props.set(k, v) },
    toggleAttribute: (k: string, on: boolean) => { if (on) attrs.add(k); else attrs.delete(k); return on; },
    ownerDocument: { activeElement: null },
  } as unknown as HTMLElement;
  return { vv, w, root, props, attrs };
}

test('startKeyboardInset：键盘弹出写 --kb 与 data-kb，小于阈值的抖动不算，收起归零，停止后不再更新', () => {
  const { vv, w, root, props, attrs } = fakeEnv(844);
  const stop = startKeyboardInset(w, root);
  assert.equal(props.get('--kb'), '0px'); assert.ok(!attrs.has('data-kb'));
  vv.height = 508; vv.dispatchEvent(new Event('resize'));
  assert.equal(props.get('--kb'), '336px'); assert.ok(attrs.has('data-kb'));
  vv.height = 844 - (KEYBOARD_MIN - 1); vv.dispatchEvent(new Event('resize'));
  assert.equal(props.get('--kb'), '0px'); assert.ok(!attrs.has('data-kb'));
  vv.height = 500; vv.offsetTop = 100; vv.dispatchEvent(new Event('scroll'));
  assert.equal(props.get('--kb'), '244px');
  stop();
  vv.height = 844; vv.offsetTop = 0; vv.dispatchEvent(new Event('resize'));
  assert.equal(props.get('--kb'), '244px', '停止后不再监听');
});

test('没有 visualViewport 的宿主（旧 WebView）什么也不做', () => {
  const { w, root, props } = fakeEnv(800);
  (w as { visualViewport: unknown }).visualViewport = null;
  startKeyboardInset(w, root)();
  assert.equal(props.size, 0);
});
