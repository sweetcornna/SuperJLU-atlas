// 浮层：移动端底部 sheet（可下拉关闭）、桌面居中对话框、确认框、锚定菜单。统一由 OverlayHost 渲染在根部。
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect } from 'preact/hooks';
import { signal } from '@preact/signals';
import { overlays, openOverlay, type OverlayItem } from '../app/overlay.ts';
import { isMobile } from '../app/context.ts';
import type { IconName } from '../tokens.ts';
import { Icon } from './Icon.tsx';
import { Button } from './Button.tsx';

/** 打开 sheet：content 可以是组件（读 signals 自动更新）。返回关闭函数与结果 Promise。 */
export function openSheet<T = unknown>(o: { title?: string; label?: string; wide?: boolean; dismissible?: boolean; detents?: boolean; action?: OverlayItem['action']; content: (close: (v?: T) => void) => ComponentChildren }) {
  return openOverlay<T>({ kind: 'sheet', ...(o.title ? { title: o.title } : {}), ...(o.label ? { label: o.label } : {}), ...(o.wide ? { wide: true } : {}), ...(o.detents ? { detents: true } : {}), ...(o.action ? { action: o.action } : {}), dismissible: o.dismissible ?? true, render: o.content as OverlayItem['render'] });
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

type LayerC = typeof import('./OverlayLayer.tsx').Layer;
const LayerImpl = signal<LayerC | null>(null);
let loading: Promise<void> | undefined;
/** 加载浮层实现（懒加载块）；重复调用复用同一个 Promise。 */
export const loadOverlayLayer = () => (loading ??= import('./OverlayLayer.tsx').then(m => { LayerImpl.value = m.Layer; }));

export function OverlayHost() {
  const list = overlays.value;
  const live = list.filter(o => !o.closing);
  // 有浮层（含菜单）时让背景 inert：读屏、Tab 与指针都进不去背景
  useLayoutEffect(() => {
    document.getElementById('shell')?.toggleAttribute('inert', live.length > 0);
  }, [live.length]);
  // 首帧之后空闲时预取浮层实现，第一次点开 sheet / 菜单不用等
  useEffect(() => { const t = setTimeout(() => void loadOverlayLayer(), 600); return () => clearTimeout(t); }, []);
  if (!list.length) return null;
  const Layer = LayerImpl.value;
  if (!Layer) { void loadOverlayLayer(); return null; }
  return <div class="overlays">{list.map((o, i) => <Layer key={o.id} o={o} top={i === list.length - 1} />)}</div>;
}
