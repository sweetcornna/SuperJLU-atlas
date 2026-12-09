// 弹簧动效引擎：阻尼谐振子解析解 + Web Animations 合成层关键帧（只动 transform / opacity，不占主线程）。
// 可打断：新动画从当前位置与当前速度接着走；可跟手：手势松开时把指速交给弹簧。参数为 response（秒）+ damping（阻尼比），
// 与 SwiftUI / UIKit 的 spring(response:dampingFraction:) 同义；各平台预设来自 tokens.json 的 motion.spring。
import { spring as PRESET } from '../tokens.ts';
import { platform } from './context.ts';

export interface Spring { response: number; damping: number }
export type SpringName = keyof typeof PRESET.ios;
export interface Vals { x?: number; y?: number; s?: number; o?: number }
type Full = Required<Vals>;
type Fn = (t: number) => [number, number];
const KEYS = ['x', 'y', 's', 'o'] as const;
const ID: Full = { x: 0, y: 0, s: 1, o: 1 };
const EPS: Full = { x: 0.4, y: 0.4, s: 0.002, o: 0.004 };

/** 当前平台的弹簧预设（iOS / Android / 桌面三套手感）。 */
export function springOf(name: SpringName): Spring {
  const p = platform.value;
  return (p === 'ios' ? PRESET.ios : p === 'android' ? PRESET.android : PRESET.desktop)[name];
}
export const reduced = () => document.documentElement.hasAttribute('data-reduce-motion') || matchMedia('(prefers-reduced-motion: reduce)').matches;

/** d(t)、d'(t)：离目标的位移与速度（单位/秒），d(0)=d0，d'(0)=v0。 */
export function solve(sp: Spring, d0: number, v0: number): Fn {
  const w = (2 * Math.PI) / sp.response, z = sp.damping;
  if (z < 1) {
    const wd = w * Math.sqrt(1 - z * z), B = (v0 + z * w * d0) / wd;
    return t => { const e = Math.exp(-z * w * t), c = Math.cos(wd * t), s = Math.sin(wd * t); return [e * (d0 * c + B * s), e * ((B * wd - z * w * d0) * c - (d0 * wd + z * w * B) * s)]; };
  }
  if (z === 1) { const B = v0 + w * d0; return t => { const e = Math.exp(-w * t); return [e * (d0 + B * t), e * (B - w * (d0 + B * t))]; }; }
  const r = w * Math.sqrt(z * z - 1), r1 = -z * w + r, r2 = -z * w - r, C1 = (v0 - r2 * d0) / (r1 - r2), C2 = d0 - C1;
  return t => { const a = Math.exp(r1 * t), b = Math.exp(r2 * t); return [C1 * a + C2 * b, C1 * r1 * a + C2 * r2 * b]; };
}

const tf = (v: Full) => (v.x || v.y ? `translate3d(${v.x}px,${v.y}px,0)` : '') + (v.s !== 1 ? ` scale(${v.s})` : '');
function paint(el: HTMLElement, v: Full) { el.style.transform = tf(v).trim(); el.style.opacity = v.o === 1 ? '' : String(v.o); }

interface Run { anim: Animation; fns: Partial<Record<keyof Full, Fn>>; to: Full; end(ok: boolean): void }
const runs = new WeakMap<HTMLElement, Run>();
const rest = new WeakMap<HTMLElement, Full>();

/** 元素此刻的值与速度（动画进行中按解析解求，精确到帧）。 */
export function read(el: HTMLElement): { v: Full; vel: Full } {
  const r = runs.get(el), base = { ...(rest.get(el) ?? ID) }, vel = { x: 0, y: 0, s: 0, o: 0 };
  if (!r) return { v: base, vel };
  const t = Math.max(0, Number(r.anim.currentTime ?? 0)) / 1000, v = { ...r.to };
  for (const k of KEYS) { const f = r.fns[k]; if (f) { const [d, dv] = f(t); v[k] = r.to[k] + d; vel[k] = dv; } }
  return { v, vel };
}

function stop(el: HTMLElement, commit?: Full) {
  const r = runs.get(el);
  if (r) { runs.delete(el); r.anim.cancel(); r.end(false); }
  if (commit) { rest.set(el, commit); paint(el, commit); }
}

/** 立即设值（跟手拖动时每帧调用），会打断正在进行的动画。 */
export function set(el: HTMLElement, v: Vals) {
  const cur = runs.has(el) ? read(el).v : { ...(rest.get(el) ?? ID) };
  stop(el, { ...cur, ...v });
}
/** 停下并回到原位（无位移、无缩放、不透明）。 */
export const clear = (el: HTMLElement) => stop(el, { ...ID });

/** 弹簧过渡到 to。from / velocity 缺省取当前值与当前速度（打断时速度连续）。resolve true = 走完，false = 被打断。 */
export function animate(el: HTMLElement, to: Vals, o: { spring?: SpringName | Spring; from?: Vals; velocity?: Vals } = {}): Promise<boolean> {
  const now = read(el), from: Full = { ...now.v, ...o.from }, vel: Full = { ...now.vel, ...o.velocity }, target: Full = { ...from, ...to };
  if (reduced()) { stop(el, target); return Promise.resolve(true); }
  const sp = typeof o.spring === 'object' ? o.spring : springOf(o.spring ?? 'snap');
  const fns: Run['fns'] = {};
  for (const k of KEYS) if (Math.abs(from[k] - target[k]) > EPS[k] || Math.abs(vel[k]) > EPS[k] * 10) fns[k] = solve(sp, from[k] - target[k], vel[k]);
  // 走到所有通道都停稳为止（上限 3 秒），按 60 Hz 采样成关键帧；合成器在关键帧之间线性插值，120 Hz 屏同样平滑
  const step = 1 / 60, frames: Keyframe[] = [];
  let T = 0;
  for (; T < 3; T += step) {
    const v = { ...target };
    let still = true;
    for (const k of KEYS) { const f = fns[k]; if (f) { const [d, dv] = f(T); v[k] += d; if (Math.abs(d) > EPS[k] || Math.abs(dv) > EPS[k] * 10) still = false; } }
    frames.push({ transform: tf(v) || 'none', opacity: v.o });
    if (still && T > 0) break;
  }
  frames.push({ transform: tf(target) || 'none', opacity: target.o });
  stop(el);
  if (frames.length < 3) { stop(el, target); return Promise.resolve(true); }
  return new Promise(resolve => {
    const anim = el.animate(frames, { duration: T * 1000, easing: 'linear', fill: 'forwards' });
    const run: Run = { anim, fns, to: target, end: resolve };
    runs.set(el, run);
    anim.onfinish = () => { if (runs.get(el) === run) { runs.delete(el); rest.set(el, target); paint(el, target); anim.cancel(); resolve(true); } };
  });
}

/** 手势速度：最近 100 ms 的指针采样（像素 / 秒）。 */
export function tracker() {
  let pts: [number, number, number][] = [];
  return {
    add(x: number, y: number, t: number) { pts.push([x, y, t]); while (pts.length > 2 && t - pts[0]![2] > 100) pts.shift(); },
    v(): [number, number] { if (pts.length < 2) return [0, 0]; const a = pts[0]!, b = pts[pts.length - 1]!, dt = Math.max(8, b[2] - a[2]) / 1000; return [(b[0] - a[0]) / dt, (b[1] - a[1]) / dt]; },
    reset() { pts = []; },
  };
}
/** 越界阻尼（与 UIScrollView 同一公式）：over 越过边界的位移，dim 维度长度。 */
export const rubber = (over: number, dim: number) => Math.sign(over) * (1 - 1 / ((Math.abs(over) * 0.55) / dim + 1)) * dim;
/** 按速度预估的惯性落点（UIScrollView 正常减速率 0.998/ms）。 */
export const project = (v: number) => ((v / 1000) * 0.998) / (1 - 0.998);
