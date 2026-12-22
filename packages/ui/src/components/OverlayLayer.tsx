// 浮层的一层（sheet / 对话框 / 菜单）：入场与关闭的弹簧动画、两档 sheet 的跟手拖动、焦点管理。
// 首屏用不到，单独成懒加载块（OverlayHost 在空闲时预取，第一次打开浮层前一般已经加载好）。
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { closeOverlay, finishOverlay, type OverlayItem } from '../app/overlay.ts';
import { isMobile, haptic } from '../app/context.ts';
import { animate, set, read, tracker, rubber, project } from '../app/motion.ts';
import { gesture } from '../tokens.ts';
import { Icon } from './Icon.tsx';
import { Button, IconButton } from './Button.tsx';
import { ErrorBoundary } from './ErrorBoundary.tsx';

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

function placeMenu(el: HTMLElement, a: DOMRect) {
  // 靠右的按钮让菜单右缘对齐按钮右缘，从那个角展开
  const w = el.offsetWidth, h = el.offsetHeight, vw = innerWidth, vh = innerHeight, m = 8, end = a.left + a.width / 2 > vw / 2;
  let top = a.bottom + 6;
  if (top + h > vh - m) top = Math.max(m, a.top - h - 6);
  el.style.top = top + 'px';
  el.style.left = Math.max(m, Math.min(end ? a.right - w : a.left, vw - w - m)) + 'px';
  el.style.transformOrigin = (top < a.top ? 'bottom ' : 'top ') + (end ? 'right' : 'left');
}

export function Layer({ o, top }: { o: OverlayItem; top: boolean }) {
  const panel = useRef<HTMLDivElement>(null), scrim = useRef<HTMLDivElement>(null);
  const openedAt = useRef(performance.now());
  // sheet 的停靠位（translateY）：0 = 完全展开；medium = 中等高度；height = 收起
  const stops = useRef({ medium: 0, height: 0 });
  const close = (v?: unknown) => closeOverlay(o.id, v);
  const sheet = o.kind === 'sheet' && isMobile.value;
  useLayoutEffect(() => {
    const el = panel.current, sc = scrim.current;
    if (!el || !sc) return;
    if (sheet) {
      const h = el.offsetHeight, vh = el.parentElement!.clientHeight, mid = Math.round(vh * gesture.sheetMedium);
      stops.current = { medium: o.detents && h > mid + 48 ? h - mid : 0, height: h };
      set(el, { y: h });
      void animate(el, { y: stops.current.medium }, { spring: 'sheet' });
    } else if (o.kind === 'menu') {
      if (o.anchor) placeMenu(el, o.anchor);
      set(el, { s: isMobile.value ? 0.8 : 0.96, o: 0 });
      void animate(el, { s: 1, o: 1 }, { spring: 'fade' });
    } else {
      set(el, { s: 0.94, o: 0 });
      void animate(el, { s: 1, o: 1 }, { spring: 'sheet' });
    }
    set(sc, { o: 0 });
    void animate(sc, { o: 1 }, { spring: 'fade' });
  }, []);
  // 离场：sheet 沿当前速度滑出；对话框 / 菜单缩小淡出。动画结束才真正移除（finishOverlay）
  useEffect(() => {
    if (!o.closing) return;
    const el = panel.current, sc = scrim.current;
    if (!el || !sc) { finishOverlay(o.id); return; }
    const out = sheet ? animate(el, { y: stops.current.height || el.offsetHeight }, { spring: 'nav' })
      : animate(el, { s: o.kind === 'menu' ? 1 : 0.97, o: 0 }, { spring: 'fade' });
    void animate(sc, { o: 0 }, { spring: 'fade' });
    void out.then(() => finishOverlay(o.id));
  }, [o.closing]);
  useLayoutEffect(() => {
    const el = panel.current;
    if (!el) return;
    // 首次绘制前就聚焦：⌘K 之后马上打字不丢第一个字母。焦点若已在浮层里，不要再抢回到第一个输入框
    if (el.contains(document.activeElement)) return;
    const picked = o.kind === 'menu' ? el.querySelector<HTMLElement>('[role=menuitemradio][aria-checked=true]') : null;
    if (picked) { picked.focus({ preventScroll: true }); picked.scrollIntoView({ block: 'nearest' }); return; } // 单选菜单从当前项开始（周次这类长列表直接看到它）
    const first = el.querySelector<HTMLElement>('[autofocus],' + (o.kind === 'menu' ? '[role^=menuitem]' : 'input,textarea,select') ) ?? el;
    first.focus({ preventScroll: true });
  }, []);
  // 焦点困在最上层浮层内
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Tab' || !panel.current) return;
    const els = [...panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(x => x.offsetParent !== null);
    if (!els.length) { e.preventDefault(); return; }
    const f = els[0]!, l = els[els.length - 1]!;
    if (e.shiftKey && document.activeElement === f) { e.preventDefault(); l.focus(); }
    else if (!e.shiftKey && document.activeElement === l) { e.preventDefault(); f.focus(); }
  };
  // 移动端 sheet：跟手拖动（把手、标题栏，或内容已滚到顶时向下拖），松手按位置 + 速度落到最近的停靠位
  const drag = useRef<{ y0: number; from: number; vt: ReturnType<typeof tracker> } | null>(null);
  const begin = (y: number) => { const el = panel.current; if (!el) return; drag.current = { y0: y, from: read(el).v.y, vt: tracker() }; };
  const follow = (y: number, t: number) => {
    const d = drag.current, el = panel.current;
    if (!d || !el) return;
    d.vt.add(0, y, t);
    const raw = d.from + y - d.y0;
    set(el, { y: raw < 0 ? rubber(raw, el.offsetHeight) : raw });
    if (scrim.current) set(scrim.current, { o: Math.max(0, 1 - Math.max(0, raw - stops.current.medium) / Math.max(1, stops.current.height - stops.current.medium)) });
  };
  const release = () => {
    const d = drag.current, el = panel.current;
    drag.current = null;
    if (!d || !el) return;
    const vy = d.vt.v()[1], y = read(el).v.y, at = y + project(vy) * 0.25;
    const cands = [0, ...(stops.current.medium ? [stops.current.medium] : []), ...(o.dismissible ? [stops.current.height] : [])];
    const to = cands.reduce((a, b) => (Math.abs(b - at) < Math.abs(a - at) ? b : a));
    if (to === stops.current.height && o.dismissible) { close(); return; }
    if (to !== y) haptic('light');
    void animate(el, { y: to }, { spring: 'sheet', velocity: { y: vy } });
    if (scrim.current) void animate(scrim.current, { o: 1 }, { spring: 'fade' });
  };
  const onDown = (e: PointerEvent) => { if (!sheet || e.pointerType === 'mouse') return; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); begin(e.clientY); };
  const onMove = (e: PointerEvent) => follow(e.clientY, e.timeStamp);
  // 内容区：停在中档时上下拖都是拖 sheet（向上拉开到全高，像系统 sheet）；全高时已滚到顶且向下拖才接管（touch 事件才能逐次决定是否阻止滚动）
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const b = body.current;
    if (!b || !sheet) return;
    let y0 = 0, x0 = 0, mode: 'drag' | 'scroll' | null = null;
    const ts = (e: TouchEvent) => { y0 = e.touches[0]!.clientY; x0 = e.touches[0]!.clientX; mode = null; };
    const tm = (e: TouchEvent) => {
      const t = e.touches[0]!, dy = t.clientY - y0;
      if (mode === null && (Math.abs(dy) > 6 || Math.abs(t.clientX - x0) > 6)) {
        const vert = Math.abs(dy) > Math.abs(t.clientX - x0), mid = !!panel.current && read(panel.current).v.y > 1;
        mode = vert && (mid || (b.scrollTop <= 0 && dy > 0)) ? 'drag' : 'scroll';
        if (mode === 'drag') begin(t.clientY);
      }
      if (mode === 'drag') { e.preventDefault(); follow(t.clientY, e.timeStamp); }
    };
    const te = () => { if (mode === 'drag') release(); mode = null; };
    b.addEventListener('touchstart', ts, { passive: true });
    b.addEventListener('touchmove', tm, { passive: false });
    b.addEventListener('touchend', te);
    b.addEventListener('touchcancel', te);
    return () => { b.removeEventListener('touchstart', ts); b.removeEventListener('touchmove', tm); b.removeEventListener('touchend', te); b.removeEventListener('touchcancel', te); };
  }, []);
  // 键盘 / 读屏把焦点移到中档时露不出来的位置：先展开到全高
  const onFocusIn = (e: FocusEvent) => {
    const el = panel.current;
    if (!sheet || !el || e.target === el || read(el).v.y <= 1 || !stops.current.medium) return;
    // 按停在中档时的位置算（打开动画途中 sheet 还在往上走，此刻的矩形不算数）
    const r = (e.target as HTMLElement).getBoundingClientRect(), bottom = r.bottom - read(el).v.y + stops.current.medium;
    if (bottom > innerHeight - 8) void animate(el, { y: 0 }, { spring: 'sheet' });
  };
  const titleId = 'ov-title-' + o.id;
  const dragProps = { onPointerDown: onDown, onPointerMove: onMove, onPointerUp: release, onPointerCancel: release };
  return (
    <div class={`layer layer-${o.kind}${o.closing ? ' closing' : ''}`} data-top={top ? '' : undefined} onKeyDown={onKey}>
      <div ref={scrim} class="scrim" onClick={() => { if (o.dismissible && performance.now() - openedAt.current > 350) close(); }} aria-hidden="true" />
      <div ref={panel} onFocusIn={onFocusIn} class={`panel panel-${o.kind}${o.wide ? ' panel-wide' : ''}`} role={o.kind === 'menu' ? undefined : o.kind === 'dialog' ? 'alertdialog' : 'dialog'} aria-modal={o.kind === 'menu' ? undefined : 'true'}
        aria-labelledby={o.title ? titleId : undefined} aria-label={o.title ? undefined : o.label} tabIndex={-1}>
        {o.kind === 'sheet' && <div class="sheet-grip" {...dragProps}><span /></div>}
        {o.title && (o.kind === 'sheet'
          ? <header class="sheet-head" {...dragProps}><h2 id={titleId} class="t-title3">{o.title}</h2>
            <span class="sheet-tools">{o.action && <button type="button" class="sheet-action" onClick={() => o.action!.run(close)}>{o.action.label}</button>}
              {o.dismissible && <IconButton icon="close" label="关闭" size="sm" class="sheet-close" onClick={() => close()} />}</span>
          </header>
          : <h2 id={titleId} class="dialog-title t-title3">{o.title}</h2>)}
        <div ref={body} class={o.kind === 'sheet' ? 'sheet-body' : o.kind === 'dialog' ? 'dialog-body' : ''}><ErrorBoundary compact where="这个窗口" {...(o.dismissible ? { exit: { label: '关闭', run: () => close() } } : {})}><OverlayBody o={o} close={close} /></ErrorBoundary></div>
      </div>
    </div>
  );
}

/** 浮层内容单独成一个组件：render() 里抛的异常才会落在上面的错误边界里（而不是 Layer 自己）。 */
function OverlayBody({ o, close }: { o: OverlayItem; close(v?: unknown): void }) { return <>{o.render(close)}</>; }
