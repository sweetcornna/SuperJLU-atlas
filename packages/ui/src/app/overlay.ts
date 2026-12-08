// 浮层栈：sheet / 对话框 / 菜单统一管理（焦点恢复、Esc/返回键关闭、背景 inert）。
import { signal } from '@preact/signals';
import type { ComponentChildren } from 'preact';

export type OverlayKind = 'sheet' | 'dialog' | 'menu';
export interface OverlayItem {
  id: number;
  kind: OverlayKind;
  title?: string;
  render: (close: (v?: unknown) => void) => ComponentChildren;
  dismissible: boolean;
  anchor?: DOMRect | null;
  resolve: (v: unknown) => void;
  restoreFocus: Element | null;
  closing?: boolean;
  label?: string;
  wide?: boolean;
}
export const overlays = signal<OverlayItem[]>([]);
let seq = 0;

export function openOverlay<T = unknown>(o: Omit<OverlayItem, 'id' | 'resolve' | 'restoreFocus'>): { close(v?: T): void; result: Promise<T | undefined> } {
  const id = ++seq;
  let resolve!: (v: unknown) => void;
  const result = new Promise<T | undefined>(r => { resolve = r as (v: unknown) => void; });
  overlays.value = [...overlays.value, { ...o, id, resolve, restoreFocus: typeof document === 'object' ? document.activeElement : null }];
  return { close: (v?: T) => closeOverlay(id, v), result };
}
/** 先播放离场动画（closing=true），再移除；reduce motion 下立即移除。 */
export function closeOverlay(id: number, v?: unknown) {
  const item = overlays.value.find(o => o.id === id);
  if (!item || item.closing) return;
  overlays.value = overlays.value.map(o => (o.id === id ? { ...o, closing: true } : o));
  const done = () => {
    overlays.value = overlays.value.filter(o => o.id !== id);
    item.resolve(v);
    const f = item.restoreFocus as HTMLElement | null;
    if (f && typeof f.focus === 'function' && document.contains(f)) f.focus({ preventScroll: true });
  };
  const reduce = document.documentElement.hasAttribute('data-reduce-motion') || matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduce) done(); else setTimeout(done, item.kind === 'sheet' ? 260 : 140);
}
/** 关掉最上层可关闭的浮层；返回是否处理了。 */
export function closeTop(): boolean {
  const live = overlays.value.filter(o => !o.closing);
  const top = live[live.length - 1];
  if (!top) return false;
  if (top.dismissible) closeOverlay(top.id);
  return true;
}
export const anyOverlay = () => overlays.value.some(o => !o.closing);
