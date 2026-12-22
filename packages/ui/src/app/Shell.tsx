// 应用外壳：平台自适应导航（底部 tab / 侧边栏）、按 tab 保留 DOM 的页面容器、子页栈、全局横幅、浮层与提示。
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { nav, goTab, pop, dispatch, navHint, rehome } from './nav.ts';
import { TABS, loadTab, type PageModule, type PageProps } from './tabs.tsx';
import { navMode, sidebarCompact, state, ctx, platform, haptic, hasCap, viewport } from './context.ts';
import { overlays } from './overlay.ts';
import { animate, set, clear, read, tracker, project, reduced } from './motion.ts';
import { gesture as G, layout } from '../tokens.ts';
import { scheme } from './theme.ts';
import { SHORTCUT_ORDER, openAsk, runCommand } from './keys.ts';
import { lastSuccess, type OkMemo } from './syncResult.ts';
import { isChild, lookupRoute, type Route, type TabId } from './router.ts';
import { hm } from './time.ts';
import { Sidebar, TabBar, OverlayHost, ToastHost, Banner, IconButton, Spinner, Skeleton, ErrorBoundary, openMenu, openSheet, type NavItem } from '../components/index.ts';

const isMac = () => platform.value === 'macos' || platform.value === 'ios' || (platform.value === 'web-dev' && /Mac/.test(navigator.platform));

const pillRow = (n: number) => (n > 0 ? ' pill-row' + Math.min(n, 2) : '');

/**
 * 子页栈的转场（各平台手感，弹簧驱动、可打断）：
 *  iOS：新页从右侧滑入、下层页向左视差 30%；左边缘右滑返回全程跟手，松手按位移 / 速度决定出栈或弹回。
 *  Android：共享 X 轴（新页从右 15% 淡入，下层页左移淡出）；返回键同样有出场动画。
 *  桌面：轻微位移 + 淡入淡出。
 */
type Pose = { x?: number; o?: number };
function poses(w: number): { enter: Pose; under: Pose } {
  const p = platform.value;
  if (p === 'ios') return { enter: { x: w }, under: { x: -G.parallax * w } };
  if (p === 'android') return { enter: { x: G.androidEnter * w, o: 0 }, under: { x: -G.androidUnder * w, o: 0 } };
  return { enter: { x: G.desktopEnter, o: 0 }, under: { o: 0 } };
}
let swipedOut = false;

/** 压在「更多」栈里的考试 / 学业页。 */
function ChildPage({ active, route }: PageProps) {
  const id = route!.name as TabId, [mod, setMod] = useState<PageModule | null>(() => { const m = loadTab(id); return m instanceof Promise ? null : m; }), [err, setErr] = useState<unknown>(null);
  useEffect(() => { if (!mod) Promise.resolve(loadTab(id)).then(setMod, setErr); }, [id]);
  if (err) throw err;
  return mod ? <mod.default tab={id} active={active} /> : <div class="page" aria-busy="true"><div class="nav-bar"><Skeleton w={96} h={24} /></div><Skeleton h={120} r={24} /></div>;
}
const subPage = (mod: PageModule, id: TabId, name: string) => lookupRoute(mod.routes, name) ?? (id === 'more' && isChild(name) ? ChildPage : undefined);

function TabView({ id, active, stack }: { id: TabId; active: boolean; stack: Route[] }) {
  const [mod, setMod] = useState<PageModule | null>(() => { const m = loadTab(id); return m instanceof Promise ? null : m; });
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => { if (!mod) Promise.resolve(loadTab(id)).then(setMod, setErr); }, [id]);
  const label = TABS.find(t => t.id === id)!.label;
  // UI4-P2-3：栈里有本页不认识的子路由（外部深链、将来别的 push 来源）→ 回落到这个 tab 的首页。只在提交后清栈，不在渲染中派发。
  const known = !mod || stack.every(r => subPage(mod, id, r.name));
  useEffect(() => { if (!known) dispatch({ type: 'root', tab: id }); }, [known, id]);
  const shown = known && mod ? stack : [];
  const els = useRef<(HTMLDivElement | null)[]>([]);
  const prev = useRef(shown);
  // 转场期间下层页保持可见（reveal）；出栈的页在动画播完前继续渲染（exiting）
  const [exiting, setExiting] = useState<{ r: Route; i: number } | null>(null);
  const [reveal, setReveal] = useState(false);
  const pushing = shown.length > prev.current.length;
  // 只有用户主动返回（且这个 tab 在前台、只退一层）才播出栈动画；其余清栈（切账号、退出演示、深链）直接换页
  const popping = shown.length === prev.current.length - 1 && navHint.userPop && active && !swipedOut && !reduced();
  // 出栈当帧就把出场页留在原位（同一 key，DOM 与滚动位置都不丢），之后由 exiting 状态接管直到动画播完
  const out = exiting ?? (popping ? { r: prev.current[prev.current.length - 1]!, i: prev.current.length } : null);
  useLayoutEffect(() => {
    const before = prev.current;
    prev.current = shown;
    if (shown.length < before.length) {
      const anim = shown.length === before.length - 1 && navHint.userPop && active && !swipedOut && !reduced();
      swipedOut = false; navHint.userPop = false;
      if (anim) setExiting({ r: before[before.length - 1]!, i: before.length });
    }
    const top = els.current[shown.length], under = els.current[shown.length - 1];
    if (shown.length > before.length && top && under && active) {
      const w = top.clientWidth || innerWidth, p = poses(w);
      set(top, p.enter); clear(under);
      setReveal(true);
      void animate(under, p.under, { spring: 'nav' });
      void animate(top, { x: 0, o: 1 }, { spring: 'nav' }).then(ok => { if (ok) { set(under, { x: 0, o: 1 }); setReveal(false); } });
    }
  }, [shown.length]);
  // 出栈动画：出场页滑走，新的顶层页从视差位置回来
  useLayoutEffect(() => {
    if (!exiting) return;
    const out = els.current[exiting.i], top = els.current[shown.length];
    if (!out || !top) { setExiting(null); return; }
    const w = out.clientWidth || innerWidth, p = poses(w);
    if (navHint.peeked) navHint.peeked = false; else set(top, p.under);
    void animate(top, { x: 0, o: 1 }, { spring: 'nav' });
    void animate(out, p.enter, { spring: 'nav' }).then(() => setExiting(null));
  }, [exiting]);

  // iOS 左边缘右滑返回：从左缘 24px 内起手、以横向为主；两层页全程跟手
  const edge = (e: PointerEvent) => {
    if (platform.value !== 'ios' || e.pointerType === 'mouse' || e.clientX > layout.edgeSwipe || !shown.length) return;
    const top = els.current[shown.length], under = els.current[shown.length - 1];
    if (!top || !under) return;
    const x0 = e.clientX, y0 = e.clientY, w = top.clientWidth || innerWidth, vt = tracker();
    let horiz: boolean | null = null;
    const move = (m: PointerEvent) => {
      const dx = Math.max(0, m.clientX - x0), dy = m.clientY - y0;
      if (horiz === null && (dx > 8 || Math.abs(dy) > 8)) { horiz = dx > Math.abs(dy) * 1.2; if (horiz) { setReveal(true); top.setPointerCapture(m.pointerId); } }
      if (!horiz) return;
      vt.add(m.clientX, 0, m.timeStamp);
      set(top, { x: dx }); set(under, { x: G.parallax * (dx - w) });
    };
    const end = (u: PointerEvent) => {
      top.removeEventListener('pointermove', move); top.removeEventListener('pointerup', end); top.removeEventListener('pointercancel', end);
      if (!horiz) return;
      const vx = vt.v()[0], x = read(top).v.x;
      const done = u.type === 'pointerup' && x + project(vx) * 0.3 > w / 2;
      void animate(under, { x: done ? 0 : -G.parallax * w }, { spring: 'nav' });
      void animate(top, { x: done ? w : 0 }, { spring: 'nav', velocity: { x: vx } }).then(ok => {
        if (!ok) return;
        if (done) { swipedOut = true; clear(top); clear(under); pop(); haptic('light'); }
        setReveal(false);
      });
    };
    top.addEventListener('pointermove', move); top.addEventListener('pointerup', end); top.addEventListener('pointercancel', end);
  };

  if (err) return <section class="tabview" hidden={!active} data-tab={id}><div class="page"><Banner title="页面加载失败" action={{ label: '重试', run: () => { setErr(null); Promise.resolve(loadTab(id)).then(setMod, setErr); } }}>请重试；如果一直失败，请重新打开 SuperJLU。</Banner></div></section>;
  if (!mod) return <section class="tabview" hidden={!active} data-tab={id} aria-busy="true"><div class="page"><div class="nav-bar"><Skeleton w={96} h={24} /></div><Skeleton h={120} r={24} /></div></section>;
  const Root = mod.default;
  const n = shown.length;
  const vis = (i: number) => i === n || ((reveal || pushing) && i === n - 1);
  const sub = (r: Route, i: number, exit?: boolean) => {
    const Sub = subPage(mod, id, r.name)!;
    return (
      <div class="stack-page pushed" key={r.name + i} ref={el => { els.current[i] = el; }} hidden={!exit && !vis(i)} inert={exit || i !== n ? true : undefined} data-depth={i} onPointerDown={exit ? undefined : edge}>
        <div class="stack-bar"><button type="button" class="back-btn" onClick={pop}><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><use href={platform.value === 'android' ? '#i-arrow-right' : '#i-chevron-left'} /></svg><span class="vh">{i === 1 ? '返回' + label : '返回'}</span></button></div>
        <ErrorBoundary exit={{ label: '返回' + label, run: () => dispatch({ type: 'root', tab: id }) }}>
          <Sub tab={id} active={!exit && active && i === n} route={r} />
        </ErrorBoundary>
      </div>
    );
  };
  return (
    <section class="tabview" hidden={!active} data-tab={id} aria-label={label}>
      <div class="stack-page" ref={el => { els.current[0] = el; }} hidden={!vis(0)} inert={n > 0 ? true : undefined} data-depth="0">
        <ErrorBoundary where={'「' + label + '」页'} {...(id !== 'schedule' ? { exit: { label: '回到课表', run: () => goTab('schedule') } } : {})}>
          <Root tab={id} active={active && !n} />
        </ErrorBoundary>
      </div>
      {/* 出场页与其余子页放在同一个带 key 的列表里：出栈时 DOM、滚动位置与页面状态原样保留，不会重新挂载 */}
      {[...shown.map((r, i) => sub(r, i + 1)), ...(out ? [sub(out.r, out.i, true)] : [])]}
    </section>
  );
}

/** 宿主有系统标签栏时（iOS 26+ 的 Liquid Glass）由它画，这里只同步状态；sheet、对话框、搜索盖上来时收起。 */
function NativeTabs({ items, active, off }: { items: NavItem[]; active: string; off: boolean }) {
  const hidden = off || overlays.value.some(o => !o.closing && o.kind !== 'menu'), w = viewport.value.w;
  const s = { items: items.map(i => ({ id: i.id, label: i.label, badge: !!i.badge })), active, hidden };
  useEffect(() => {
    ctx.host.ui.setTabBar?.(s).then(r => { const p = document.documentElement; if (!hidden && r?.inset > 0) p.style.setProperty('--tabbar-h', `calc(${r.inset}px - var(--safe-bottom))`); }).catch(() => {});
  }, [JSON.stringify(s), w]);
  return null;
}

let okMemo: OkMemo | null = null;
function SyncFoot() {
  const st = state.value;
  const running = Object.values(st.sync).some(s => s.status === 'running');
  // UI8-4：只认成功的时间（失败模块的 at 是失败时刻）；全部失败时仍显示上一次成功的时间，不知道时说「同步失败」
  const last = (okMemo = lastSuccess(okMemo, st.demo ? '演示' : st.account?.username ?? '', st.sync)).at;
  const failed = Object.values(st.sync).some(s => s.status === 'error');
  const t = scheme.value;
  const themeLabel = { system: '跟随系统', light: '浅色', dark: '深色' }[st.prefs.theme];
  return (
    <div class="side-sync">
      <button type="button" class="side-sync-btn t-footnote" onClick={() => runCommand('sync')} disabled={running || !st.account} title="同步教务数据（⌘R / Ctrl+R）">
        {running ? <Spinner size={14} /> : <svg class="icon sm" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-sync" /></svg>}
        <span class="side-label">{running ? '正在同步…' : last ? '已同步 ' + hm(last) : !st.account ? '未登录' : failed ? '同步失败' : '尚未同步'}</span>
      </button>
      <IconButton icon={t === 'dark' ? 'moon' : 'sun'} label={'外观：' + themeLabel} size="sm" onClick={async e => {
        const v = await openMenu(e.currentTarget as Element, [
          { value: 'system', label: '跟随系统', icon: 'monitor' }, { value: 'light', label: '浅色', icon: 'sun' }, { value: 'dark', label: '深色', icon: 'moon' },
        ] as const, '外观');
        if (v) await ctx.app.settings.set('theme', v);
      }} />
    </div>
  );
}

/** 写盘失败的说明：原因（核心给的 message）+ 用户能做什么。内容读 state，重试成功后自动变成「已保存」。 */
function SaveDetail() {
  const p = state.value.persistence;
  const ok = p?.state !== 'error';
  return (
    <div class="save-detail stack">
      <p class="t-callout">{ok ? '刚才没保存的修改已经写入本机存储，可以关闭这个窗口。' : '最近的修改（课表修改、设置等）还没有写入本机存储。SuperJLU 会自动重试：切到后台、下次修改或重新打开时都会再写一次。'}</p>
      {!ok && p?.message && <p class="t-callout"><strong>原因：</strong>{p.message}</p>}
      {!ok && (
        <ul class="save-advice t-callout">
          <li><strong>请先不要清除应用数据或卸载 SuperJLU</strong>，否则这些还没保存的修改会丢失。</li>
          <li>检查设备的存储空间是否已满，腾出一些空间后会自动保存。</li>
          <li>保持 SuperJLU 打开或切到后台再回来，提示消失即表示已保存。</li>
        </ul>
      )}
    </div>
  );
}
const openSaveDetail = () => { openSheet({ title: '修改未保存', label: '修改未保存的原因与建议', content: () => <SaveDetail /> }); };

export function Shell() {
  const n = nav.value, mode = navMode.value, st = state.value;
  useLayoutEffect(rehome, [mode]);
  const mod = isMac() ? '⌘' : 'Ctrl+';
  const toItem = (id: TabId): NavItem => {
    const t = TABS.find(x => x.id === id)!;
    const i = SHORTCUT_ORDER.indexOf(id);
    return { id, label: t.label, icon: t.icon, ...(i >= 0 ? { shortcut: mod + (i + 1) } : {}), ...(id === 'notices' ? { badge: st.notices.some(x => !x.read && x.matched.length > 0), badgeLabel: '有新通知' } : {}) };
  };
  const mobileTabs = TABS.filter(t => t.mobile === 'tab').map(t => toItem(t.id));
  // 移动端"考试/学业"挂在"更多"下：当前 tab 不在底栏时高亮"更多"
  const activeMobile = mobileTabs.some(t => t.id === n.tab) ? n.tab : 'more';
  return (
    <>
      <div id="shell" class={'shell nav-' + mode}>
        {mode === 'sidebar' && (
          <Sidebar compact={sidebarCompact.value} active={n.tab} onSelect={id => goTab(id as TabId)} onAsk={openAsk} askKey={mod + 'K'}
            items={TABS.filter(t => t.id !== 'more').map(t => toItem(t.id))} footerItems={[toItem('more')]} footer={<SyncFoot />} />
        )}
        <main class="main" id="main">
          {!st.network.online && <div class="offline-pill t-footnote" role="status"><svg class="icon sm" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-wifi-off" /></svg>离线 · 显示的是本机数据</div>}
          {st.persistence?.state === 'error' && (
            // 契约 v1.1：本机写盘失败（核心会在 pause 等时机重试）。不打扰：不挡操作、不自动弹窗，只在顶部挂一枚提示；点开看原因与建议（FE2 遗留）
            <div class={'save-pill-row' + (st.network.online ? '' : ' pill-row1')} role="status">
              <button type="button" class="save-pill t-footnote" aria-haspopup="dialog" onClick={openSaveDetail}><svg class="icon sm" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-alert" /></svg>修改未保存 · 正在重试<span class="vh">，点按查看原因</span></button>
            </div>
          )}
          {/* 顶部提示胶囊依次排开（离线 → 未保存 → 演示），不互相盖住；桌面上演示胶囊在右下角，不参与排队 */}
          {st.demo && <div class={'demo-pill t-caption' + pillRow((st.network.online ? 0 : 1) + (st.persistence?.state === 'error' ? 1 : 0))} role="status">演示数据</div>}
          {n.visited.map(id => <TabView key={id} id={id} active={id === n.tab} stack={n.stacks[id]} />)}
        </main>
        {hasCap('native-tabbar') ? <NativeTabs items={mobileTabs} active={activeMobile} off={mode !== 'tabs'} /> : mode === 'tabs' && <TabBar items={mobileTabs} active={activeMobile} onSelect={id => goTab(id as TabId)} onAsk={openAsk} />}
      </div>
      <OverlayHost />
      <ToastHost />
    </>
  );
}
