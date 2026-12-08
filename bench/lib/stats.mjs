// 统计小工具：中位数/最小/最大/均值/p90（输入毫秒数组）。
export function summarize(xs) {
  const a = xs.filter(x => typeof x === 'number' && Number.isFinite(x)).sort((p, q) => p - q);
  if (!a.length) return null;
  const q = p => a[Math.min(a.length - 1, Math.floor(p * (a.length - 1) + 0.5))];
  const r = x => Math.round(x * 100) / 100;
  return { n: a.length, median: r(q(0.5)), min: r(a[0]), max: r(a[a.length - 1]), mean: r(a.reduce((s, x) => s + x, 0) / a.length), p90: r(q(0.9)) };
}
export const pick = (objs, path) => objs.map(o => path.split('.').reduce((v, k) => (v == null ? v : v[k]), o));
