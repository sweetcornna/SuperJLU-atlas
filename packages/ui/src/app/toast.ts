// 轻提示：同一时间只显示一条，不叠放。新提示直接替换正在显示的一条；正在显示的那条带操作（如"撤销"）或是错误提示时，
// 新提示排队等它结束（错误不会被随后的普通提示顶掉而没被看到）。
// 同一流程的后续提示用 key（或 replace: 上一条的 id）原位更新文字，例如「登录成功，正在同步…」→「同步完成」。
import { signal } from '@preact/signals';

export interface Toast { id: number; text: string; kind: 'info' | 'ok' | 'error'; action?: { label: string; run(): void }; leaving?: boolean; key?: string }
export interface ToastOptions { kind?: Toast['kind']; action?: Toast['action']; ms?: number; key?: string; replace?: number }
export const toasts = signal<Toast[]>([]);
let seq = 0;
const timers = new Map<number, ReturnType<typeof setTimeout>>();
const queue: { t: Toast; ms: number }[] = [];
const MAX_QUEUE = 3;

function arm(id: number, ms: number) {
  clearTimeout(timers.get(id));
  timers.set(id, setTimeout(() => dismissToast(id), ms));
}
function show(t: Toast, ms: number) {
  toasts.value = [...toasts.value, t];
  arm(t.id, ms);
}

/** 显示一条提示，返回它的 id（可传给 replace 或 dismissToast）。 */
export function toast(text: string, o: ToastOptions = {}): number {
  const ms = o.ms ?? (o.action ? 6000 : 4000);
  const base = { text, kind: o.kind ?? 'info', ...(o.action ? { action: o.action } : {}), ...(o.key ? { key: o.key } : {}) } as const;
  // 同一流程：原位替换（保留 id，界面上不新增、不重播入场动画）
  const same = toasts.value.find(x => !x.leaving && ((o.key !== undefined && x.key === o.key) || (o.replace !== undefined && x.id === o.replace)))
    ?? queue.find(q => (o.key !== undefined && q.t.key === o.key) || (o.replace !== undefined && q.t.id === o.replace))?.t;
  if (same) {
    const t: Toast = { id: same.id, ...base };
    const qi = queue.findIndex(q => q.t.id === same.id);
    if (qi >= 0) queue[qi] = { t, ms };
    else { toasts.value = toasts.value.map(x => (x.id === same.id ? t : x)); arm(t.id, ms); }
    return t.id;
  }
  const t: Toast = { id: ++seq, ...base };
  const cur = toasts.value.find(x => !x.leaving);
  if (cur && (cur.action || cur.kind === 'error')) {
    queue.push({ t, ms });
    if (queue.length > MAX_QUEUE) queue.shift();
    return t.id;
  }
  if (cur) dismissToast(cur.id, false);
  show(t, ms);
  return t.id;
}

export function dismissToast(id: number, next = true) {
  const qi = queue.findIndex(q => q.t.id === id);
  if (qi >= 0) { queue.splice(qi, 1); return; }
  if (!toasts.value.some(t => t.id === id && !t.leaving)) return;
  clearTimeout(timers.get(id));
  timers.delete(id);
  toasts.value = toasts.value.map(t => (t.id === id ? { ...t, leaving: true } : t));
  setTimeout(() => { toasts.value = toasts.value.filter(t => t.id !== id); }, 180);
  if (next && queue.length && !toasts.value.some(t => !t.leaving)) { const n = queue.shift()!; show(n.t, n.ms); }
}
/** 收起某个 key 的提示（正在显示或排队中的）。 */
export function dismissKey(key: string) {
  const t = toasts.value.find(x => !x.leaving && x.key === key) ?? queue.find(q => q.t.key === key)?.t;
  if (t) dismissToast(t.id);
}
/** 把核心抛出的 UserError / HostError / Error 变成一句人话。 */
export function errorText(e: unknown, fallback = '出了点问题，请稍后再试'): string {
  if (e && typeof e === 'object' && 'message' in e && typeof (e as { message: unknown }).message === 'string' && (e as { message: string }).message) return (e as { message: string }).message;
  return typeof e === 'string' && e ? e : fallback;
}
