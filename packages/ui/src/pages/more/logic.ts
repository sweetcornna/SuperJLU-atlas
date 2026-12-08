// 更多页纯逻辑：编码、文件名、网络检测结论、会话文案、小组件说明。无 DOM 依赖，node --test 直接测。
import type { AppState, Platform, Capability } from '../../types.ts';

/** UTF-8 文本 ↔ base64（宿主 file.save / file.pick 用 base64）。分块避免长字符串 apply 爆栈。 */
export function utf8ToB64(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
export function b64ToUtf8(b: string): string {
  const bin = atob(b);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

/** 导出文件名：SuperJLU-课表修改-20261027.json */
export const fileName = (what: string, date: string, ext: string) => `SuperJLU-${what}-${date.replace(/-/g, '')}.${ext}`;

export const REMINDER_OPTIONS: (number | null)[] = [null, 5, 10, 15, 30];
export const reminderLabel = (m: number | null) => (m == null ? '关' : `提前 ${m} 分钟`);

export interface NetItem { name: string; ok: boolean; ms: number | null; detail: string }
export interface Verdict { tone: 'ok' | 'warn' | 'bad'; title: string; text: string; suggest: 'webvpn' | 'direct' | null }
/**
 * 由核心 network.check() 的四项结果（统一认证 / 教务系统 / 学校 OA（直连检测）/ WebVPN 门户，顺序固定）得出结论与建议的连接方式。
 * 按名称找项，找不到时按核心的固定顺序回退。
 */
export function networkVerdict(items: NetItem[], route: 'direct' | 'webvpn'): Verdict | null {
  if (!items.length) return null;
  const find = (re: RegExp, i: number) => items.find(x => re.test(x.name)) ?? items[i];
  const cas = find(/统一认证/, 0), jw = find(/教务/, 1), vpn = find(/WebVPN/i, 3);
  if (items.every(x => !x.ok)) return { tone: 'bad', title: '连不上学校网站', text: '请检查设备是否联网；如果网络正常，可能是学校服务暂时不可用。', suggest: null };
  if (jw && !jw.ok && vpn?.ok) {
    return route === 'webvpn'
      ? { tone: 'warn', title: '看起来你在校外', text: '已在使用 WebVPN，校内系统会经 WebVPN 访问。', suggest: null }
      : { tone: 'warn', title: '看起来你在校外', text: '直连教务失败，但 WebVPN 可用。切换到 WebVPN 后即可在校外同步。', suggest: 'webvpn' };
  }
  if (jw?.ok && route === 'webvpn') return { tone: 'ok', title: '可以直连教务', text: '你现在能直接访问教务系统，改用直连通常更快、更稳定。', suggest: 'direct' };
  if (items.some(x => !x.ok)) return { tone: 'warn', title: '部分站点暂时连不上', text: (cas && !cas.ok ? '统一认证不可用时无法登录。' : '') + '可以稍后再试。', suggest: null };
  return { tone: 'ok', title: '连接正常', text: route === 'webvpn' ? '当前经 WebVPN 访问校内系统。' : '当前直连学校网站。', suggest: null };
}

/** 账号卡副标题。 */
export function accountLine(st: Pick<AppState, 'account' | 'session' | 'demo'>): string {
  if (st.demo) return '演示模式 · 使用内置示例数据，不联网';
  if (!st.account) return '登录后同步课表、成绩与考试';
  const s = st.session.jwxt;
  const label = s === 'ok' ? '教务会话有效' : s === 'expired' ? '登录已过期' : s === 'checking' ? '正在验证…' : '教务会话未验证';
  return `${st.account.username} · ${label}`;
}

export interface WidgetGuide { title: string; steps: string[] }
/** 各平台添加小组件 / 常驻入口的步骤；返回 null 表示该平台没有小组件能力。 */
export function widgetGuide(p: Platform, caps: readonly Capability[]): WidgetGuide | null {
  if (p === 'ios') return { title: 'iPhone 主屏幕小组件', steps: ['在主屏幕空白处长按，直到图标开始晃动。', '点左上角的「编辑」→「添加小组件」。', '搜索「SuperJLU」，选择尺寸后点「添加小组件」。'] };
  if (p === 'android') return { title: 'Android 桌面小组件', steps: ['在桌面空白处长按，选择「小组件」或「窗口小工具」。', '找到「SuperJLU」，按住拖到桌面上。', '小组件会显示今天的课程，并在课表变化后自动更新。'] };
  if (p === 'macos') return { title: 'macOS 小组件与菜单栏', steps: ['点屏幕右上角的日期时间打开通知中心，滚到底部点「编辑小组件」。', '搜索「SuperJLU」，把小组件拖到通知中心或桌面。', caps.includes('menu-bar') ? '菜单栏图标也会显示下一节课，点它可以快速打开课表。' : '也可以从程序坞打开 SuperJLU 查看课表。'] };
  if (caps.includes('tray')) return { title: p === 'windows' ? 'Windows 托盘' : '系统托盘', steps: ['SuperJLU 运行时会在系统托盘显示图标，悬停可以看到下一节课。', '右键托盘图标可以同步、打开设置或退出。', p === 'windows' ? '图标被收起时，点任务栏右侧的「^」把它拖到常显区域。' : '如果看不到托盘图标，请确认桌面环境支持 StatusNotifier 托盘。'] };
  return null;
}
