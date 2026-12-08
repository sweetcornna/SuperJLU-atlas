// 应用外壳：平台自适应导航（底部 tab / 侧边栏）、按 tab 保留 DOM 的页面容器、子页栈、全局横幅、浮层与提示。
import { useEffect, useState } from 'preact/hooks';
import { nav, goTab, pop, dispatch } from './nav.ts';
import { TABS, loadTab, type PageModule } from './tabs.tsx';
import { navMode, sidebarCompact, state, ctx, platform } from './context.ts';
import { scheme } from './theme.ts';
import { SHORTCUT_ORDER, runCommand } from './keys.ts';
import { lastSuccess, type OkMemo } from './syncResult.ts';
import { lookupRoute, type Route, type TabId } from './router.ts';
import { hm } from './time.ts';
import { Sidebar, TabBar, OverlayHost, ToastHost, Banner, IconButton, Spinner, Skeleton, ErrorBoundary, openMenu, openSheet, type NavItem } from '../components/index.ts';

const isMac = () => platform.value === 'macos' || platform.value === 'ios' || (platform.value === 'web-dev' && /Mac/.test(navigator.platform));

/**
 * iOS 左边缘右滑返回：从屏幕左缘 24px 内起手、以横向为主的拖动，页面跟手平移；
 * 松手时超过 1/3 宽度或速度够快就出栈，否则弹回。其他平台不启用（Android 用返回键，桌面用 ⌘[ / 返回按钮）。
 */
const pillRow = (n: number) => (n > 0 ? ' pill-row' + Math.min(n, 2) : '');

function edgeSwipe(e: PointerEvent) {
  if (platform.value !== 'ios' || e.pointerType === 'mouse' || e.clientX > 24) return;
  const page = (e.currentTarget as HTMLElement);
  const x0 = e.clientX, y0 = e.clientY, t0 = e.timeStamp, w = page.clientWidth || innerWidth;
  let dx = 0, horiz: boolean | null = null;
  const move = (m: PointerEvent) => {
    dx = Math.max(0, m.clientX - x0);
    const dy = m.clientY - y0;
    if (horiz === null && (dx > 8 || Math.abs(dy) > 8)) horiz = dx > Math.abs(dy) * 1.2;
    if (!horiz) return;
    page.style.transition = 'none';
    page.style.transform = `translateX(${dx}px)`;
  };
  const end = (u: PointerEvent) => {
    page.removeEventListener('pointermove', move);
    page.removeEventListener('pointerup', end);
    page.removeEventListener('pointercancel', end);
    if (!horiz) return;
    const v = dx / Math.max(1, u.timeStamp - t0);
    const done = u.type === 'pointerup' && (dx > w / 3 || (dx > 40 && v > 0.5));
    page.style.transition = 'transform var(--dur-base) var(--ease-standard)';
    page.style.transform = done ? `translateX(${w}px)` : '';
    if (done) setTimeout(() => { page.style.transition = ''; page.style.transform = ''; pop(); }, 180);
  };
  page.addEventListener('pointermove', move);
  page.addEventListener('pointerup', end);
  page.addEventListener('pointercancel', end);
}

function TabView({ id, active, stack }: { id: TabId; active: boolean; stack: Route[] }) {
  const [mod, setMod] = useState<PageModule | null>(() => { const m = loadTab(id); return m instanceof Promise ? null : m; });
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => { if (!mod) Promise.resolve(loadTab(id)).then(setMod, setErr); }, [id]);
  const label = TABS.find(t => t.id === id)!.label;
  // UI4-P2-3：栈里有本页不认识的子路由（外部深链、将来别的 push 来源）→ 回落到这个 tab 的首页。只在提交后清栈，不在渲染中派发。
  const known = !mod || stack.every(r => lookupRoute(mod.routes, r.name) !== undefined);
  useEffect(() => { if (!known) dispatch({ type: 'root', tab: id }); }, [known, id]);
  if (err) return <section class="tabview" hidden={!active} data-tab={id}><div class="page"><Banner title="页面加载失败" action={{ label: '重试', run: () => { setErr(null); Promise.resolve(loadTab(id)).then(setMod, setErr); } }}>请重试；如果一直失败，请重新打开 SuperJLU。</Banner></div></section>;
  if (!mod) return <section class="tabview" hidden={!active} data-tab={id} aria-busy="true"><div class="page"><div class="page-head"><Skeleton w={96} h={28} /></div><Skeleton h={120} r={12} /></div></section>;
  const Root = mod.default;
  const shown = known ? stack : [];
  return (
    <section class="tabview" hidden={!active} data-tab={id} aria-label={label}>
      <div class="stack-page" hidden={shown.length > 0} data-depth="0">
        <ErrorBoundary where={'「' + label + '」页'} {...(id !== 'schedule' ? { exit: { label: '回到课表', run: () => goTab('schedule') } } : {})}>
          <Root tab={id} active={active && !shown.length} />
        </ErrorBoundary>
      </div>
      {shown.map((r, i) => {
        const Sub = lookupRoute(mod.routes, r.name)!;
        return (
          <div class="stack-page pushed" key={r.name + i} hidden={i !== shown.length - 1} data-depth={i + 1} onPointerDown={edgeSwipe}>
            <div class="stack-bar"><button type="button" class="back-btn" onClick={pop}><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-chevron-left" /></svg><span>{i === 0 ? label : '返回'}</span></button></div>
            <ErrorBoundary exit={{ label: '返回' + label, run: () => dispatch({ type: 'root', tab: id }) }}>
              <Sub tab={id} active={active && i === shown.length - 1} route={r} />
            </ErrorBoundary>
          </div>
        );
      })}
    </section>
  );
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
          <Sidebar compact={sidebarCompact.value} active={n.tab} onSelect={id => goTab(id as TabId)}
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
        {mode === 'tabs' && <TabBar items={mobileTabs} active={activeMobile} onSelect={id => goTab(id as TabId)} />}
      </div>
      <OverlayHost />
      <ToastHost />
    </>
  );
}
