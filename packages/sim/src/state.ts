// 模拟器的可变状态（会话、票据、验证码），reset 时整体重建。
import { rng, type Rng } from './rng.ts';
import type { World, Account } from './world.ts';

export interface CasSession { id: string; lt: string; execution: string; stage: 'login' | '2fa' | 'done'; user?: string; service?: string; captcha?: { label: string; file: string; at: number }; wx?: { code: string; at: number; tries: number }; lastSend?: number; created: number }
export interface IeduSession { id: string; user: string; apps: Set<string>; last: number; created: number }
export interface VpnSession { id: string; user: string; jar: Map<string, Record<string, string>>; last: number; created: number }
export interface ByscJob { user: string; started: number; total: number; prevCzsj: string }

export interface SimOptions {
  rttMs: number;                // 每请求固定往返（校园网）
  vpnRttMs: number;             // 发往 vpn.jlu.edu.cn 的请求
  rttByHost: Record<string, number>;
  bandwidthKBps: number | null; // 响应体按带宽追加延迟；null = 不限
  connectRtts: number;          // 新 TCP 连接额外的 RTT 倍数（默认 0 = 关闭；1≈TCP，2≈TCP+TLS1.3）
  errorRate: number;            // 随机错误概率（0..1）
  errorMode: 'status' | 'reset';
  failPaths: string[];           // 定点故障："host/原始路径"（不含 query）一律 500
  rateLimit: { windowMs: number; max: number } | null;  // 每主机、每客户端
  sessionTtlMs: number;         // 教务 / WebVPN 会话空闲超时
  tgcTtlMs: number;             // CAS TGC 有效期
  wechatTtlMs: number;          // 微信码有效期
  wechatCooldownMs: number;     // 同一会话两次发送间隔（get_times_more）
  maxPasswordFails: number;     // 窗口内错密次数上限（触发锁定文案）
  failWindowMs: number;
  seed: number;                 // 数据 + 验证码序列 + 错误注入
  oaPageSize: number;
  bysc: { durationMs: number };
}
export const DEFAULTS: SimOptions = {
  rttMs: 30, vpnRttMs: 80, rttByHost: {}, bandwidthKBps: null, connectRtts: 0, errorRate: 0, errorMode: 'status', failPaths: [], rateLimit: null,
  sessionTtlMs: 30 * 60_000, tgcTtlMs: 8 * 3600_000, wechatTtlMs: 5 * 60_000, wechatCooldownMs: 60_000, maxPasswordFails: 5, failWindowMs: 10 * 60_000,
  seed: 20261207, oaPageSize: 15, bysc: { durationMs: 4000 },
};

export class SimState {
  cas = new Map<string, CasSession>();
  tgc = new Map<string, { user: string; at: number }>();
  tickets = new Map<string, { service: string; user: string; at: number; used: boolean }>();
  fails = new Map<string, number[]>();
  wechatLog: { user: string; code: string; at: number }[] = [];
  iedu = new Map<string, IeduSession>();
  vpn = new Map<string, VpnSession>();
  bysc = new Map<string, ByscJob>();
  completionCzsj = new Map<string, string>();
  captchaRng: Rng; errRng: Rng; idRng: Rng;
  seq = 0;
  public world: World; public opts: SimOptions;
  constructor(world: World, opts: SimOptions) {
    this.world = world; this.opts = opts;
    this.captchaRng = rng(opts.seed ^ 0xc0de);
    this.errRng = rng(opts.seed ^ 0xe11);
    this.idRng = rng(opts.seed ^ 0x1d);
  }
  id(prefix: string, n = 20): string { const a = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'; let s = ''; for (let i = 0; i < n; i++) s += a[this.idRng.int(0, a.length - 1)]; return `${prefix}${++this.seq}-${s}`; }
  account(username: string): Account | undefined { return this.world.accounts.find(a => a.username === username); }
}
