// 登录流程的纯逻辑（node --test 可测）：LoginStep → 界面状态、验证码规范化、重发倒计时。
import type { LoginStep } from '../../types.ts';
import { classify, type ErrorKind } from './errors.ts';

export type LoginRoute = 'direct' | 'webvpn';
export type Phase = 'form' | 'code';
/** 错误下方给的出口：改用 WebVPN、去检测网络、账号锁定说明、稍后再试、重新开始。 */
export type Hint = 'vpn' | 'network' | 'locked' | 'later' | 'restart' | null;

export interface LoginView {
  phase: Phase;
  busy: boolean;
  /** 忙碌时的进度说明（读屏 aria-live 朗读） */
  progress: string | null;
  /** 主按钮 */
  primary: { label: string; act: 'start' | 'send' | 'verify' };
  /** 账号密码已通过（显示 ✓） */
  passed: boolean;
  /** 需要界面自动发送微信验证码（第一次进入二次认证时；retry 时绝不自动，避免一直重发被限流） */
  autoSend: boolean;
  error: { kind: ErrorKind; text: string; hint: Hint } | null;
  done: boolean;
}

const LOCKED = /锁定|冻结|locked/i;

function hintFor(kind: ErrorKind, text: string): Hint {
  if (LOCKED.test(text)) return 'locked';
  if (kind === 'need-vpn') return 'vpn';
  if (kind === 'offline') return 'network';
  if (kind === 'school-down' || kind === 'rate-limited') return 'later';
  if (kind === 'session-expired') return 'restart';
  return null;
}

/**
 * prev：上一次渲染所处的阶段（错误步骤本身不带阶段信息：验证码为空/发码限流时应停在验证码阶段，
 * 账号密码类错误与流程失效回到表单）。
 */
export function loginView(step: LoginStep, prev: Phase = 'form'): LoginView {
  const base: LoginView = { phase: 'form', busy: false, progress: null, primary: { label: '登录', act: 'start' }, passed: false, autoSend: false, error: null, done: false };
  switch (step.step) {
    case 'idle': return base;
    case 'submitting': return { ...base, busy: true, progress: '正在验证账号密码…' };
    case 'need-second-factor':
      if (step.retry) return { ...base, phase: 'code', passed: true, primary: { label: '重新发送', act: 'send' }, error: step.error ? { kind: 'need-second-factor', text: step.error, hint: null } : null };
      return { ...base, phase: 'code', passed: true, busy: true, autoSend: true, progress: '账号密码已通过，正在自动识别图形验证码…', primary: { label: '发送微信验证码', act: 'send' } };
    case 'sending-code': return { ...base, phase: 'code', passed: true, busy: true, progress: '正在自动识别图形验证码并发送微信验证码（最长约 30 秒）…', primary: { label: '发送微信验证码', act: 'send' } };
    case 'code-sent': return { ...base, phase: 'code', passed: true, primary: { label: '完成登录', act: 'verify' }, error: step.error ? { kind: 'need-second-factor', text: step.error, hint: null } : null };
    case 'verifying': return { ...base, phase: 'code', passed: true, busy: true, progress: '正在核对验证码并进入教务…', primary: { label: '完成登录', act: 'verify' } };
    case 'success': return { ...base, done: true, passed: true };
    case 'error': {
      const f = classify(step.error);
      const hint = hintFor(f.kind, f.text);
      const stay = prev === 'code' && (f.kind === 'need-second-factor' || f.kind === 'rate-limited');
      return stay
        ? { ...base, phase: 'code', passed: true, primary: f.kind === 'rate-limited' ? { label: '重新发送', act: 'send' } : { label: '完成登录', act: 'verify' }, error: { kind: f.kind, text: f.text, hint } }
        : { ...base, error: { kind: f.kind, text: f.text, hint } };
    }
  }
}

/** 用户粘贴/输入的验证码：全角数字转半角，去掉其他字符，最多 6 位。 */
export function normalizeCode(s: string): string {
  return s.replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0)).replace(/\D/g, '').slice(0, 6);
}
/** 手动输入的图形验证码：全角转半角，只留数字，最多 4 位（核心只接受本次图片的四位数字）。 */
export function normalizeCaptcha(s: string): string { return normalizeCode(s).slice(0, 4); }
/** 去掉误填的邮箱后缀与首尾空格（核心也会规范化，这里只为界面展示与校验）。 */
export function normalizeUsername(s: string): string { return s.trim().replace(/@.*$/, ''); }
/** 纯数字且 ≥ 8 位：多半填成了学号。 */
export const looksLikeStudentId = (s: string) => /^\d{8,}$/.test(normalizeUsername(s));

export const RESEND_SECONDS = 60;
/** 距离可以重发还剩几秒（sentAt 为 null 表示还没发过）。 */
export function resendLeft(sentAt: number | null, now: number, wait = RESEND_SECONDS): number {
  if (sentAt === null || !Number.isFinite(sentAt)) return 0;
  return Math.max(0, Math.min(wait, Math.ceil(wait - (now - sentAt) / 1000)));
}
