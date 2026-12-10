// 跟手翻周：横向拖动时上一周 / 下一周贴在当周两侧（绝对定位），条带 1:1 跟手（两端橡皮筋），松手按位移 + 速度弹簧落位；
// 动画途中再按住可以接住（从当前位置与速度继续）。触控板横向两指滑动同样跟手；按钮 / 方向键翻周走同一套弹簧。
// 竖向手势交给页面滚动（touch-action: pan-y）。动画播完才提交周次，提交后条带复位（同一帧，无闪烁）。
// 静止时只渲染当周一张表：首屏 DOM 不变大、辅助技术与审计看不到屏外内容；邻周只在要露出来时画、只画往那边的一张
// （横滑锁定方向时 / 点按钮翻页时）。减少动态效果时按钮与方向键直接换周，不画邻周。
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { animate, clear, read, set, tracker, rubber, reduced } from '../../app/motion.ts';
import { haptic } from '../../app/context.ts';
import { dragAxis, pageDecision } from './logic.ts';

export interface PagerCtl { flip(d: -1 | 1): void }

export function WeekPager({ week, total, ctl, onCommit, render }: { week: number; total: number; ctl: { current: PagerCtl | null }; onCommit(w: number): void; render(w: number, current: boolean): ComponentChildren }) {
  const box = useRef<HTMLDivElement>(null), strip = useRef<HTMLDivElement>(null);
  // 画了哪边的邻周：0 都没画 / -1 上一周 / 1 下一周 / 2 两边
  const [near, setNear] = useState<0 | -1 | 1 | 2>(0);
  const need = (off: number) => { const s = off < 0 ? 1 : off > 0 ? -1 : 0; if (s) setNear(n => (n === 0 ? s : n === s || n === 2 ? n : 2)); };
  const W = () => box.current?.clientWidth || innerWidth;
  // 翻页动画进行中的方向（连按方向键时先把这一页直接提交，再从新的一周播下一页）
  const busy = useRef<-1 | 1 | null>(null), queued = useRef<-1 | 1 | null>(null);
  // 周次变了（提交 / 外部跳周）：条带立即回到原位；有排队的翻页就接着播
  useLayoutEffect(() => {
    if (strip.current) clear(strip.current);
    const q = queued.current;
    queued.current = null;
    if (q && ((q < 0 && week > 1) || (q > 0 && week < total))) { setNear(q); go(q); }
  }, [week]);
  const lim = (off: number) => (off > 0 && week <= 1) || (off < 0 && week >= total) ? rubber(off, W()) : off;

  /** 落位：d = -1 上一周 / 1 下一周 / 0 回弹 */
  const go = (d: -1 | 0 | 1, v = 0) => {
    const el = strip.current;
    if (!el) return;
    busy.current = d || null;
    void animate(el, { x: -d * W() }, { spring: 'snap', velocity: { x: v } }).then(ok => {
      if (!ok) return;
      busy.current = null;
      if (d) { haptic('selection'); onCommit(week + d); }
      setNear(0);
    });
  };
  // 松手：拖过一半就翻；没过一半时够远够快的快划也翻；斜向、轻扫回弹（规则见 logic.ts 的 pageDecision）。
  // 距离按条带此刻离原位的位移算（翻页途中被接住再松手，按接住后的位置判断）；dy 是这次手势的纵向位移
  const settle = (dy: number, v: number, wheel = false) => {
    const dx = strip.current ? read(strip.current).v.x : 0;
    // 触控板横滑沿用旧版 140px 的翻周距离（桌面课表很宽，过半要滑很远）
    const d = pageDecision(dx, dy, v, wheel ? Math.min(W(), 280) : W());
    go(d < 0 && week <= 1 ? 0 : d > 0 && week >= total ? 0 : d, v);
  };
  ctl.current = {
    flip(d) {
      const b = busy.current;
      if (b) {
        // 上一页还在动：直接提交它，这一页排到新的一周之后再播
        const nw = week + b;
        if ((d < 0 && nw <= 1) || (d > 0 && nw >= total)) { haptic('warning'); return; }
        busy.current = null; queued.current = d;
        if (strip.current) clear(strip.current);
        onCommit(nw);
        return;
      }
      if ((d < 0 && week <= 1) || (d > 0 && week >= total)) { haptic('warning'); return; }
      if (reduced()) { haptic('selection'); onCommit(week + d); return; }
      setNear(d);
      go(d);
    },
  };

  // 触摸拖动
  const g = useRef<{ x: number; y: number; lx: number; ly: number; from: number; axis: 'x' | 'y' | null; vt: ReturnType<typeof tracker>; id: number } | null>(null);
  const down = (e: PointerEvent) => {
    if (e.pointerType === 'mouse' || !e.isPrimary || !strip.current) return;
    g.current = { x: e.clientX, y: e.clientY, lx: e.clientX, ly: e.clientY, from: read(strip.current).v.x, axis: null, vt: tracker(), id: e.pointerId };
    busy.current = null;
  };
  const move = (e: PointerEvent) => {
    const s = g.current, el = strip.current;
    if (!s || !el || e.pointerId !== s.id) return;
    const dx = e.clientX - s.x, dy = e.clientY - s.y;
    s.lx = e.clientX; s.ly = e.clientY;
    if (!s.axis) { s.axis = dragAxis(dx, dy); if (s.axis === 'x') box.current?.setPointerCapture(e.pointerId); }
    if (s.axis !== 'x') return;
    s.vt.add(e.clientX, 0, e.timeStamp);
    const off = lim(s.from + dx);
    need(off);
    set(el, { x: off });
  };
  const up = (e: PointerEvent) => {
    const s = g.current;
    if (!s || e.pointerId !== s.id) return;
    g.current = null;
    if (s.axis === 'x') { if (e.type === 'pointerup') settle(s.ly - s.y, s.vt.v()[0]); else go(0); }
    else if (strip.current && !read(strip.current).v.x) setNear(0);
  };

  // 触控板横向滚动：累计位移跟手，停 120 ms 视为松手（之后 450 ms 内的惯性滚动忽略）
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let idle: ReturnType<typeof setTimeout> | undefined, quietUntil = 0, pos = 0;
    const vt = tracker();
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaX) < Math.abs(e.deltaY) * 1.5 || e.ctrlKey || !strip.current) return;
      e.preventDefault();
      if (e.timeStamp < quietUntil) return;
      if (!idle) { pos = read(strip.current).v.x; vt.reset(); busy.current = null; }
      pos -= e.deltaX;
      vt.add(pos, 0, e.timeStamp);
      need(pos);
      set(strip.current, { x: lim(pos) });
      clearTimeout(idle);
      idle = setTimeout(() => { idle = undefined; quietUntil = performance.now() + 450; settle(0, vt.v()[0], true); }, 120);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => { el.removeEventListener('wheel', onWheel); clearTimeout(idle); };
  }, [week, total]);

  const page = (w: number, cls: string) => (
    <div class={'wk-page ' + cls} key={w} aria-hidden={cls ? 'true' : undefined} inert={cls ? true : undefined}>
      {w >= 1 && w <= total ? render(w, !cls) : null}
    </div>
  );
  return (
    <div class="wk-pager" ref={box} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
      <div class="wk-strip" ref={strip}>
        {(near === -1 || near === 2) && page(week - 1, 'prev')}
        {page(week, '')}
        {(near === 1 || near === 2) && page(week + 1, 'next')}
      </div>
    </div>
  );
}
