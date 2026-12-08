// 轻提示队列：最多 3 条，4 s 自动消失，可带一个操作（如"撤销"）。
import { signal } from '@preact/signals';

export interface Toast { id: number; text: string; kind: 'info' | 'ok' | 'error'; action?: { label: string; run(): void }; leaving?: boolean }
export const toasts = signal<Toast[]>([]);
let seq = 0;

export function toast(text: string, o: { kind?: Toast['kind']; action?: Toast['action']; ms?: number } = {}) {
  const id = ++seq;
  const t: Toast = { id, text, kind: o.kind ?? 'info', ...(o.action ? { action: o.action } : {}) };
  toasts.value = [...toasts.value.slice(-2), t];
  setTimeout(() => dismissToast(id), o.ms ?? (o.action ? 6000 : 4000));
  return id;
}
export function dismissToast(id: number) {
  if (!toasts.value.some(t => t.id === id && !t.leaving)) return;
  toasts.value = toasts.value.map(t => (t.id === id ? { ...t, leaving: true } : t));
  setTimeout(() => { toasts.value = toasts.value.filter(t => t.id !== id); }, 180);
}
/** 把核心抛出的 UserError / HostError / Error 变成一句人话。 */
export function errorText(e: unknown, fallback = '出了点问题，请稍后再试'): string {
  if (e && typeof e === 'object' && 'message' in e && typeof (e as { message: unknown }).message === 'string' && (e as { message: string }).message) return (e as { message: string }).message;
  return typeof e === 'string' && e ? e : fallback;
}
