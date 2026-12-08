// 全局运行时上下文：宿主、核心实例、状态信号、平台形态、时钟。页面只从这里取依赖。
import { computed, signal } from '@preact/signals';
import type { AppInfo, AppState, HostBridge, Platform, SuperJLU } from '../types.ts';
import { shDate } from './time.ts';
import { layout } from '../tokens.ts';

export const ctx = { host: null as unknown as HostBridge, app: null as unknown as SuperJLU };
export const info = signal<AppInfo>({ platform: 'web-dev', osVersion: '', appVersion: '', build: '', locale: 'zh-CN', colorScheme: 'light', reduceMotion: false, safeArea: { top: 0, right: 0, bottom: 0, left: 0 }, capabilities: [], debug: false });
export const state = signal<AppState>(null as unknown as AppState);
/** 登录浮层每成功一次 +1：页面据此丢掉之前的「登录已过期」并重读（UI8-2；核心不会因为某个页面的请求过期而改 session）。 */
export const loginDone = signal(0);

/** 绑定核心：state 是不可变快照，按切片 computed 订阅（切片引用不变时不会重渲染）。 */
export function bindApp(host: HostBridge, app: SuperJLU) {
  ctx.host = host; ctx.app = app;
  state.value = app.state.get();
  app.state.subscribe(v => { state.value = v; });
}
export const sel = <T,>(f: (s: AppState) => T) => computed(() => f(state.value));

export const platform = computed<Platform>(() => info.value.platform);
export const isMobile = computed(() => platform.value === 'ios' || platform.value === 'android' || platform.value === 'wechat');
export const viewport = signal({ w: typeof innerWidth === 'number' ? innerWidth : 1280, h: typeof innerHeight === 'number' ? innerHeight : 800 });
/** 导航形态：桌面宿主（macOS/Windows/Linux，最小窗宽 720）始终侧边栏；移动端与浏览器按宽度——宽屏（平板/横屏）侧边栏，窄屏底部 tab。 */
export const navMode = computed<'tabs' | 'sidebar'>(() => {
  const p = platform.value;
  if (p === 'macos' || p === 'windows' || p === 'linux') return 'sidebar';
  return viewport.value.w >= layout.wideBreakpoint ? 'sidebar' : 'tabs';
});
export const sidebarCompact = computed(() => navMode.value === 'sidebar' && viewport.value.w < 900);
export const hasCap = (c: AppInfo['capabilities'][number]) => info.value.capabilities.includes(c);

/** 分钟时钟：对齐整分钟刷新；回到前台时立即刷新。 */
let nowFn = () => new Date();
/** 演示/截图/测试用：替换"现在"（FakeApp 的 now 参数）。生产宿主不调用。 */
export function setNowSource(f: () => Date) { nowFn = f; clock.value = f(); }
export const clock = signal(new Date());
export const today = computed(() => shDate(clock.value));
let tickTimer: ReturnType<typeof setTimeout> | undefined;
export function startClock() {
  const tick = () => { clock.value = nowFn(); clearTimeout(tickTimer); tickTimer = setTimeout(tick, 60_000 - (Date.now() % 60_000) + 50); };
  tick();
  return tick;
}

/** 轻触感：只在声明了 haptics 能力的宿主上调用。 */
export function haptic(kind: 'light' | 'medium' | 'success' | 'warning' | 'error' | 'selection' = 'selection') {
  if (hasCap('haptics')) ctx.host.ui.haptic?.(kind).catch(() => {});
}
