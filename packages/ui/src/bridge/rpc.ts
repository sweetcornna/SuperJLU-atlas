// HostBridge 的 JS 侧通用实现：把 host.ts 的每个方法编成 {id, op, args} 消息，经平台传输发给原生，
// 收 {id, ok, result | error} 回复；事件为 {event: HostEvent}。各平台适配器只负责"怎么收发"。
// 协议细节见同目录 PROTOCOL.md。纯 TS、无 DOM 依赖，node --test 可直接测。
import type { AppInfo, HostBridge, HostError, HostEvent } from '../types.ts';

export interface Envelope { id: number; op: string; args: unknown[] }
export type Reply = { id: number; ok: true; result?: unknown } | { id: number; ok: false; error: HostError };

/** 平台传输：send 可以直接返回回复（WKScriptMessageHandlerWithReply），也可以不返回、稍后经 deliver() 送达。 */
export interface Transport {
  send(msg: Envelope): void | Promise<unknown>;
}

const CODES = new Set<HostError['code']>(['denied', 'not_found', 'timeout', 'network', 'tls', 'cancelled', 'unsupported', 'io', 'crypto', 'internal', 'conflict']);

/** 抛给调用方的错误：既是 Error（有栈、可 instanceof），又满足 host.ts 的 HostError 形状。 */
export class HostCallError extends Error implements HostError {
  readonly code: HostError['code'];
  readonly op: string;
  constructor(code: HostError['code'], message: string, op = '') {
    super(message || code);
    this.name = 'HostCallError';
    this.code = CODES.has(code) ? code : 'internal';
    this.op = op;
  }
}

/** 解析一条入站消息；不认识的返回 null（调用方丢弃）。对任意输入都不抛异常。 */
export function decodeInbound(raw: unknown): { reply: Reply } | { event: HostEvent } | null {
  let m: unknown = raw;
  if (typeof m === 'string') { try { m = JSON.parse(m); } catch { return null; } }
  if (!m || typeof m !== 'object' || Array.isArray(m)) return null;
  const o = m as Record<string, unknown>;
  if ('event' in o) return isHostEvent(o.event) ? { event: o.event } : null;
  if (typeof o.id !== 'number' || typeof o.ok !== 'boolean') return null;
  if (o.ok) return { reply: { id: o.id, ok: true, result: o.result } };
  const e = (o.error && typeof o.error === 'object' ? o.error : {}) as Record<string, unknown>;
  const code = (typeof e.code === 'string' && CODES.has(e.code as HostError['code']) ? e.code : 'internal') as HostError['code'];
  return { reply: { id: o.id, ok: false, error: { code, message: typeof e.message === 'string' ? e.message : String(e.message ?? code) } } };
}

// v1.3 新增 storeChanged / storageReset：不在名单里的事件会被丢掉，所以契约每加一种事件都要同步这里（bridge.test.ts 覆盖）
const EVENT_TYPES = new Set(['resume', 'pause', 'network', 'colorScheme', 'deepLink', 'command', 'back', 'backProgress', 'storeChanged', 'storageReset']);
export function isHostEvent(e: unknown): e is HostEvent {
  if (!e || typeof e !== 'object') return false;
  const t = (e as { type?: unknown }).type;
  if (typeof t !== 'string' || !EVENT_TYPES.has(t)) return false;
  const o = e as Record<string, unknown>;
  if (t === 'network') return typeof o.online === 'boolean';
  if (t === 'colorScheme') return o.value === 'light' || o.value === 'dark';
  if (t === 'backProgress') return o.progress === null || typeof o.progress === 'number';
  if (t === 'deepLink') return typeof o.url === 'string';
  if (t === 'command') return typeof o.name === 'string';
  if (t === 'storeChanged') return Array.isArray(o.names) && o.names.every(n => typeof n === 'string');
  if (t === 'storageReset') return o.reason === 'key-missing' || o.reason === 'corrupt';
  return true;
}

/** 默认超时：http 由请求自带 timeoutMs + 5 s；需要用户操作的（保存/选文件/通知权限）不设超时；其余 30 s。 */
export function timeoutFor(op: string, args: unknown[]): number {
  if (op === 'http.request') { const t = (args[0] as { timeoutMs?: number } | undefined)?.timeoutMs; return (typeof t === 'number' && t > 0 ? t : 30_000) + 5_000; }
  if (op === 'file.save' || op === 'file.pick' || op === 'notify.permission' || op === 'legacy.read' || op === 'ui.menu' || op === 'ui.confirm') return 0;
  return 30_000;
}

/**
 * host.ts 之外的扩展（PROTOCOL.md §5「启动失败」；已在 FE2 回复里提契约变更请求）：
 * 启动失败、错误页画好后调用，原生据此撤下启动遮罩。code = 失败阶段，reason = 错误自带的短代码（可省）。
 */
export type UiFailedExt = { failed: NonNullable<HostBridge['ui']['failed']> }; // 契约 v1.3 已写入 host.ts（可选方法）；RpcHost / MockHost 上总是有

export interface RpcHost extends HostBridge {
  ui: HostBridge['ui'] & UiFailedExt;
  /** 平台适配器收到原生消息时调用（回复或事件）。 */
  deliver(raw: unknown): void;
  /** 直接派发一个宿主事件（CustomEvent 通道用）。 */
  emit(e: HostEvent): void;
  /** 未完成的调用数（测试/诊断）。 */
  pending(): number;
}

export function createRpcHost(transport: Transport, opts: { setTimeout?: typeof setTimeout; clearTimeout?: typeof clearTimeout } = {}): RpcHost {
  const st = opts.setTimeout ?? setTimeout, ct = opts.clearTimeout ?? clearTimeout;
  let seq = 0;
  const waiting = new Map<number, { resolve(v: unknown): void; reject(e: unknown): void; op: string; timer: ReturnType<typeof setTimeout> | undefined }>();
  const listeners = new Set<(e: HostEvent) => void>();

  const settle = (r: Reply) => {
    const w = waiting.get(r.id);
    if (!w) return;
    waiting.delete(r.id);
    if (w.timer !== undefined) ct(w.timer);
    if (r.ok) w.resolve(r.result);
    else w.reject(new HostCallError(r.error.code, r.error.message, w.op));
  };
  const emit = (e: HostEvent) => { for (const l of [...listeners]) { try { l(e); } catch (err) { console.error('[host] listener', err); } } };
  const deliver = (raw: unknown) => {
    const m = decodeInbound(raw);
    if (!m) return;
    if ('event' in m) emit(m.event); else settle(m.reply);
  };

  function call<T>(op: string, ...args: unknown[]): Promise<T> {
    while (args.length && args[args.length - 1] === undefined) args.pop();
    const id = ++seq;
    return new Promise<T>((resolve, reject) => {
      const ms = timeoutFor(op, args);
      const timer = ms ? st(() => { if (waiting.delete(id)) reject(new HostCallError('timeout', `宿主调用超时：${op}`, op)); }, ms) : undefined;
      waiting.set(id, { resolve: resolve as (v: unknown) => void, reject, op, timer });
      let out: void | Promise<unknown>;
      try { out = transport.send({ id, op, args }); }
      catch (e) { settle({ id, ok: false, error: { code: 'internal', message: e instanceof Error ? e.message : String(e) } }); return; }
      if (out && typeof (out as Promise<unknown>).then === 'function') {
        (out as Promise<unknown>).then(
          v => {
            const m = decodeInbound(v);
            if (m && 'reply' in m) settle({ ...m.reply, id });
            else settle({ id, ok: true, result: v });
          },
          e => settle({ id, ok: false, error: { code: 'internal', message: e instanceof Error ? e.message : String(e) } }),
        );
      }
    });
  }
  const c = <T>(op: string) => (...a: unknown[]) => call<T>(op, ...a);

  const host: RpcHost = {
    info: c<AppInfo>('info') as HostBridge['info'],
    http: { request: c('http.request') as HostBridge['http']['request'] },
    store: { get: c('store.get'), set: c('store.set') as HostBridge['store']['set'], delete: c('store.delete') as HostBridge['store']['delete'], list: c('store.list') as HostBridge['store']['list'],
      // v1.3：宿主声明能力 'store-cas' 时核心才会调用（packages/core/src/app.ts hasCas）
      getVersioned: c('store.getVersioned') as NonNullable<HostBridge['store']['getVersioned']>,
      compareAndSet: c('store.compareAndSet') as NonNullable<HostBridge['store']['compareAndSet']>,
      // v1.3：整档清理（启动失败页"确认重置"）；旧外壳回 unsupported，bootError.resetStore 据此退回逐键删除
      clearAll: c('store.clearAll') as NonNullable<HostBridge['store']['clearAll']> },
    prefs: { get: c('prefs.get'), set: c('prefs.set') as HostBridge['prefs']['set'] },
    legacy: { list: c('legacy.list') as () => Promise<string[]>, read: c('legacy.read') as (p: string) => Promise<string | null> },
    image: { decodeGray: c('image.decodeGray') as HostBridge['image']['decodeGray'] },
    open: { url: c('open.url') as HostBridge['open']['url'] },
    file: { save: c('file.save') as HostBridge['file']['save'], pick: c('file.pick') as NonNullable<HostBridge['file']['pick']> },
    clipboard: { write: c('clipboard.write') as HostBridge['clipboard']['write'], read: c('clipboard.read') as () => Promise<string>, clear: c('clipboard.clear') as () => Promise<void> },
    notify: { permission: c('notify.permission') as HostBridge['notify']['permission'], schedule: c('notify.schedule') as HostBridge['notify']['schedule'], show: c('notify.show') as HostBridge['notify']['show'] },
    widget: { publish: c('widget.publish') as HostBridge['widget']['publish'] },
    ui: { setChrome: c('ui.setChrome') as HostBridge['ui']['setChrome'], haptic: c('ui.haptic') as NonNullable<HostBridge['ui']['haptic']>, setBadge: c('ui.setBadge') as NonNullable<HostBridge['ui']['setBadge']>, ready: c('ui.ready') as () => Promise<void>,
      setTabBar: c('ui.setTabBar') as NonNullable<HostBridge['ui']['setTabBar']>, menu: c('ui.menu') as NonNullable<HostBridge['ui']['menu']>, confirm: c('ui.confirm') as NonNullable<HostBridge['ui']['confirm']>, setBack: c('ui.setBack') as NonNullable<HostBridge['ui']['setBack']>, dragWindow: c('ui.dragWindow') as NonNullable<HostBridge['ui']['dragWindow']>, failed: c('ui.failed') as UiFailedExt['failed'] },
    on(l) { listeners.add(l); return () => { listeners.delete(l); }; },
    back: { handled(v: boolean) { call('back.handled', v).catch(() => {}); } },
    deliver, emit,
    pending: () => waiting.size,
  };
  return host;
}

/** 所有平台通用的 DOM 事件通道：原生 evaluateJavaScript 派发 CustomEvent('superjlu:host-event', {detail: HostEvent})。 */
export function listenDomEvents(target: EventTarget, host: RpcHost, onSafeArea?: (s: AppInfo['safeArea']) => void): () => void {
  const onEvent = (e: Event) => { const d = (e as CustomEvent).detail; if (isHostEvent(d)) host.emit(d); };
  const onSafe = (e: Event) => { const d = (e as CustomEvent).detail as AppInfo['safeArea']; if (d && typeof d.top === 'number') onSafeArea?.(d); };
  target.addEventListener('superjlu:host-event', onEvent);
  target.addEventListener('superjlu:safe-area', onSafe);
  return () => { target.removeEventListener('superjlu:host-event', onEvent); target.removeEventListener('superjlu:safe-area', onSafe); };
}
