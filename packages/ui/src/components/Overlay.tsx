// 浮层：移动端底部 sheet（可下拉关闭）、桌面居中对话框、确认框、锚定菜单。统一由 OverlayHost 渲染在根部。
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { overlays, openOverlay, closeOverlay, type OverlayItem } from '../app/overlay.ts';
import { isMobile } from '../app/context.ts';
import type { IconName } from '../tokens.ts';
import { Icon } from './Icon.tsx';
import { Button, IconButton } from './Button.tsx';
import { ErrorBoundary } from './ErrorBoundary.tsx';

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

/** 打开 sheet：content 可以是组件（读 signals 自动更新）。返回关闭函数与结果 Promise。 */
export function openSheet<T = unknown>(o: { title?: string; label?: string; wide?: boolean; dismissible?: boolean; content: (close: (v?: T) => void) => ComponentChildren }) {
  return openOverlay<T>({ kind: 'sheet', ...(o.title ? { title: o.title } : {}), ...(o.label ? { label: o.label } : {}), ...(o.wide ? { wide: true } : {}), dismissible: o.dismissible ?? true, render: o.content as OverlayItem['render'] });
}

/** 确认对话框：resolve true/false。 */
export async function confirmDialog(o: { title: string; message?: ComponentChildren; confirm?: string; cancel?: string; danger?: boolean }): Promise<boolean> {
  const r = openOverlay<boolean>({
    kind: 'dialog', title: o.title, dismissible: true,
    render: close => (
      <>
        {o.message && <p class="dialog-msg t-callout">{o.message}</p>}
        <div class="dialog-actions">
          {/* UI4-P3-1：危险操作默认聚焦「取消」，连按 Enter 不会误删；其余确认框聚焦主按钮 */}
          <Button variant="secondary" autoFocus={!!o.danger} onClick={() => close(false)}>{o.cancel ?? '取消'}</Button>
          <Button variant={o.danger ? 'danger' : 'primary'} autoFocus={!o.danger} onClick={() => close(true)}>{o.confirm ?? '确定'}</Button>
        </div>
      </>
    ),
  });
  return (await r.result) === true;
}

export interface MenuItem<T = string> { value: T; label: string; icon?: IconName; danger?: boolean; checked?: boolean; disabled?: boolean; hint?: string }
/** 锚定菜单（触屏设备上以 action sheet 呈现）。resolve 选中的 value 或 undefined。 */
export function openMenu<T = string>(anchor: Element | null, items: MenuItem<T>[], label = '菜单'): Promise<T | undefined> {
  const r = openOverlay<T>({
    kind: isMobile.value ? 'sheet' : 'menu', label, dismissible: true, anchor: anchor?.getBoundingClientRect() ?? null,
    render: close => (
      <div class="menu" role="menu" aria-label={label} onKeyDown={e => {
        const els = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('[role=menuitem]:not([disabled]),[role=menuitemradio]:not([disabled])')];
        const i = els.indexOf(document.activeElement as HTMLElement);
        if (e.key === 'ArrowDown') { e.preventDefault(); els[(i + 1) % els.length]?.focus(); }
        if (e.key === 'ArrowUp') { e.preventDefault(); els[(i - 1 + els.length) % els.length]?.focus(); }
        if (e.key === 'Home') { e.preventDefault(); els[0]?.focus(); }
        if (e.key === 'End') { e.preventDefault(); els[els.length - 1]?.focus(); }
      }}>
        {items.map(it => (
          <button type="button" role={it.checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={it.checked === undefined ? undefined : it.checked ? 'true' : 'false'}
            class={'menu-item' + (it.danger ? ' menu-danger' : '') + (it.checked ? ' menu-checked' : '')} disabled={it.disabled} onClick={() => close(it.value)}>
            {it.icon ? <Icon name={it.icon} size="sm" /> : it.checked !== undefined ? <span class="menu-check">{it.checked ? <Icon name="check" size="sm" /> : null}</span> : null}
            <span class="menu-label">{it.label}</span>
            {it.hint && <span class="menu-hint t-footnote">{it.hint}</span>}
          </button>
        ))}
      </div>
    ),
  });
  return r.result as Promise<T | undefined>;
}

function placeMenu(el: HTMLElement, a: DOMRect) {
  const r = el.getBoundingClientRect(), vw = innerWidth, vh = innerHeight, m = 8;
  let top = a.bottom + 6, left = Math.min(Math.max(m, a.left), vw - r.width - m);
  if (top + r.height > vh - m) top = Math.max(m, a.top - r.height - 6);
  el.style.top = top + 'px';
  el.style.left = left + 'px';
  el.style.transformOrigin = top < a.top ? 'bottom left' : 'top left';
}

function Layer({ o, top }: { o: OverlayItem; top: boolean }) {
  const panel = useRef<HTMLDivElement>(null);
  const openedAt = useRef(performance.now());
  const close = (v?: unknown) => closeOverlay(o.id, v);
  useEffect(() => {
    const el = panel.current;
    if (!el) return;
    if (o.kind === 'menu' && o.anchor) placeMenu(el, o.anchor);
    // useEffect 在绘制之后才运行：焦点若已在浮层里（用户/测试已点进某个输入框），不要再抢回到第一个输入框
    if (el.contains(document.activeElement)) return;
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
  // 移动端 sheet 下拉关闭
  const drag = useRef<{ y: number; t: number; dy: number } | null>(null);
  const onDown = (e: PointerEvent) => { if (o.kind !== 'sheet' || !o.dismissible || e.pointerType === 'mouse') return; drag.current = { y: e.clientY, t: e.timeStamp, dy: 0 }; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); };
  const onMove = (e: PointerEvent) => { const d = drag.current; if (!d || !panel.current) return; d.dy = Math.max(0, e.clientY - d.y); panel.current.style.transform = `translateY(${d.dy}px)`; panel.current.style.transition = 'none'; };
  const onUp = (e: PointerEvent) => {
    const d = drag.current; drag.current = null;
    if (!d || !panel.current) return;
    panel.current.style.transition = '';
    const v = d.dy / Math.max(1, e.timeStamp - d.t);
    if (d.dy > 120 || (d.dy > 40 && v > 0.6)) close(); else panel.current.style.transform = '';
  };
  const titleId = 'ov-title-' + o.id;
  return (
    <div class={`layer layer-${o.kind}${o.closing ? ' closing' : ''}`} data-top={top ? '' : undefined} onKeyDown={onKey}>
      <div class="scrim" onClick={() => { if (o.dismissible && performance.now() - openedAt.current > 350) close(); }} aria-hidden="true" />
      <div ref={panel} class={`panel panel-${o.kind}${o.wide ? ' panel-wide' : ''}`} role={o.kind === 'menu' ? undefined : o.kind === 'dialog' ? 'alertdialog' : 'dialog'} aria-modal={o.kind === 'menu' ? undefined : 'true'}
        aria-labelledby={o.title ? titleId : undefined} aria-label={o.title ? undefined : o.label} tabIndex={-1}>
        {o.kind === 'sheet' && <div class="sheet-grip" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}><span /></div>}
        {o.title && (o.kind === 'sheet'
          ? <header class="sheet-head" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}><h2 id={titleId} class="t-title2">{o.title}</h2>{o.dismissible && <IconButton icon="close" label="关闭" onClick={() => close()} />}</header>
          : <h2 id={titleId} class="dialog-title t-title3">{o.title}</h2>)}
        <div class={o.kind === 'sheet' ? 'sheet-body' : o.kind === 'dialog' ? 'dialog-body' : ''}><ErrorBoundary compact where="这个窗口" {...(o.dismissible ? { exit: { label: '关闭', run: () => close() } } : {})}><OverlayBody o={o} close={close} /></ErrorBoundary></div>
      </div>
    </div>
  );
}

/** 浮层内容单独成一个组件：render() 里抛的异常才会落在上面的错误边界里（而不是 Layer 自己）。 */
function OverlayBody({ o, close }: { o: OverlayItem; close(v?: unknown): void }) { return <>{o.render(close)}</>; }

export function OverlayHost() {
  const list = overlays.value;
  const live = list.filter(o => !o.closing);
  // 有浮层（含菜单）时让背景 inert：读屏、Tab 与指针都进不去背景
  useLayoutEffect(() => {
    document.getElementById('shell')?.toggleAttribute('inert', live.length > 0);
  }, [live.length]);
  if (!list.length) return null;
  return <div class="overlays">{list.map((o, i) => <Layer key={o.id} o={o} top={i === list.length - 1} />)}</div>;
}
