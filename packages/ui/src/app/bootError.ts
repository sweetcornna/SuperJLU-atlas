// 启动失败页：宿主握手、核心块下载、核心 init（只读本机存储）或首帧渲染任一步失败时显示。
// 画完之后通知宿主 ui.failed(code, reason?)（见 bridge/PROTOCOL.md §5），原生据此撤下启动遮罩——否则用户只会看到永久空白。
// 恢复操作：重新启动（重载页面）、导出诊断信息、重置本地数据（二次确认后清空 host.store）。纯 DOM：这时 Preact 外壳还没起来。
import type { AppInfo, HostBridge } from '../types.ts';

export type BootPhase = 'host' | 'core-load' | 'init' | 'render';

const SHORT = /^[a-z][a-z0-9-]{0,31}$/;
/** 错误自带的短代码（UserError / HostError 的 code），用作 ui.failed 的第二个参数；没有或不规范时为 null。 */
export function failureReason(err: unknown): string | null {
  const c = err && typeof err === 'object' ? (err as { code?: unknown }).code : undefined;
  return typeof c === 'string' && SHORT.test(c) ? c : null;
}

const WHAT: Record<BootPhase, string> = {
  host: '与系统外壳的连接没有建立。请完全退出 SuperJLU 后重新打开。',
  'core-load': '应用组件没有加载成功。请重新启动；如果一直失败，请更新或重新安装 SuperJLU。',
  init: '读取本机保存的数据时出错（存储可能已损坏或无法解密）。可以先重新启动；如果一直失败，请导出诊断信息反馈，或重置本地数据后重新登录。',
  render: '界面初始化出错。请重新启动；如果一直失败，请导出诊断信息反馈。',
};

/** 重置本地数据：宿主实现了 store.clearAll（契约 v1.3）就整档清理——不需要解密，档案打不开也能清；
 *  只有宿主明确回 unsupported（旧外壳）或根本没有这个方法时才退回 list + 逐键 delete。其他错误照实报给用户。 */
export async function resetStore(host: Pick<HostBridge, 'store'>): Promise<void> {
  if (host.store.clearAll) {
    try { await host.store.clearAll(); return; }
    catch (e) { if (failureReason(e) !== 'unsupported') throw e; }
  }
  const names = await host.store.list();
  await Promise.all(names.map(n => host.store.delete(n)));
}

/** 诊断文本：只含版本、平台、阶段与错误本身（不含账号、课表、成绩等个人数据）。 */
export function diagnosticsText(o: { phase: BootPhase; err: unknown; info: AppInfo | null; at: Date; ua: string; version: string }): string {
  const e = o.err as { name?: unknown; message?: unknown; stack?: unknown } | null;
  const msg = e && typeof e === 'object' && typeof e.message === 'string' ? e.message : String(o.err);
  const stack = e && typeof e === 'object' && typeof e.stack === 'string' ? e.stack.split('\n').slice(0, 12).join('\n') : '';
  const i = o.info;
  return [
    'SuperJLU 启动诊断',
    '时间: ' + o.at.toISOString(),
    '界面版本: ' + o.version,
    '平台: ' + (i ? `${i.platform} ${i.osVersion} · 应用 ${i.appVersion} (${i.build})` : '未知（宿主信息不可用）'),
    '阶段: ' + o.phase,
    '错误代码: ' + (failureReason(o.err) ?? '无'),
    '错误: ' + (e && typeof e === 'object' && typeof e.name === 'string' ? e.name + ': ' : '') + msg,
    'UA: ' + o.ua,
    ...(stack ? ['', stack] : []),
  ].join('\n');
}

function utf8Base64(s: string): string {
  let bin = '';
  for (const b of new TextEncoder().encode(s)) bin += String.fromCharCode(b);
  return btoa(bin);
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}
function button(label: string, variant: 'primary' | 'secondary' | 'danger' | 'plain', run: () => void): HTMLButtonElement {
  const b = el('button', 'btn btn-' + variant + ' btn-md');
  b.type = 'button';
  b.append(el('span', 'btn-label', label));
  b.addEventListener('click', run);
  return b;
}

export interface BootFailure { phase: BootPhase; err: unknown; host: HostBridge | null; info: AppInfo | null }

/** 画错误页并在下一帧之后通知宿主 ui.failed。重复调用只画一次。 */
export function showBootError({ phase, err, host, info }: BootFailure, doc: Document = document): void {
  const root = doc.documentElement, app = doc.getElementById('app');
  if (!app || root.dataset.failed) return;
  root.dataset.failed = phase;
  if (!root.dataset.theme) root.dataset.theme = info?.colorScheme ?? (matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const diag = diagnosticsText({ phase, err, info, at: new Date(), ua: navigator.userAgent, version: __SJ_VERSION__ });
  const what = phase === 'init' && info?.platform === 'macos' && failureReason(err) === 'crypto'
    ? '读取本机加密数据失败。如果诊断信息提示钥匙串无法访问，请先从菜单栏选择「SuperJLU → 允许访问钥匙串…」，然后点「重新启动」。重置数据无法恢复钥匙串权限。'
    : WHAT[phase];

  const page = el('main', 'boot-error');
  page.setAttribute('aria-labelledby', 'boot-error-title');
  const title = el('h1', 'boot-error-title t-title2', 'SuperJLU 没能启动');
  title.id = 'boot-error-title';
  const status = el('p', 'boot-error-status t-footnote');
  status.setAttribute('role', 'status');
  const say = (s: string) => { status.textContent = s; };
  const details = el('details', 'boot-error-diag');
  details.append(el('summary', 't-footnote', '诊断信息'), el('pre', 't-caption', diag));

  const actions = el('div', 'boot-error-actions');
  actions.append(button('重新启动', 'primary', () => location.reload()));
  actions.append(button('导出诊断信息', 'secondary', () => {
    if (host && info?.capabilities.includes('file-save')) {
      const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 13);
      host.file.save({ name: `superjlu-diagnostics-${stamp}.txt`, mime: 'text/plain', data: utf8Base64(diag) })
        .then(r => say(r === 'cancelled' ? '' : '诊断信息已导出。'), () => { details.open = true; say('没能导出文件；诊断信息已在下方展开，可以长按/选中复制。'); });
    } else { details.open = true; say('诊断信息已在下方展开，可以选中复制后反馈。'); }
  }));
  if (host) {
    const confirm = el('div', 'boot-error-confirm');
    confirm.hidden = true;
    confirm.setAttribute('role', 'group');
    confirm.setAttribute('aria-label', '确认重置本地数据');
    const resetBtn = button('重置本地数据…', 'plain', () => { confirm.hidden = false; resetBtn.hidden = true; (confirm.querySelector('button') as HTMLButtonElement | null)?.focus(); });
    confirm.append(
      el('p', 't-callout', '重置会删除这台设备上保存的登录信息、课表与成绩缓存、自定义方案；学校教务里的数据不受影响，重置后需要重新登录并同步。确定要重置吗？'),
      button('取消', 'secondary', () => { confirm.hidden = true; resetBtn.hidden = false; resetBtn.focus(); }),
      button('确认重置', 'danger', () => {
        say('正在重置…');
        resetStore(host)
          .then(() => { say('本地数据已清除，正在重新启动…'); location.reload(); }, e => say('重置失败：' + (e instanceof Error ? e.message : String(e))));
      }),
    );
    actions.append(resetBtn);
    page.append(title, el('p', 'boot-error-what t-callout', what), actions, confirm, status, details);
  } else {
    page.append(title, el('p', 'boot-error-what t-callout', what), actions, status, details);
  }
  app.textContent = '';
  app.append(page);
  // 和 ui.ready 一样等首帧画出来再通知（原生撤遮罩后不会露出空白）；旧外壳不认识这个 op 时回 unsupported，忽略
  const failed = host?.ui.failed; // 契约 v1.3 HostBridge.ui.failed?
  if (failed) requestAnimationFrame(() => requestAnimationFrame(() => { failed(phase, failureReason(err) ?? undefined).catch(() => {}); }));
}
