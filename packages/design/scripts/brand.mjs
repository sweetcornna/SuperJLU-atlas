// 品牌标志压缩：把 assets/brand/superjlu-mark.svg（potrace 描摹，~16 KB）展平成折线并做 Ramer–Douglas–Peucker 简化，
// 得到同形、可内联进首屏的紧凑路径（~1–2 KB）。零依赖；结果由 gen.mjs 写入 generated/brand-mark.svg。
// 只支持 potrace 输出用到的命令（M/L/H/V/C/S/Q/T/Z 及小写），不支持 A。

const NUM = /[MmLlHhVvCcSsQqTtZz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;
const ARITY = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, Z: 0 };

/** 解析 path d，返回子路径数组，每个子路径是展平后的点列 [[x,y],...]（源坐标）。 */
export function flattenPath(d, tolerance = 4) {
  const tokens = d.match(NUM) ?? [];
  const rings = [];
  let ring = null, cmd = '', i = 0, x = 0, y = 0, sx = 0, sy = 0, cx = 0, cy = 0, qx = 0, qy = 0, prev = '';
  const push = (px, py) => { ring.push([px, py]); x = px; y = py; };
  const cubic = (x1, y1, x2, y2, x3, y3) => {
    const len = Math.hypot(x1 - x, y1 - y) + Math.hypot(x2 - x1, y2 - y1) + Math.hypot(x3 - x2, y3 - y2);
    const n = Math.max(2, Math.min(32, Math.ceil(len / (tolerance * 6))));
    const x0 = x, y0 = y;
    for (let k = 1; k <= n; k++) {
      const t = k / n, u = 1 - t;
      push(u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
        u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3);
    }
  };
  while (i < tokens.length) {
    const t = tokens[i];
    if (/[a-zA-Z]/.test(t)) { cmd = t; i++; if (cmd === 'Z' || cmd === 'z') { if (ring && ring.length) { x = sx; y = sy; } prev = 'Z'; continue; } }
    else if (!cmd) throw new Error('path 必须以命令开头');
    const up = cmd.toUpperCase(), rel = cmd !== up, n = ARITY[up];
    if (n === undefined) throw new Error('不支持的 path 命令 ' + cmd);
    if (n === 0) throw new Error('Z 之后不能直接跟数字');
    const a = tokens.slice(i, i + n).map(Number);
    if (a.length < n || a.some(Number.isNaN)) throw new Error('path 参数不足');
    i += n;
    const ox = rel ? x : 0, oy = rel ? y : 0;
    switch (up) {
      case 'M':
        ring = []; rings.push(ring); push(a[0] + ox, a[1] + oy); sx = x; sy = y;
        cmd = rel ? 'l' : 'L'; break;
      case 'L': push(a[0] + ox, a[1] + oy); break;
      case 'H': push(a[0] + (rel ? x : 0), y); break;
      case 'V': push(x, a[0] + (rel ? y : 0)); break;
      case 'C': cx = a[2] + ox; cy = a[3] + oy; cubic(a[0] + ox, a[1] + oy, cx, cy, a[4] + ox, a[5] + oy); break;
      case 'S': {
        const rx = /[CS]/.test(prev) ? 2 * x - cx : x, ry = /[CS]/.test(prev) ? 2 * y - cy : y;
        cx = a[0] + ox; cy = a[1] + oy; cubic(rx, ry, cx, cy, a[2] + ox, a[3] + oy); break;
      }
      case 'Q': case 'T': {
        let x1, y1, ex, ey;
        if (up === 'Q') { x1 = a[0] + ox; y1 = a[1] + oy; ex = a[2] + ox; ey = a[3] + oy; }
        else { x1 = /[QT]/.test(prev) ? 2 * x - qx : x; y1 = /[QT]/.test(prev) ? 2 * y - qy : y; ex = a[0] + ox; ey = a[1] + oy; }
        qx = x1; qy = y1;
        cubic(x + 2 / 3 * (x1 - x), y + 2 / 3 * (y1 - y), ex + 2 / 3 * (x1 - ex), ey + 2 / 3 * (y1 - ey), ex, ey); break;
      }
    }
    prev = up;
  }
  return rings.filter(r => r.length > 2);
}

function rdp(pts, eps) {
  if (pts.length < 3) return pts.slice();
  const [ax, ay] = pts[0], [bx, by] = pts[pts.length - 1];
  const dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy) || 1;
  let max = -1, idx = 0;
  for (let k = 1; k < pts.length - 1; k++) {
    const [px, py] = pts[k];
    const dist = L === 1 && dx === 0 && dy === 0 ? Math.hypot(px - ax, py - ay) : Math.abs(dy * px - dx * py + bx * ay - by * ax) / L;
    if (dist > max) { max = dist; idx = k; }
  }
  if (max <= eps) return [pts[0], pts[pts.length - 1]];
  return rdp(pts.slice(0, idx + 1), eps).slice(0, -1).concat(rdp(pts.slice(idx), eps));
}

/** 简化闭合环：先按离起点最远的点切成两段，分别 RDP。 */
export function simplifyRing(ring, eps) {
  let far = 0, best = -1;
  for (let k = 1; k < ring.length; k++) { const d = Math.hypot(ring[k][0] - ring[0][0], ring[k][1] - ring[0][1]); if (d > best) { best = d; far = k; } }
  const a = rdp(ring.slice(0, far + 1), eps), b = rdp(ring.slice(far).concat([ring[0]]), eps);
  return a.slice(0, -1).concat(b.slice(0, -1));
}

/** 把点环写成紧凑的相对坐标 path（整数）。 */
export function ringsToPath(rings) {
  let out = '';
  for (const ring of rings) {
    const pts = ring.map(([px, py]) => [Math.round(px), Math.round(py)]).filter((p, k, arr) => !k || p[0] !== arr[k - 1][0] || p[1] !== arr[k - 1][1]);
    if (pts.length < 3) continue;
    let [px, py] = pts[0];
    out += 'M' + px + ' ' + py + 'l';
    const parts = [];
    for (const [qx2, qy2] of pts.slice(1)) { parts.push(qx2 - px, qy2 - py); px = qx2; py = qy2; }
    out += parts.join(' ').replace(/ -/g, '-') + 'z';
  }
  return out;
}

/** 输入原始 SVG 文本，输出紧凑 SVG（viewBox 0 0 1024 1024，fill=currentColor）。 */
export function compactMark(svg, eps = 1.6) {
  const m = /<g transform="translate\(0 1024\) scale\(\.1 -\.1\)"[^>]*>\s*<path d="([^"]+)"/.exec(svg);
  if (!m) throw new Error('未识别的品牌 SVG 结构（期望 potrace 输出）');
  const rings = flattenPath(m[1]).map(r => r.map(([px, py]) => [px * 0.1, 1024 - py * 0.1]));
  const simple = rings.map(r => simplifyRing(r, eps)).filter(r => r.length > 2);
  return { rings, simple, svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" role="img" aria-label="SuperJLU"><path fill="currentColor" d="' + ringsToPath(simple) + '"/></svg>\n' };
}
