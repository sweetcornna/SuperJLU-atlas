// 导航状态（signals）+ 深链 + 切换耗时打点。
import { signal } from '@preact/signals';
import { initialNav, navBack, navReduce, parseDeepLink, toHash, type DeepLink, type NavAction, type Route, type TabId } from './router.ts';

export const nav = signal(initialNav());
/** 页面意图：深链里 tab 之后的部分（如 schedule/week/5），由对应页面消费后清空。 */
export const intent = signal<DeepLink | null>(null);
/** 最近若干次 tab 切换耗时（ms，从点击到下一帧回调；含 vsync 等待，60Hz 下天然接近 16.7），供诊断读取。纯主线程耗时见 e2e shell.test。 */
export const perf = { tabSwitch: [] as number[] };

export function dispatch(a: NavAction) {
  const before = nav.value;
  const next = navReduce(before, a);
  if (next === before) return;
  if (next.tab !== before.tab && typeof performance === 'object') {
    const t0 = performance.now();
    requestAnimationFrame(() => { perf.tabSwitch.push(performance.now() - t0); if (perf.tabSwitch.length > 50) perf.tabSwitch.shift(); });
  }
  nav.value = next;
}
export const goTab = (tab: TabId) => dispatch({ type: 'tab', tab });
export const push = (route: Route, tab?: TabId) => dispatch(tab ? { type: 'push', route, tab } : { type: 'push', route });
/** 用户主动返回（返回按钮、系统返回键）才播出栈动画；切账号、深链等清栈直接换页。由 Shell 的 TabView 读取后清掉。 */
export const navHint = { userPop: false };
const hint = () => { navHint.userPop = true; setTimeout(() => { navHint.userPop = false; }, 0); };
export const pop = () => { hint(); dispatch({ type: 'pop' }); };
export function back(): boolean {
  const n = navBack(nav.value);
  if (!n) return false;
  hint();
  nav.value = n;
  return true;
}
export function openDeepLink(url: string): boolean {
  const d = parseDeepLink(url);
  if (!d) return false;
  dispatch({ type: 'tab', tab: d.tab });
  if (d.path.length) intent.value = d;
  return true;
}
export const currentHash = () => toHash(nav.value);
