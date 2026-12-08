import { matchAll } from '../compat.ts';
import { CAS_ORIGIN } from '../net/sites.ts';
import { parseUrl } from '../net/url.ts';
import { ParseError } from '../internal.ts';

const WRONG_PASSWORD = [
  '用户名密码错误', '用户名或密码错误', '账号或密码错误', '用户名或密码有误',
  '账号或密码有误', '密码错误', '密码有误',
];
const SERVER_FAULT = /认证中心异常|系统繁忙|系统异常|服务异常|稍后再试|稍后重试/;
const SECOND_FACTOR = /二次认证|获取微信验证码|recheckcode/i;
const TAG = /<([a-z][\w:-]*)\b([^<>]*)>/gi;

function entities(value: string): string {
  return value.replace(/&(?:amp|lt|gt|quot|apos|nbsp|#x[\da-f]+|#\d+);/gi, match => {
    const text = match.slice(1, -1).toLowerCase();
    if (text.startsWith('#')) {
      const number = text[1] === 'x' ? Number.parseInt(text.slice(2), 16) : Number(text.slice(1));
      return number > 0 && number <= 0x10ffff ? String.fromCodePoint(number) : '\uFFFD';
    }
    return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' })[text] ?? match;
  });
}

function attributes(tag: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const [, name, quoted, single, plain] of matchAll(tag, /([^\s=/'"<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/g)) {
    const key = name!.toLowerCase();
    if (!result.has(key)) result.set(key, entities(quoted ?? single ?? plain ?? ''));
  }
  return result;
}

export interface LoginPage {
  fields: Map<string, string>;
  action: string | undefined;
  loginForm: boolean;
  remember: [string, string][];
  message: string;
}

export function readLoginPage(html: string): LoginPage {
  const fields = new Map<string, string>();
  const remember: [string, string][] = [];
  let action: string | undefined;
  let loginForm = false;
  let priority = 0;
  let message = '';
  const lower = html.toLowerCase();
  for (const match of matchAll(html, TAG)) {
    const [, tag, params] = match;
    const attrs = attributes(params!);
    const id = attrs.get('id')?.toLowerCase();
    const name = attrs.get('name');
    const value = attrs.get('value') ?? '';
    if (id === 'loginform') loginForm = true;
    switch (tag!.toLowerCase()) {
      case 'form':
        if (id === 'loginform') {
          action = attrs.get('action');
        }
        break;
      case 'input':
        if (name || id) fields.set((name ?? id)!.toLowerCase(), value);
        if (remember.length < 2 && name && /^remember[\w-]*$/i.test(name)) {
          remember.push([name, !value || value === 'false' || value === '0' ? 'true' : value]);
        }
        break;
    }
    const rank = id === 'errormsg' ? 1 : id !== 'errormsghide' ? 0 :
      attrs.get('class')?.split(/\s+/).includes('script_red') ? 3 : 2;
    if (rank <= priority) continue;
    const start = match.index! + match[0].length;
    const end = lower.indexOf('</' + tag!.toLowerCase(), start);
    if (end < 0) continue;
    const text = entities(html.slice(start, end).replace(/<[^>]*>/g, '')).trim();
    if (text && text !== '请输入正确信息') {
      message = text;
      priority = rank;
    }
  }
  return { fields, action, loginForm, remember, message };
}

export type LoginClassification = 'need-second-factor' | 'wrong-password' | 'success';

export function classifyLoginHtml(html: string, page = readLoginPage(html)): LoginClassification {
  if (WRONG_PASSWORD.some(marker => html.includes(marker))) return 'wrong-password';
  const hasWxCode = page.fields.has('wxcode') || /\bname\s*=\s*["']wxcode["']/i.test(html);
  if (/错误|有误|失败/.test(page.message) && !html.includes('二次认证') && !hasWxCode) return 'wrong-password';
  if (hasWxCode || SECOND_FACTOR.test(html)) return 'need-second-factor';
  return page.loginForm ? 'wrong-password' : 'success';
}

export function schoolFault(message: string): boolean {
  return SERVER_FAULT.test(message);
}

export function friendlyCasError(message: string, webvpn: boolean): string {
  if (!schoolFault(message)) return message;
  const hint = webvpn ? '。' : '；如果一直这样，也可以在登录框换成「校外 WebVPN」方式试试。';
  return `${message}（这是学校统一身份认证系统暂时出了问题，不是账号或密码错误。请过几分钟再试${hint}）`;
}

export function loginFormAction(page: LoginPage, fallback: string): string {
  const action = page.action ? parseUrl(page.action, fallback) : parseUrl(fallback);
  if (!action || action.origin !== CAS_ORIGIN || action.username || action.password ||
      !action.pathname.startsWith('/tpass/')) throw new ParseError('cas', '统一认证表单提交地址无效');
  return action.href;
}
