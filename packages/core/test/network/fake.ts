import type { HostBridge } from '../../src/host.ts';
import type { Persist, Response, SchoolClient } from '../../src/internal.ts';

export const now = () => new Date('2026-11-01T16:20:00Z');

export function response(body: string, url: string, status = 200, headers: [string, string[]][] = []): Response {
  return {
    url, status, headers: new Map(headers), timing: undefined,
    text: () => body, bytes: () => new TextEncoder().encode(body), json: <T>() => JSON.parse(body) as T,
  };
}

export function fakeClient(overrides: Partial<SchoolClient> = {}): SchoolClient {
  return {
    route: 'direct', rewrite: url => url, stats: () => ({ requests: 0, totalMs: 0 }),
    request: async (_m, url) => { throw new Error('未登记请求 ' + url); },
    emap: async (_app, path) => { throw new Error('未登记请求 ' + path); },
    ...overrides,
  };
}

export function memory(values: Record<string, unknown> = {}): Persist {
  return {
    async get<T>(key: string) { return structuredClone(values[key] ?? null) as T | null; },
    async set(key, value) { values[key] = structuredClone(value); },
    async delete(key) { delete values[key]; },
  };
}

export function fakeHost(request: HostBridge['http']['request']): HostBridge {
  // These tests use only the HTTP bridge.
  return { http: { request } } as HostBridge;
}
