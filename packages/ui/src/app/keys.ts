// 键盘快捷键：全局（切 tab、同步、设置、返回、关闭浮层）+ 当前页注册的局部快捷键。
import { nav, goTab, back as navBackFn, push } from './nav.ts';
import { closeTop, anyOverlay } from './overlay.ts';
import { TAB_IDS, type TabId } from './router.ts';
import { toast, errorText } from './toast.ts';
import { SYNC_TOAST, syncAll } from './syncResult.ts';

type Handler = (e: KeyboardEvent) => boolean | void;
const pageKeys = new Map<TabId, Set<Handler>>();
export function registerKeys(tab: TabId, h: Handler): () => void {
  const set = pageKeys.get(tab) ?? pageKeys.set(tab, new Set()).get(tab)!;
  set.add(h);
  return () => { set.delete(h); };
}
/** 侧边栏顺序：⌘/Ctrl + 1…7 */
export const SHORTCUT_ORDER: TabId[] = ['schedule', 'grades', 'exams', 'academic', 'rooms', 'notices', 'more'];
const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

/** 搜索浮层（⌘/Ctrl+K、底栏圆钮、侧栏第一行）：按需加载，不进首屏。 */
export const openAsk = () => { import('../pages/ask/index.tsx').then(m => m.toggleAsk(), e => toast(errorText(e, '搜索没能打开，请重试'), { kind: 'error' })); };

export async function runCommand(name: string) {
  if (name === 'sync') {
    toast('正在同步教务数据…', { key: SYNC_TOAST });
    await syncAll(errorText);
  } else if (name === 'settings') goTab('more');
  else if (name === 'search') openAsk();
  else if (name.startsWith('open-tab:')) { const t = name.slice(9); if ((TAB_IDS as readonly string[]).includes(t)) goTab(t as TabId); }
}

export function startKeys(isMac: boolean) {
  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.isComposing) return;
    const mod = isMac ? e.metaKey : e.ctrlKey;
    if (e.key === 'Escape') { if (closeTop()) e.preventDefault(); return; }
    if (mod && !e.shiftKey && !e.altKey && /^[1-7]$/.test(e.key)) { e.preventDefault(); goTab(SHORTCUT_ORDER[+e.key - 1]!); return; }
    if (mod && (e.key === 'r' || e.key === 'R') && !e.shiftKey) { e.preventDefault(); void runCommand('sync'); return; }
    if (mod && (e.key === 'k' || e.key === 'K') && !e.shiftKey && !e.altKey) { e.preventDefault(); openAsk(); return; }
    if (mod && e.key === ',') { e.preventDefault(); goTab('more'); return; }
    if ((mod && e.key === '[') || (e.altKey && e.key === 'ArrowLeft')) { if (!anyOverlay() && navBackFn()) e.preventDefault(); return; }
    if (anyOverlay()) return;
    // 页面的 ⌘/Ctrl+Enter（教室页提交查询）：焦点在输入框里也交给页面；其余带修饰键的组合不交给页面
    const submit = mod && e.key === 'Enter' && !e.shiftKey && !e.altKey;
    if (!submit && (typing(e.target) || mod || e.altKey)) return;
    for (const h of pageKeys.get(nav.value.tab) ?? []) if (h(e)) { e.preventDefault(); return; }
  };
  addEventListener('keydown', onKey);
  return () => removeEventListener('keydown', onKey);
}
export { push };
