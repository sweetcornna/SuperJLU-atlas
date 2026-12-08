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
export function accountLine(st: Pick<AppState, 'account' | 'session' | 'demo' | 'legacyLoginNeedsConfirmation'>): string {
  if (st.demo) return '演示模式 · 使用内置示例数据，不联网';
  if (!st.account) return st.legacyLoginNeedsConfirmation ? '已导入旧版资料，请重新登录一次以确认账号' : '登录后同步课表、成绩与考试';
  const s = st.session.jwxt;
  const label = s === 'ok' ? '教务会话有效' : s === 'expired' ? '登录已过期' : s === 'checking' ? '正在验证…' : '教务会话未验证';
  return `${st.account.username} · ${label}`;
}

/** 「数据与备份」脚注里的旧版资料提示；没有要提示的返回 undefined。
 *  已登录仍为真 = 旧版个人课表无法确认属于当前账号（旧版没记账号或账号不同），核心把它留在退出登录后的本地档案里。 */
export function legacyNote(st: Pick<AppState, 'account' | 'demo' | 'legacyLoginNeedsConfirmation'>): string | undefined {
  if (!st.legacyLoginNeedsConfirmation || st.demo) return undefined;
  return st.account
    ? '旧版的个人课表修改无法确认属于当前账号，没有自动并入。需要的话：退出登录后「导出课表修改」，再登录本账号「导入课表修改」。'
    : '已自动导入旧版的本地资料。旧版的登录不能沿用，请在上方「登录」重新完成一次。';
}

/** 宿主实际登记到的最晚提醒日期（核心 classReminderCoveredThrough，YYYY-MM-DD）→ 行副标题；没有信息时返回 undefined。 */
export function reminderCoverage(minutes: number | null, through: string | null | undefined): string | undefined {
  if (!minutes || typeof through !== 'string') return undefined;
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(through);
  return m ? `已安排到 ${Number(m[1])}月${Number(m[2])}日；之后打开一次 App 会自动续上` : undefined;
}

export interface WidgetGuide { title: string; steps: string[] }
/** 各平台添加小组件 / 常驻入口的步骤；返回 null 表示该平台没有小组件能力。 */
export function widgetGuide(p: Platform, caps: readonly Capability[]): WidgetGuide | null {
  if (p === 'ios') return { title: 'iPhone 主屏幕小组件', steps: ['在主屏幕空白处长按，直到图标开始晃动。', '点左上角的「编辑」→「添加小组件」。', '搜索「SuperJLU」，选择尺寸后点「添加小组件」。'] };
  if (p === 'android') return { title: 'Android 桌面小组件', steps: ['在桌面空白处长按，选择「小组件」或「窗口小工具」。', '找到「SuperJLU」，按住拖到桌面上。', '小组件会显示今天的课程，并在课表变化后自动更新。'] };
  // macOS 没有打包小组件扩展（只有 iOS 有），入口是菜单栏（apps/apple/macOS/StatusMenu.swift）
  if (p === 'macos') return caps.includes('menu-bar') ? { title: 'macOS 菜单栏', steps: ['SuperJLU 运行时，屏幕顶部的菜单栏会显示日历图标和下一节课的课程名。', '点菜单栏图标可以查看今天的课程，也可以打开课表、同步或进入设置。', '程序坞图标上的数字是今天还没上完的课数。'] } : null;
  if (caps.includes('tray')) return { title: p === 'windows' ? 'Windows 托盘' : '系统托盘', steps: ['SuperJLU 运行时会在系统托盘显示图标，悬停可以看到下一节课。', '右键托盘图标可以同步、打开设置或退出。', p === 'windows' ? '图标被收起时，点任务栏右侧的「^」把它拖到常显区域。' : '如果看不到托盘图标，请确认桌面环境支持 StatusNotifier 托盘。'] };
  return null;
}

// ---------- 课表修改备份（v1 superjlu-schedule-edits.json 与 Atlas 导出共用格式） ----------
// 与核心 readOverlay 一致：顶层只允许 {version?, terms} 或 {version?, ops}；terms 的值是 ops 数组或 {ops}；version 只能是 1 / 2 / 缺省。
// 核心没有"预览"接口，这里只做结构统计，真正的校验与应用以 importOverlay 的结果为准。
export interface BackupTerm { term: string; count: number; existing: number; current: boolean }
export interface BackupPreview { total: number; adds: number; edits: number; hides: number; other: number; terms: BackupTerm[] }

type Counted = Map<string, { count: number; adds: number; edits: number; hides: number; other: number }>;
function countOps(text: string, strict: boolean): Counted | string {
  let j: unknown;
  try { j = JSON.parse(text); } catch { return '内容不是有效的 JSON，请确认备份文本复制完整'; }
  const bad = '这不是 SuperJLU 课表修改备份（应为旧版「导出课表修改」或本应用导出的 JSON）';
  if (!j || typeof j !== 'object' || Array.isArray(j)) return bad;
  const o = j as Record<string, unknown>;
  if (o.version !== undefined && o.version !== 1 && o.version !== 2) return bad;
  let entries: [string, unknown][];
  if (o.terms && typeof o.terms === 'object' && !Array.isArray(o.terms)) entries = Object.entries(o.terms as Record<string, unknown>);
  else if (Array.isArray(o.ops)) entries = [['', o.ops]];
  else return bad;
  if (strict && Object.keys(o).some(k => k !== 'version' && k !== (Array.isArray(o.ops) && !o.terms ? 'ops' : 'terms'))) return bad;
  const out: Counted = new Map();
  for (const [term, raw] of entries) {
    const ops = Array.isArray(raw) ? raw : raw && typeof raw === 'object' && Array.isArray((raw as { ops?: unknown }).ops) ? (raw as { ops: unknown[] }).ops : null;
    if (!ops) { if (strict) return bad; continue; }
    const c = out.get(term) ?? { count: 0, adds: 0, edits: 0, hides: 0, other: 0 };
    for (const op of ops) {
      const k = op && typeof op === 'object' ? (op as { op?: unknown }).op : undefined;
      c.count++;
      if (k === 'add') c.adds++; else if (k === 'edit') c.edits++; else if (k === 'hide') c.hides++; else c.other++;
    }
    out.set(term, c);
  }
  return out;
}

/** 导入前的预览：多少条、属于哪个学期、会替换本机该学期的多少条已有修改（核心按学期整体替换，其他学期不动）。 */
export function previewBackup(text: string, currentDoc: string, currentTerm: string | null): BackupPreview | { error: string } {
  const got = countOps(text.trim(), true);
  if (typeof got === 'string') return { error: got };
  const mine = countOps(currentDoc, false);
  const existing = (term: string) => {
    if (typeof mine === 'string') return 0;
    const key = term || currentTerm || '';
    return (mine.get(key)?.count ?? 0) + (key === currentTerm || !term ? mine.get('')?.count ?? 0 : 0);
  };
  const p: BackupPreview = { total: 0, adds: 0, edits: 0, hides: 0, other: 0, terms: [] };
  for (const [term, c] of got) {
    if (!c.count) continue;
    p.total += c.count; p.adds += c.adds; p.edits += c.edits; p.hides += c.hides; p.other += c.other;
    const name = term || currentTerm || '当前学期';
    p.terms.push({ term: name, count: c.count, existing: existing(term), current: !term || term === currentTerm });
  }
  if (!p.total) return { error: '备份里没有课表修改' };
  return p;
}

/**
 * importOverlay 的结果 → 提示文案（UI9-2）。契约 v1.4 的 written 是本次实际写入的各学期条数（含其他学期、含暂未生效的）：
 * 总数 > 0 就算写入成功（可撤销）；旧核心没有 written 时退回 applied（只算当前学期）。title 是有提示或没写入时表单里的标题。
 * UI10-3：issues 不全是「没生效」——「教务更新了这门课，请核对个人修改」时修改已经生效——所以标题只说有几条提示，原因看表单里列出的原文。
 */
export function importSummary(r: { applied: number; issues: string[]; written?: { term: string; count: number }[] }, currentTerm: string | null) {
  const w = r.written;
  const total = w ? w.reduce((n, x) => n + x.count, 0) : r.applied;
  const other = w ? w.filter(x => x.term !== (currentTerm ?? '')).reduce((n, x) => n + x.count, 0) : 0;
  const head = `已导入 ${total} 项` + (other ? `（其中 ${other} 项属于其他学期）` : '');
  return {
    total, other,
    text: other ? head : `已导入 ${total} 项课表修改`,
    title: !total ? '没有导入任何修改' : r.issues.length ? `${head}，有 ${r.issues.length} 条提示` : head,
  };
}

/** 本机已有的课表修改条数（导出前判断是否为空）。 */
export function overlayCount(doc: string): number {
  const c = countOps(doc, false);
  return typeof c === 'string' ? 0 : [...c.values()].reduce((s, x) => s + x.count, 0);
}
