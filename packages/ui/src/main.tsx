// 启动：识别宿主 → info → 平台属性 → 核心 init（只读本机存储，不联网）→ 首帧渲染 → ui.ready。
import { render } from 'preact';
import '../../design/generated/tokens.css';
import './styles/base.css';
import './styles/components.css';
import './styles/shell.css';
import './pages/schedule/schedule.css';
import type { FakeSeed } from './fake/index.ts';
import type { AppInfo, HostBridge, HostEvent } from './types.ts';
import { detectHostKind, createHost } from './bridge/index.ts';
import { bindApp, info, viewport, startClock, setNowSource, ctx } from './app/context.ts';
import { startTheme, systemScheme } from './app/theme.ts';
import { startKeys, runCommand } from './app/keys.ts';
import { back, nav, openDeepLink, currentHash, goTab } from './app/nav.ts';
import { closeTop } from './app/overlay.ts';
import { Shell } from './app/Shell.tsx';

const root = document.documentElement;

function applySafe(s: AppInfo['safeArea']) {
  for (const k of ['top', 'right', 'bottom', 'left'] as const) root.style.setProperty('--host-safe-' + k, Math.max(0, +s[k] || 0) + 'px');
}
function applyPlatform(i: AppInfo) {
  root.dataset.platform = i.platform;
  root.dataset.form = i.platform === 'ios' || i.platform === 'android' || i.platform === 'wechat' ? 'mobile' : 'desktop';
  root.toggleAttribute('data-reduce-motion', i.reduceMotion);
  applySafe(i.safeArea);
}

/** 宿主事件 → UI 行为。返回键顺序：浮层 → 子页出栈 → 回课表 → 交还原生（退到后台）。 */
function onHostEvent(host: HostBridge, e: HostEvent, tick: () => void) {
  switch (e.type) {
    case 'back': host.back?.handled(closeTop() || back()); break;
    case 'deepLink': openDeepLink(e.url); break;
    case 'command': void runCommand(e.name); break;
    case 'colorScheme': systemScheme.value = e.value; break;
    case 'resume': tick(); break;
    default: break;
  }
}

async function boot() {
  const kind = detectHostKind();
  const corePromise = import('#core'); // 与宿主握手并行下载核心块
  const host = await createHost(kind, applySafe);
  const i = await host.info();
  info.value = i;
  applyPlatform(i);
  const q = new URLSearchParams(location.search);
  // 只有 mock 宿主（浏览器开发/测试）才传这些；seed/latency 是 FakeApp 专有，真实核心只认 now（多余字段被忽略）。
  let opts: { now?: () => Date; seed?: FakeSeed; latency?: number } = {};
  if (kind === 'mock') {
    // 开发/截图/测试：?seed=student|demo|empty|loading|error|noterm&now=2026-10-27T10:20:00%2B08:00&latency=0
    const nowQ = q.get('now'), off = nowQ ? Date.parse(nowQ) - Date.now() : 0;
    const now = () => new Date(Date.now() + off);
    if (nowQ && Number.isFinite(off)) setNowSource(now);
    opts = { now, seed: (q.get('seed') as FakeSeed | null) ?? 'student', latency: q.has('latency') ? +q.get('latency')! : 450 };
  }
  const { createSuperJLU } = await corePromise;
  const app = createSuperJLU(host, opts);
  await app.init();
  bindApp(host, app);
  const tick = startClock();
  startTheme();
  startKeys(i.platform === 'macos' || i.platform === 'ios' || (i.platform === 'web-dev' && /Mac/.test(navigator.platform)));
  host.on(e => onHostEvent(host, e, tick));
  addEventListener('resize', () => { viewport.value = { w: innerWidth, h: innerHeight }; });
  viewport.value = { w: innerWidth, h: innerHeight };

  // 浏览器开发态：地址栏 #/tab 与导航同步，便于刷新与分享链接
  if (kind === 'mock') {
    if (location.hash.length > 2) openDeepLink(location.hash);
    addEventListener('hashchange', () => { if (location.hash !== currentHash()) openDeepLink(location.hash); });
    nav.subscribe(() => { const h = currentHash(); if (location.hash !== h) history.replaceState(null, '', h); });
    // 浏览器里模拟 Android 返回键：Alt+Backspace
    addEventListener('keydown', e => { if (e.altKey && e.key === 'Backspace') { e.preventDefault(); if (!(closeTop() || back())) goTab('schedule'); } });
  }

  const el = document.getElementById('app')!;
  render(<Shell />, el);
  requestAnimationFrame(() => requestAnimationFrame(() => {
    root.dataset.ready = '1'; // bench 约定：document.documentElement.dataset.ready === '1'
    host.ui.ready().catch(() => {});
  }));
  if (__SJ_DEV__) Object.assign(window, { __sj: { host, app, nav, ctx } });
}

boot().catch(err => {
  console.error(err);
  const el = document.getElementById('app');
  if (el) {
    el.textContent = '';
    const p = document.createElement('p');
    p.className = 'boot-error';
    p.textContent = 'SuperJLU 启动失败：' + (err instanceof Error ? err.message : String(err)) + '。请重新打开应用。';
    el.append(p);
  }
});
