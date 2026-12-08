// UI4-P2-5：根字号 = 应用内字号档位 × 宿主系统字号倍率（有上下限，坏值回落到 1）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hostScale, rootScale, TEXT_SIZES, isTextSize, SCALE_MIN, SCALE_MAX } from '../../src/app/textScale.ts';
import { rng } from './prng.ts';

test('UI4-P2-5 字号档位：小 / 标准 / 大 / 特大，标准为 1', () => {
  assert.deepEqual(TEXT_SIZES.map(s => s.label), ['小', '标准', '大', '特大']);
  assert.equal(rootScale('standard', 1), 1);
  assert.ok(rootScale('small', 1) < 1 && rootScale('large', 1) > 1 && rootScale('xlarge', 1) > rootScale('large', 1));
  for (const v of ['small', 'standard', 'large', 'xlarge']) assert.ok(isTextSize(v));
  for (const v of [null, undefined, '', 'huge', 1, {}, '__proto__', 'toString']) assert.ok(!isTextSize(v), String(v));
});

test('UI4-P2-5 宿主倍率（AppInfo.textScale，可选）：只认有限正数并夹在范围内，其余一律当 1', () => {
  assert.equal(hostScale({ textScale: 2 }), 2);
  assert.equal(hostScale({ textScale: 1.35 }), 1.35);
  for (const bad of [null, undefined, {}, { textScale: NaN }, { textScale: Infinity }, { textScale: '2' }, { textScale: -1 }, { textScale: 0 }]) assert.equal(hostScale(bad), 1, JSON.stringify(bad));
  assert.equal(hostScale({ textScale: 0.3 }), SCALE_MIN);
  assert.equal(hostScale({ textScale: 40 }), SCALE_MAX);
});

test('UI4-P2-5 根倍率性质：恒在 [SCALE_MIN, SCALE_MAX]，对宿主倍率单调不减，结果最多 3 位小数', () => {
  const r = rng(7);
  const ids = TEXT_SIZES.map(s => s.id);
  for (let i = 0; i < 5000; i++) {
    const id = ids[Math.floor(r() * ids.length)]!;
    const a = r() * 4, b = a + r();
    const x = rootScale(id, hostScale({ textScale: a })), y = rootScale(id, hostScale({ textScale: b }));
    assert.ok(x >= SCALE_MIN && x <= SCALE_MAX && y >= x, `${id} ${a} ${b} → ${x} ${y}`);
    assert.equal(Math.round(x * 1000) / 1000, x);
  }
});
