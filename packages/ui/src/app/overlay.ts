// 浮层栈：sheet / 对话框 / 菜单统一管理（焦点恢复、Esc/返回键关闭、背景 inert）。
import { signal } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import { reduced } from './motion.ts';

export type OverlayKind = 'sheet' | 'dialog' | 'menu' | 'ask';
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
  /** sheet 有中 / 大两档高度（内容高于屏幕一半时生效） */
  detents?: boolean;
  /** sheet 标题栏右侧的文字操作（例如「编辑」）；有它时不显示关闭按钮 */
  action?: { label: string; run(close: (v?: unknown) => void): void };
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
const finishers = new Map<number, () => void>();
/** 先播放离场动画（closing=true，由浮层组件的弹簧驱动，播完调用 finishOverlay），再移除；兜底 700 ms 后一定移除；减少动态效果时立即移除。 */
export function closeOverlay(id: number, v?: unknown) {
  const item = overlays.value.find(o => o.id === id);
  if (!item || item.closing) return;
  overlays.value = overlays.value.map(o => (o.id === id ? { ...o, closing: true } : o));
  let fired = false;
  const done = () => {
    if (fired) return;
    fired = true;
    finishers.delete(id);
    overlays.value = overlays.value.filter(o => o.id !== id);
    item.resolve(v);
    // 背景的 inert 由 Overlay 在渲染后才撤；减少动态效果时这里同步执行，不先撤掉的话焦点还不回去
    if (!anyOverlay()) document.getElementById('shell')?.removeAttribute('inert');
    const f = item.restoreFocus as HTMLElement | null;
    if (f && typeof f.focus === 'function' && document.contains(f)) f.focus({ preventScroll: true });
  };
  if (reduced()) { done(); return; }
  finishers.set(id, done);
  setTimeout(done, 700);
}
/** 离场动画播完（或减少动态效果下立即）：移除浮层并归还焦点。 */
export function finishOverlay(id: number) { finishers.get(id)?.(); }
/** 关掉最上层可关闭的浮层；返回是否处理了。 */
export function closeTop(): boolean {
  const live = overlays.value.filter(o => !o.closing);
  const top = live[live.length - 1];
  if (!top) return false;
  if (top.dismissible) closeOverlay(top.id);
  return true;
}
export const anyOverlay = () => overlays.value.some(o => !o.closing);
