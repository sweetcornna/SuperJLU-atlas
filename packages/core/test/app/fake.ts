import type { HostBridge, HostEvent, NotificationSpec, WidgetSnapshot } from '../../src/host.ts';
import type { SchoolClient } from '../../src/internal.ts';
import { NetworkError } from '../../src/internal.ts';

export function makeHost() {
  const values = new Map<string, unknown>();
  const record = { network: 0, writes: 0, widgets: [] as WidgetSnapshot[], notifications: [] as NotificationSpec[][] };
  const listeners = new Set<(ev: HostEvent) => void>();
  const host: HostBridge = {
    async info() { return { platform: 'web-dev', osVersion: '', appVersion: '0.1.0', build: '', locale: 'zh-CN',
      colorScheme: 'light', reduceMotion: false, safeArea: { top: 0, right: 0, bottom: 0, left: 0 }, capabilities: ['widgets', 'schedule-notifications'], debug: true }; },
    http: { async request() { record.network++; throw new Error('不允许真实请求'); } },
    store: {
      async get(name) { return structuredClone(values.get(name) ?? null); },
      async set(name, value) { record.writes++; values.set(name, structuredClone(value)); },
      async delete(name) { values.delete(name); },
      async list() { return [...values.keys()]; },
    },
    prefs: { async get() { return null; }, async set() {} },
    image: { async decodeGray() { throw new Error('不使用图片'); } },
    open: { async url() {} }, file: { async save() { return 'saved'; } },
    clipboard: { async write() {}, async clear() {} },
    notify: { async permission() { return 'granted'; }, async show() {}, async schedule(value) { record.notifications.push(value); } },
    widget: { async publish(value) { record.widgets.push(value); } },
    ui: { async setChrome() {}, async ready() {} },
    on(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
  return { host, record, values, emit: (event: HostEvent) => { for (const listener of listeners) listener(event); } };
}

export function makeSchool() {
  const calls: string[] = [];
  const forms: Record<string, Record<string, string | number>> = {};
  let active = 0, peak = 0;
  const responses: Record<string, Record<string, unknown>[]> = {
    dqxnxq: [{ DM: '2026-2027-1' }],
    cxxszhxqkb: [{ KCM: '数学', SKXQ: 1, KSJC: 1, JSJC: 2, SKZC: '1111111111111111', SKJS: '张/01', JASMC: '一教', JXBID: 'class01' }],
    xscjcx: [{ KCM: '数学', XF: 2, ZCJ: 94, XNXQDM: '2025-2026-2', XFJD: 4, KCXZDM_DISPLAY: '必修' }],
    cxxljc: [{ XQKSRQ: '2026-09-07', ZZC: 20 }],
    jc: [{ DM: 1, KSSJ: '0800', JSSJ: '0845' }, { DM: 2, KSSJ: 855, JSSJ: 940 }],
    cxxsksap: [{ KCM: '数学', KSSJMS: '2026-09-08 10:10-12:10', JASMC: '教室一' }],
    xsdkkc: [],
    rxylgpacxcx: [{ ZGCJGPA: 3.61 }],
    rxylgpacx: [],
  };
  const client: SchoolClient = {
    route: 'direct',
    async request() { throw new Error('仅使用本地 EMAP 假数据'); },
    async emap<T>(_app: string, path: string, form?: Record<string, string | number>): Promise<T> {
      calls.push(path);
      if (form) forms[path] = form;
      active++;
      peak = Math.max(active, peak);
      await new Promise(resolve => setTimeout(resolve, 1));
      active--;
      const key = path.split('/').pop()!.slice(0, -3);
      const rows = responses[key];
      if (!rows) throw new NetworkError('http', '模拟接口未启用', 404);
      return { code: '0', datas: { [key]: { rows, totalSize: rows.length } } } as T;
    },
    rewrite(url) { return url; },
    stats() { return { requests: calls.length, totalMs: calls.length }; },
  };
  return { client, calls, forms, peak: () => peak, responses };
}
