// 浏览器开发/测试/截图用的内存宿主（不联网）。通过 URL 参数模拟各平台：
//   ?platform=ios|android|macos|windows|linux|web-dev &scheme=light|dark &reduceMotion=1 &safe=59,0,34,0 &caps=widgets,haptics &tones=f1f0f4,dae2f9,303033,1b1b1f,3e4759
// window.__mockHost 暴露调用记录与 emit()，供 e2e 测试注入宿主事件（back、deepLink、command…）。
// FakeApp 开关 __SJ_FAKE__.storageReset（见 fake/index.ts）：模拟宿主启动时发现本机数据无法解密并已重置——
// 与真实宿主一样把 storageReset 缓冲到 ui.ready 之后再派发（PROTOCOL §3），FakeApp 那边同时以空数据启动。
import type { AppInfo, Capability, HostBridge, HostEvent, Platform } from '../types.ts';
import { HostCallError, type UiFailedExt } from './rpc.ts';

const SAFE: Partial<Record<Platform, AppInfo['safeArea']>> = {
  ios: { top: 59, right: 0, bottom: 34, left: 0 },
  android: { top: 32, right: 0, bottom: 16, left: 0 },
};
const CAPS: Record<string, Capability[]> = {
  ios: ['widgets', 'notifications', 'schedule-notifications', 'file-save', 'file-pick', 'share', 'haptics', 'background-sync', 'biometric'],
  android: ['widgets', 'notifications', 'schedule-notifications', 'file-save', 'file-pick', 'share', 'haptics', 'background-sync', 'browser-picker', 'predictive-back'],
  macos: ['widgets', 'menu-bar', 'notifications', 'schedule-notifications', 'file-save', 'file-pick', 'share', 'legacy-import'],
  windows: ['tray', 'notifications', 'schedule-notifications', 'file-save', 'file-pick', 'legacy-import'],
  linux: ['tray', 'notifications', 'schedule-notifications', 'file-save', 'file-pick', 'legacy-import'],
};

export interface MockHost extends HostBridge {
  ui: HostBridge['ui'] & UiFailedExt;
  calls: { op: string; args: unknown[]; at: number }[];
  emit(e: HostEvent): void;
  backHandled: boolean[];
  lastWidget: unknown;
  /** ?caps=native-tabbar,native-menu 时的应答：菜单选第几项（null = 没选）、提醒框点了确定没有 */
  native: { menu: number | null; confirm: boolean };
  /** e2e：改写之后 info() 返回的字段（模拟宿主能力迟到、系统字号变化等），配合 emit({type:'resume'}) 使用 */
  setInfo(patch: Partial<AppInfo> & { textScale?: number }): void;
}

/** prefs 写穿到 sessionStorage：同一浏览器标签页刷新后保留（模拟宿主的持久偏好；新上下文/新标签页从空开始）。 */
const PREFS_KEY = 'sj-mock-prefs';
function readPrefs(): [string, unknown][] {
  try { const v = JSON.parse(sessionStorage.getItem(PREFS_KEY) ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
}
function writePrefs(m: Map<string, unknown>) { try { sessionStorage.setItem(PREFS_KEY, JSON.stringify([...m])); } catch { /* 隐私模式等：只留内存 */ } }

export function guessPlatform(ua: string): Platform {
  if (/iPhone|iPad/.test(ua)) return 'ios';
  if (/Android/.test(ua)) return 'android';
  if (/Windows/.test(ua)) return 'windows';
  if (/Mac OS X/.test(ua)) return 'macos';
  if (/Linux/.test(ua)) return 'linux';
  return 'web-dev';
}

export function createMockHost(params: URLSearchParams = new URLSearchParams(location.search)): MockHost {
  const platform = (params.get('platform') as Platform | null) ?? 'web-dev';
  const mm = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
  const scheme = (params.get('scheme') as 'light' | 'dark' | null) ?? (mm?.matches ? 'dark' : 'light');
  const safeParam = params.get('safe')?.split(',').map(Number);
  const safeArea = safeParam && safeParam.length === 4 ? { top: safeParam[0]!, right: safeParam[1]!, bottom: safeParam[2]!, left: safeParam[3]! } : (SAFE[platform] ?? { top: 0, right: 0, bottom: 0, left: 0 });
  const caps = (params.get('caps')?.split(',').filter(Boolean) as Capability[] | undefined) ?? CAPS[platform] ?? ['file-save'];
  const store = new Map<string, unknown>(), prefs = new Map<string, unknown>(readPrefs());
  const listeners = new Set<(e: HostEvent) => void>();
  const reset = (globalThis as { __SJ_FAKE__?: { storageReset?: 'key-missing' | 'corrupt' } }).__SJ_FAKE__?.storageReset;
  const untilReady: HostEvent[] = reset ? [{ type: 'storageReset', reason: reset }] : [];
  const calls: MockHost['calls'] = [];
  let infoPatch: Partial<AppInfo> & { textScale?: number } = {};
  // ?textScale=2：模拟宿主下发的系统字号倍率（契约变更请求 AppInfo.textScale，v1.4 提议；见 app/textScale.ts）
  const textScale = params.has('textScale') ? Number(params.get('textScale')) : undefined;
  const rec = (op: string, ...args: unknown[]) => { calls.push({ op, args, at: performance.now() }); };
  const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
  const NAME = /^[a-z0-9_-]{1,64}$/;
  const checkName = (n: string) => { if (!NAME.test(n)) throw new HostCallError('denied', '非法的存储名：' + n); };

  const host: MockHost = {
    calls, backHandled: [], lastWidget: null, native: { menu: null, confirm: true },
    async info() {
      rec('info');
      return { platform, osVersion: 'mock', appVersion: __SJ_VERSION__, build: 'dev', locale: 'zh-CN', colorScheme: scheme,
        reduceMotion: params.get('reduceMotion') === '1' || (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches),
        safeArea, capabilities: caps, debug: true, ...(textScale !== undefined ? { textScale } : {}), ...(params.has('tones') ? { tones: params.get('tones')!.split(',').map(c => '#' + c) as AppInfo['tones'] } : {}), ...infoPatch };
    },
    setInfo(patch) { infoPatch = { ...infoPatch, ...patch }; },
    http: { async request(req) { rec('http.request', req.url); throw new HostCallError('denied', '开发宿主不联网（mock）'); } },
    store: {
      async get(n) { rec('store.get', n); checkName(n); return store.has(n) ? clone(store.get(n)) : null; },
      async set(n, v) { rec('store.set', n); checkName(n); store.set(n, clone(v)); },
      async delete(n) { rec('store.delete', n); store.delete(n); },
      async list() { rec('store.list'); return [...store.keys()]; },
      async clearAll() { rec('store.clearAll'); store.clear(); },
    },
    prefs: {
      async get(n) { rec('prefs.get', n); checkName(n); return prefs.has(n) ? clone(prefs.get(n)) : null; },
      async set(n, v) { rec('prefs.set', n, v); checkName(n); prefs.set(n, clone(v)); writePrefs(prefs); },
    },
    image: {
      async decodeGray(b64) {
        rec('image.decodeGray');
        const bytes = Uint8Array.from(atob(b64), ch => ch.charCodeAt(0));
        const bmp = await createImageBitmap(new Blob([bytes]));
        const cv = new OffscreenCanvas(bmp.width, bmp.height), cx = cv.getContext('2d')!;
        cx.drawImage(bmp, 0, 0);
        const { data } = cx.getImageData(0, 0, bmp.width, bmp.height), gray = new Uint8Array(bmp.width * bmp.height);
        for (let i = 0; i < gray.length; i++) gray[i] = Math.round(0.299 * data[i * 4]! + 0.587 * data[i * 4 + 1]! + 0.114 * data[i * 4 + 2]!);
        let s = ''; for (const b of gray) s += String.fromCharCode(b);
        return { width: bmp.width, height: bmp.height, pixels: btoa(s) };
      },
    },
    open: { async url(u) { rec('open.url', u); if (/^superjlu:\/\/android-settings$/.test(u)) return; /* 应用内原生页（PROTOCOL.md §5.1）：只记录 */ if (!/^https?:/.test(u)) throw new HostCallError('denied', '只允许 http(s) 链接'); window.open(u, '_blank', 'noopener,noreferrer'); } },
    file: {
      async save(f) {
        rec('file.save', f.name, f.mime);
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([Uint8Array.from(atob(f.data), ch => ch.charCodeAt(0))], { type: f.mime }));
        a.download = f.name; a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        return 'saved';
      },
      async pick() { rec('file.pick'); return null; },
    },
    clipboard: {
      async write(t, o) { rec('clipboard.write', t.length, o); await navigator.clipboard?.writeText(t).catch(() => {}); },
      async read() { rec('clipboard.read'); return (await navigator.clipboard?.readText().catch(() => '')) ?? ''; },
      async clear() { rec('clipboard.clear'); },
    },
    notify: {
      async permission() { rec('notify.permission'); return 'granted'; },
      async schedule(list) { rec('notify.schedule', list.length); },
      async show(n) { rec('notify.show', n.title); },
    },
    widget: { async publish(s) { rec('widget.publish', s.sessions.length); host.lastWidget = s; } },
    ui: {
      async setChrome(c) { rec('ui.setChrome', c); },
      async haptic(k) { rec('ui.haptic', k); },
      async setBadge(n) { rec('ui.setBadge', n); },
      async setTabBar(s) { rec('ui.setTabBar', s); return { inset: 83 }; },
      async menu(m) { rec('ui.menu', m); return host.native.menu; },
      async setBack(v) { rec('ui.setBack', v); },
      async dragWindow(k) { rec('ui.dragWindow', k); },
      async confirm(c) { rec('ui.confirm', c); return host.native.confirm; },
      async ready() { rec('ui.ready'); for (const e of untilReady.splice(0)) host.emit(e); },
      async failed(code, reason) { rec('ui.failed', code, reason); },
    },
    on(l) { listeners.add(l); return () => { listeners.delete(l); }; },
    back: { handled(v) { rec('back.handled', v); host.backHandled.push(v); } },
    emit(e) { for (const l of [...listeners]) l(e); },
  };
  mm?.addEventListener?.('change', ev => { if (!params.get('scheme')) host.emit({ type: 'colorScheme', value: ev.matches ? 'dark' : 'light' }); });
  (window as unknown as { __mockHost?: MockHost }).__mockHost = host;
  return host;
}
