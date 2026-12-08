import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarize, pick } from '../lib/stats.mjs';

test('summarize：中位数/最小/最大/均值/p90，忽略非数', () => {
  assert.deepEqual(summarize([5, 1, 3, null, NaN, 'x']), { n: 3, median: 3, min: 1, max: 5, mean: 3, p90: 5 });
  assert.equal(summarize([]), null);
  assert.equal(summarize([1, 2, 3, 4]).median, 3); // 偶数个取上中位（与 p90 同一取整规则）
  for (let k = 0; k < 200; k++) { const xs = Array.from({ length: 1 + (k % 17) }, (_, i) => ((i * 7919 + k) % 101) / 3); const s = summarize(xs); assert.ok(s.min <= s.median && s.median <= s.max && s.min <= s.mean && s.mean <= s.max && s.median <= s.p90); }
});
test('pick：按点路径取值，中途遇到 null/undefined 原样返回', () => {
  assert.deepEqual(pick([{ a: { b: 1 } }, { a: null }, {}], 'a.b'), [1, null, undefined]);
});
