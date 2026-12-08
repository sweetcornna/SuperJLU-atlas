// 核心内部模块之间的契约（v1）。net/auth（后端 BC1）实现 SchoolClient；jwxt/notices/rooms 等（BC2/BC3）只依赖这些接口。
import type { HttpResponse } from './host.ts';

export type Route = 'direct' | 'webvpn';
export type Site = 'jwxt' | 'cas' | 'vpn' | 'oa' | 'ilearn' | 'lib' | 'pay' | 'xsxk' | 'college';

export interface RequestOptions {
  headers?: Record<string, string>;
  form?: Record<string, string | number>;  // application/x-www-form-urlencoded
  json?: unknown;
  body?: Uint8Array;
  timeoutMs?: number;
  site?: Site;                              // 决定 Cookie 作用域与会话过期判定
  idempotent?: boolean;                     // 只有 true 才允许自动重试（GET 默认 true，POST 默认 false）
  followRedirects?: boolean;                // 默认 true（≤8 跳，WebVPN 下每跳重新改写）
  raw?: boolean;                            // true 时不做登录页/过期检测
}
export interface Response {
  status: number; url: string; headers: Map<string, string[]>;
  bytes(): Uint8Array; text(): string; json<T = unknown>(): T;
  timing: HttpResponse['timing'];
}

export class SessionExpiredError extends Error { readonly site: Site; constructor(site: Site, msg = '登录已过期') { super(msg); this.site = site; } }
export class NetworkError extends Error { readonly kind: 'offline' | 'timeout' | 'tls' | 'dns' | 'http' | 'need-vpn'; readonly status?: number; constructor(kind: NetworkError['kind'], msg: string, status?: number) { super(msg); this.kind = kind; if (status !== undefined) this.status = status; } }
export class ParseError extends Error { readonly where: string; constructor(where: string, msg: string) { super(msg); this.where = where; } }

export interface SchoolClient {
  readonly route: Route;
  request(method: 'GET' | 'POST', url: string, opts?: RequestOptions): Promise<Response>;
  /** 教务 EMAP：确保已进入应用（取 _WEU，带 X-Requested-With/Referer/Origin），POST modules/... 返回解析后的 JSON。 */
  emap<T = unknown>(app: string, path: string, form?: Record<string, string | number>): Promise<T>;
  /** 把学校原始 URL 改写为当前路由下实际要请求的 URL（WebVPN 时为 vpn 前缀形式）。 */
  rewrite(url: string): string;
  /** 统计：本客户端生命周期内的 HTTP 往返次数与累计耗时（供基准与诊断）。 */
  stats(): { requests: number; totalMs: number };
}

/** 持久化（BC2 实现，基于 host.store 加密 KV）。各模块通过它读写自己的命名记录。 */
export interface Persist {
  get<T>(name: string): Promise<T | null>;
  set(name: string, value: unknown): Promise<void>;
  delete(name: string): Promise<void>;
}

export interface Clock { now(): Date; }
