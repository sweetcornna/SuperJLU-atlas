// 把核心/宿主抛出的各种错误归一成"给人看的"一类 + 一句话（登录、教室、通知、更多共用）。
// 核心对外可能抛：UserError {code,message}（LoginStep、ModuleStatus）、NetworkError {kind,status}、SessionExpiredError {site}、
// ParseError {where}（类名经 #core 块压缩后不可靠，这里一律按字段鸭子类型判断）、HostError {code}（原生桥）、普通 Error。
import type { UserError } from '../../types.ts';

export type ErrorKind = UserError['code'] | 'incomplete' | 'demo' | 'cancelled';
export interface Friendly { kind: ErrorKind; title: string; text: string }

const USER_CODES = new Set<string>(['offline', 'session-expired', 'need-vpn', 'school-down', 'parse', 'denied', 'rate-limited', 'wrong-password', 'need-second-factor', 'internal']);
const HOST_OFFLINE = new Set(['network', 'timeout', 'tls']);

export const TITLES: Record<ErrorKind, string> = {
  offline: '连不上学校网络', 'session-expired': '登录已过期', 'need-vpn': '需要通过 WebVPN', 'school-down': '学校系统暂时故障',
  parse: '学校返回的数据看不懂', denied: '没有访问权限', 'rate-limited': '操作太频繁', 'wrong-password': '账号或密码不对',
  'need-second-factor': '还差微信验证码', internal: '出了点问题', incomplete: '数据不完整', demo: '演示模式', cancelled: '已取消',
};
const DEFAULTS: Record<ErrorKind, string> = {
  offline: '请检查网络连接；在校外请改用 WebVPN。',
  'session-expired': '请重新登录后再试。',
  'need-vpn': '校外网络无法直连教务，请改用 WebVPN 登录。',
  'school-down': '学校服务器暂时没有正常响应，请稍后再试。',
  parse: '学校页面格式可能变了，请稍后再试或反馈问题。',
  denied: '学校拒绝了这次访问，请确认账号权限后再试。',
  'rate-limited': '请稍等一会儿再试。',
  'wrong-password': '账号是邮箱前缀（不是学号），请检查后重试。',
  'need-second-factor': '请输入微信验证码。',
  internal: '请稍后再试；如果一直失败，请重新打开 SuperJLU。',
  incomplete: '教务返回的记录缺页或重复，无法确认结果。为避免误导，这次不显示结果，请重试。',
  demo: '演示模式使用内置示例数据，不连接学校系统。',
  cancelled: '操作已取消。',
};

/** 技术性文案（HTTP 码、接口名、堆栈、JS 异常名）不直接给用户看（v1 showRoomFailure 的过滤，ui-B15 的 UI 侧）。 */
const TECHNICAL = /HTTP\s*\d{3}|Traceback|cxkxjs|\.do\b|Expecting value|JSONDecodeError|SyntaxError|TypeError|ReferenceError|RangeError|undefined is not|null is not|is not a function|Cannot read prop|\bat [\w.$]+ \(|\bstack\b/i;
const INCOMPLETE = /无法确认查询结果|未获取完整|分页重复/;

const str = (v: unknown) => (typeof v === 'string' ? v : '');

export function isTechnical(message: string): boolean { return message.length > 160 || TECHNICAL.test(message); }

function kindOf(e: Record<string, unknown>, message: string): ErrorKind {
  if (/演示模式/.test(message)) return 'demo';
  const code = str(e.code), kind = str(e.kind), status = typeof e.status === 'number' ? e.status : 0;
  if (typeof e.where === 'string') return INCOMPLETE.test(message) ? 'incomplete' : 'parse';
  if (typeof e.site === 'string') return 'session-expired';
  if (kind) {
    if (kind === 'need-vpn') return 'need-vpn';
    if (kind !== 'http') return 'offline';
    return status === 429 ? 'rate-limited' : status === 403 ? 'denied' : 'school-down';
  }
  if (code === 'parse') return INCOMPLETE.test(message) ? 'incomplete' : 'parse';
  if (code === 'cancelled') return 'cancelled';
  if (HOST_OFFLINE.has(code)) return 'offline';
  if (USER_CODES.has(code)) return code as ErrorKind;
  if (INCOMPLETE.test(message)) return 'incomplete';
  return 'internal';
}

/** 任意值 → {kind,title,text}；永不抛错，text 非空且不超过 160 字。 */
export function classify(e: unknown): Friendly {
  let kind: ErrorKind = 'internal', message = '';
  try {
    if (typeof e === 'string') message = e;
    else if (e && typeof e === 'object') {
      message = str((e as Record<string, unknown>).message);
      kind = kindOf(e as Record<string, unknown>, message);
    }
    if (kind === 'internal' && /演示模式/.test(message)) kind = 'demo';
    if (kind === 'internal' && /尚未装配/.test(message)) message = '这个版本还不支持这项功能。';
  } catch { /* 古怪对象（getter 抛错等）：按 internal 处理 */ }
  message = message.trim();
  const text = message && !isTechnical(message) ? message : DEFAULTS[kind];
  return { kind, title: TITLES[kind], text };
}

/** 是否值得给"重新登录"出口。 */
export const needsLogin = (k: ErrorKind) => k === 'session-expired';
