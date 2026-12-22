// 通知：校内 OA 与学院通知（来源、置顶、未读、发布时间）、搜索与筛选、刷新（按钮 / 下拉）、加载更多、部分成功提示；
// 详情：SafeHtml 沙箱正文（无脚本、链接经宿主 open.url、图片经 notices.image，对照 ui-S5）、附件、打开原文、标记已读；
// 频道与关键词订阅管理（频道顺序保持，对照 ui-B6）。进入本页不联网；2000 条通知分批渲染 + content-visibility，切 tab 不重渲染列表。
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { effect, signal } from '@preact/signals';
import type { NoticeDetail, NoticeItem, NoticeSource } from '../../types.ts';
import type { NoticeRefreshResult } from '../../../../core/src/notices/index.ts';
import { state, ctx, today, isMobile, loginDone, onScopeChange, profileOf } from '../../app/context.ts';
import { push, pop, goTab, intent, dispatch } from '../../app/nav.ts';
import { registerKeys } from '../../app/keys.ts';
import { toast } from '../../app/toast.ts';
import type { PageProps } from '../../app/tabs.tsx';
import { PageHeader, IconButton, Button, ScopeButton, Card, ListGroup, ListRow, EmptyState, Skeleton, Banner, Badge, Icon, SearchField, Segmented, Switch, TextField, openMenu } from '../../components/index.ts';
import { SafeHtml } from '../../components/SafeHtml.tsx'; // 直接引用：经组件出口引用会把 SafeHtml 拉进首屏共享块
import { adoptCss } from '../login/css.ts';
import { classify, type Friendly } from '../login/errors.ts';
import sharedCss from '../login/shared.css' with { type: 'text' };
import css from './notices.css' with { type: 'text' };
import { applyFilter, extOf, groupChannels, isPartial, moveChannel, scopeText, sourceLabel, timeText, toggleChannel, type Channel, type Filter } from './logic.ts';

adoptCss('pages-b', sharedCss as string);
adoptCss('notices', css as string);

// ---------- 页面级状态（根页与子页共享；切 tab 不丢） ----------
const query = signal('');
const filter = signal<Filter>('all');
const busy = signal<'refresh' | 'more' | null>(null);
// R13-UI3：刷新（手动刷新与全量同步）的结果由核心按档案记在 state.sync.notices（重开 App 后也在），横幅直接看它；
// 「加载更多」的失败单独记在这里，不覆盖刷新结果
const moreErr = signal<{ f: Friendly; partial: boolean } | null>(null);
// R11：加载更多遇到「登录已过期」后重新登录成功，过期横幅随之收起，与空教室 UI9-4/UI10-2 一致
effect(() => { if (loginDone.value && moreErr.peek()?.f.kind === 'session-expired') moreErr.value = null; });
const exhausted = signal(false);
// R13-UI1：换档案（退出登录、换账号、进出演示）→ 关掉原档案的正文页（组件卸载，仍在等待的读取结果随之丢弃），翻页状态归零
onScopeChange(profile => { if (profile) { dispatch({ type: 'root', tab: 'notices' }); moreErr.value = null; exhausted.value = false; } });
// R14-UI1：一次刷新（全量同步或手动刷新）成功结束 → 列表和核心的翻页位置都换了，上次翻页留下的失败与「没有更多了」作废
let lastNoticesStatus: string | undefined;
effect(() => {
  const s = state.value.sync.notices.status;
  // R15-UI1：失败结束也可能已读到新的页，「没有更多了」同样作废，是否到底交给下一次翻页
  if (lastNoticesStatus === 'running' && s !== 'running') { exhausted.value = false; if (s === 'ok') moreErr.value = null; }
  lastNoticesStatus = s;
});

const fail = (e: unknown) => { toast(classify(e).text, { kind: 'error' }); };
const openUrl = (u: string) => ctx.host.open.url(u).catch(fail);
const openLogin = (o?: { reason?: 'expired' }) => import('../login/index.tsx').then(m => m.openLogin(o)).catch(fail);
const openNotice = (id: string) => push({ name: 'detail', params: { id } });
let channelCache: Channel[] | null = null;
const channels = (): Channel[] => (channelCache ??= ctx.app.notices.channels());

/** 刷新的结果由核心写进 sync.notices，「加载更多」在本页单独显示。 */
export async function refreshNotices(more = false) {
  const st = state.value, owner = profileOf(st);
  if (busy.value || st.demo || !st.account) return;
  const before = more ? st.notices.map(n => n.id) : [];
  busy.value = more ? 'more' : 'refresh';
  try {
    const r = await ctx.app.notices.refresh(more ? { more: true } : undefined) as NoticeRefreshResult;
    if (owner !== profileOf(state.peek())) return; // 途中换了档案：结果属于旧档案
    moreErr.value = more && r.partial ? { f: classify(r.error), partial: true } : null;
    // R12-UI1：按核心给的「来源还有下一页」决定，不按条数有没有增加猜（重开 App 后可能先翻到已缓存的页）
    exhausted.value = more && !r.hasMore;
  } catch (e) {
    if (more && owner === profileOf(state.peek())) moreErr.value = { f: classify(e), partial: isPartial(before, state.value.notices) };
  } finally { busy.value = null; }
}

// ---------- 列表 ----------
// 分块窗口化：每 50 行一块，只渲染滚动容器视口上下约 1.5 屏内的块，其余块用量过的高度占位（没量过的按 76px/行估）。
// 这样 2000 条时 DOM 里也只有约 100–150 行：滚动流畅，切 tab 重新显示时的样式重算也小（display:none 会丢掉整棵子树的样式）。
const CHUNK = 50, EST = 76;
interface ListProps { items: NoticeItem[]; names: ReadonlyMap<string, string>; subs: ReadonlyMap<string, string>; day: string }
function NoticeList({ items, names, subs, day }: ListProps) {
  const n = Math.ceil(items.length / CHUNK);
  const [live, setLive] = useState<ReadonlySet<number>>(() => new Set([0, 1]));
  const heights = useRef(new Map<number, number>());
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const seen = new Map<number, boolean>();
    const io = new IntersectionObserver(es => {
      let changed = false;
      for (const e of es) {
        if (!e.boundingClientRect.width && !e.boundingClientRect.height) continue; // tab 隐藏（display:none）时不动，回来时原样显示
        const k = Number((e.target as HTMLElement).dataset.k);
        if (seen.get(k) !== e.isIntersecting) { seen.set(k, e.isIntersecting); changed = true; }
      }
      if (!changed) return;
      const next = new Set<number>();
      for (const [k, v] of seen) if (v) next.add(k);
      if (!next.size) return;
      setLive(prev => (prev.size === next.size && [...next].every(k => prev.has(k)) ? prev : next));
    }, { root: el.closest('.stack-page'), rootMargin: '150% 0px 150% 0px' });
    for (const c of el.querySelectorAll<HTMLElement>('.nchunk')) io.observe(c);
    return () => io.disconnect();
  }, [n]);
  // 记下已渲染块的真实高度，块离开窗口变成占位时用它，滚动位置不跳
  useLayoutEffect(() => {
    // content-visibility 跳过的块量到的是占位高度；只记录真正渲染过（有子元素布局）的块
    for (const c of root.current?.querySelectorAll<HTMLElement>('.nchunk[data-live]') ?? []) if (c.firstElementChild && (c.firstElementChild as HTMLElement).offsetHeight) heights.current.set(Number(c.dataset.k), c.offsetHeight);
  });
  const chunks = [];
  for (let k = 0; k < n; k++) {
    const from = k * CHUNK, to = Math.min(items.length, from + CHUNK);
    if (!live.has(k)) { chunks.push(<div key={k} class="nchunk" data-k={k} role="none" style={{ height: (heights.current.get(k) ?? (to - from) * EST) + 'px' }} />); continue; }
    const rows = [];
    for (let i = from; i < to; i++) {
      const it = items[i]!;
      const kw = it.matched.map(id => subs.get(id)).filter(Boolean);
      rows.push(
        <div key={it.id} role="listitem" aria-setsize={items.length} aria-posinset={i + 1} class={'nrow ' + (it.read ? 'read' : 'unread')}>
          <button type="button" class="nrow-btn" onClick={() => openNotice(it.id)}>
            <span class="nrow-dot" aria-hidden="true" />
            <span class="nrow-main">
              <span class="nrow-title">{!it.read && <span class="vh">未读，</span>}<span class="nrow-t">{it.title}</span></span>
              <span class="nrow-meta t-footnote">
                <span class="nrow-info">
                  {it.pinned && <span class="nrow-pin">置顶 · </span>}
                  <span class="nrow-src">{sourceLabel(it.source, names)}</span>
                  {kw.length > 0 && <span class="nrow-kw"> · 订阅：{kw.slice(0, 2).join('、')}</span>}
                  {it.dept && <span class="nrow-dept"> · {it.dept}</span>}
                </span>
                {it.publishedAt && <time dateTime={it.publishedAt}>{timeText(it.publishedAt, day)}</time>}
              </span>
            </span>
          </button>
        </div>,
      );
    }
    chunks.push(<div key={k} class="nchunk" data-k={k} data-live="" role="none" style={{ containIntrinsicSize: `auto ${heights.current.get(k) ?? (to - from) * EST}px` }}>{rows}</div>);
  }
  return <div ref={root} class="nlist" role="list" aria-label={`通知列表，共 ${items.length} 条`}>{chunks}</div>;
}

function ListSkeleton() {
  return (
    <div class="nlist" aria-busy="true" aria-label="正在读取通知">
      {[0, 1, 2, 3, 4, 5].map(k => <div key={k} class="nskel"><Skeleton h={16} w={k % 2 ? '86%' : '72%'} /><Skeleton h={12} w="40%" /></div>)}
    </div>
  );
}

/** 一条失败横幅：more = 「加载更多」的失败（重试接着翻页），否则是刷新 / 同步的失败。 */
function FailBanner({ f, more = false, partial = false }: { f: Friendly; more?: boolean; partial?: boolean }) {
  const retry = { label: more && partial ? '重试翻页' : '重试', run: () => void refreshNotices(more) };
  if (f.kind === 'session-expired') return <Banner kind="warn" title="登录已过期" action={{ label: '重新登录', run: () => void openLogin({ reason: 'expired' }) }}>重新登录后才能读取最新通知；下面是之前取到的通知。</Banner>;
  if (f.kind === 'need-vpn') return <Banner kind="warn" title="校外需要 WebVPN" action={{ label: '去切换', run: () => { goTab('more'); push({ name: 'network' }, 'more'); } }}>{f.text}</Banner>;
  if (partial) return <Banner kind="warn" title="只取到了一部分通知" action={retry}>{f.text} 已显示取到的部分，可以稍后重试。</Banner>;
  return more ? <Banner kind={f.kind === 'offline' ? 'offline' : 'error'} title={f.title} action={retry}>{f.text}</Banner>
    : <Banner kind="warn" title="通知同步失败" action={retry}>{f.text}</Banner>;
}

function OutcomeBanner() {
  const st = state.value, s = st.sync.notices, m = moreErr.value;
  if (!st.account || st.demo) return null;
  const f = s.status === 'error' && s.error ? classify(s.error) : null;
  // 刷新与加载更多同为「登录已过期」或「需要 WebVPN」时两条横幅一模一样：只留刷新那条（它成功时也会收起加载更多的失败）
  const same = f && m && f.kind === m.f.kind && (f.kind === 'session-expired' || f.kind === 'need-vpn');
  return <>{f && <FailBanner f={f} partial={'partial' in s && s.partial === true} />}{m && !same && <FailBanner f={m.f} more partial={m.partial} />}</>;
}

// ---------- 根页 ----------
function NoticesPage({ active }: PageProps) {
  const st = state.value;
  const q = query.value, f0 = filter.value, day = today.value;
  // R15-UI2：按某频道筛选时退订了它（或只剩一个频道、不再显示频道筛选），回到「全部」
  const live = st.prefs.noticeChannels;
  const f: Filter = f0.startsWith('src:') && (live.length < 2 || !live.includes(f0.slice(4) as NoticeSource)) ? 'all' : f0;
  useEffect(() => { if (f !== f0) filter.value = f; }, [f, f0]);
  const root = useRef<HTMLDivElement>(null);
  const names = useMemo(() => new Map(channels().map(c => [c.id as string, c.name])), []);
  const subs = useMemo(() => new Map(st.subscriptions.map(s => [s.id, s.keyword])), [st.subscriptions]);
  const items = useMemo(() => applyFilter(q.trim() ? ctx.app.notices.search(q) : st.notices, f), [st.notices, q, f]);
  const counts = useMemo(() => { let unread = 0, matched = 0; for (const n of st.notices) { if (!n.read) unread++; if (n.matched.length) matched++; } return { unread, matched }; }, [st.notices]);
  // 列表元素按数据记忆：切 tab（active 变化）时返回同一个 vnode，Preact 跳过整棵列表的 diff
  const list = useMemo(() => <NoticeList key={q + '|' + f} items={items} names={names} subs={subs} day={day} />, [items, names, subs, day]);

  // 深链：superjlu://notices/detail/<id>、superjlu://notices/manage
  const pending = intent.value;
  useEffect(() => {
    if (!pending || pending.tab !== 'notices') return;
    intent.value = null;
    const [name, id] = pending.path;
    if (name === 'detail' && id) openNotice(id);
    else if (name === 'manage') push({ name: 'manage' });
  }, [pending]);
  // 桌面键盘：/ 聚焦搜索
  useEffect(() => registerKeys('notices', e => {
    if (e.key !== '/') return false;
    root.current?.querySelector<HTMLInputElement>('.search-input')?.focus();
    return true;
  }), []);
  // 移动端下拉刷新（列表在顶部时下拉超过 64px 松手）
  useEffect(() => {
    const el = root.current, sc = el?.closest<HTMLElement>('.stack-page'), ind = el?.querySelector<HTMLElement>('.ptr');
    if (!el || !sc || !ind || !isMobile.value) return;
    let y0 = -1, pull = 0;
    const reset = () => { y0 = -1; pull = 0; ind.style.height = ''; ind.classList.remove('ready'); };
    const start = (e: TouchEvent) => { y0 = sc.scrollTop <= 0 && e.touches.length === 1 ? e.touches[0]!.clientY : -1; pull = 0; };
    const move = (e: TouchEvent) => {
      if (y0 < 0) return;
      pull = Math.max(0, Math.min(96, (e.touches[0]!.clientY - y0) * 0.5));
      ind.style.height = pull + 'px';
      ind.classList.toggle('ready', pull >= 64);
    };
    const end = () => { const go = y0 >= 0 && pull >= 64; reset(); if (go) void refreshNotices(); };
    el.addEventListener('touchstart', start, { passive: true });
    el.addEventListener('touchmove', move, { passive: true });
    el.addEventListener('touchend', end);
    el.addEventListener('touchcancel', reset);
    return () => { el.removeEventListener('touchstart', start); el.removeEventListener('touchmove', move); el.removeEventListener('touchend', end); el.removeEventListener('touchcancel', reset); };
  }, []);

  const canNet = !!st.account && !st.demo;
  const b = busy.value;
  const s = st.sync.notices, at = s.at;
  // 失败时 at 是失败时刻，不是更新时间（手动刷新失败也记在这里，R13-UI3）：页头不说「更新于」，看横幅
  const subtitle = st.demo ? '演示数据' : b === 'refresh' ? '正在刷新…' : s.status === 'error' ? undefined : at ? '更新于 ' + timeText(at, day) : st.account ? '还没有刷新过' : undefined;
  const chosen = st.prefs.noticeChannels;
  // 筛选收成一个范围按钮（全部 / 未读 / 订阅命中 / 各频道），点开是单选菜单
  const opts: { value: Filter; label: string; hint?: string }[] = [
    { value: 'all', label: '全部通知' },
    { value: 'unread', label: '未读', hint: String(counts.unread) },
    { value: 'matched', label: '订阅命中', hint: String(counts.matched) },
    ...(chosen.length > 1 ? chosen.map(c => ({ value: `src:${c}` as Filter, label: c === 'oa' ? '校内通知' : sourceLabel(c, names) })) : []),
  ];
  const cur = opts.find(o => o.value === f) ?? opts[0]!;
  const pick = (e: MouseEvent) => void openMenu<Filter>(e.currentTarget as Element, opts.map(o => ({ ...o, checked: o.value === f })), '筛选通知').then(v => { if (v) filter.value = v; });

  let body;
  if (!st.notices.length) {
    if (!st.account && !st.demo) body = (
      <EmptyState icon="notices" title="登录后查看校内通知" actions={<><Button variant="primary" icon="user" onClick={() => void openLogin()}>登录</Button><Button variant="plain" onClick={() => void ctx.app.demo.enter().catch(fail)}>先看看演示</Button></>}>
        校内 OA 与学院通知需要登录统一身份认证后读取。
      </EmptyState>
    );
    else if (b === 'refresh' || st.sync.notices.status === 'running') body = <ListSkeleton />;
    else if (st.demo) body = <EmptyState icon="notices" title="演示数据里没有通知">退出演示并登录后，可以读取真实的校内通知。</EmptyState>;
    else body = (
      <EmptyState icon="notices" title="还没有通知" actions={<Button icon="sync" onClick={() => void refreshNotices()}>刷新</Button>}>
        点「刷新」从学校 OA{chosen.length > 1 ? '和已订阅的学院频道' : ''}读取最新通知。
      </EmptyState>
    );
  } else if (!items.length) body = (
    <EmptyState compact icon="search" title={q.trim() ? `没有找到「${q.trim()}」` : f === 'unread' ? '没有未读通知' : f === 'matched' ? '还没有订阅命中' : '这个频道暂时没有通知'}
      actions={<Button variant="plain" onClick={() => { query.value = ''; filter.value = 'all'; }}>清除筛选</Button>}>
      {f === 'matched' ? '在「频道与订阅」里添加关键词，标题或发布单位里出现时会在这里列出。' : '换个关键词或筛选条件试试。'}
    </EmptyState>
  );
  else body = (
    <>
      {list}
      {canNet && !q.trim() && f === 'all' && (
        <div class="nmore">
          {exhausted.value ? <span class="note">没有更多了</span> : <Button loading={b === 'more'} onClick={() => void refreshNotices(true)}>加载更多</Button>}
        </div>
      )}
    </>
  );

  return (
    <div class="page notices" ref={root} data-active={active ? '' : undefined}>
      <div class="ptr" aria-hidden="true"><Icon name="sync" size="sm" /><span class="ptr-pull">下拉刷新</span><span class="ptr-go">松开刷新</span></div>
      <PageHeader title="通知" subtitle={subtitle} actions={<>
        {canNet && <IconButton icon="sync" label={b === 'refresh' ? '正在刷新' : '刷新通知'} class={b === 'refresh' ? 'spin' : undefined} disabled={!!b} onClick={() => void refreshNotices()} />}
        <IconButton icon="sliders" label="频道与订阅" onClick={() => push({ name: 'manage' })} />
      </>} />
      {!st.network.online && <Banner kind="offline" title="当前离线">显示的是上次取到的通知；联网后再刷新。</Banner>}
      <OutcomeBanner />
      {st.notices.length > 0 && (
        <>
          <div class="nscope-row">
            <SearchField value={q} onInput={v => { query.value = v; }} placeholder="搜索通知" label="搜索通知" />
            <ScopeButton class="nscope" popup="menu" label={'筛选通知：' + cur.label} onClick={pick}>{cur.label}{cur.hint ? ' · ' + cur.hint : ''}</ScopeButton>
            {f !== 'all' && <span class="t-footnote ink2 num" role="status">{items.length} 条</span>}
          </div>
        </>
      )}
      {body}
    </div>
  );
}

// ---------- 子页：详情 ----------
function DetailPage({ route }: PageProps) {
  const id = route?.params?.id ?? '';
  const st = state.value;
  const item = st.notices.find(n => n.id === id);
  const [d, setD] = useState<NoticeDetail | null>(null);
  const [err, setErr] = useState<Friendly | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (!id) return;
    let dead = false;
    setErr(null);
    ctx.app.notices.detail(id).then(r => { if (!dead) setD(r); }, e => { if (!dead) setErr(classify(e)); });
    return () => { dead = true; };
  }, [id, tries]);
  // R12-UI2：正文「登录已过期」→ 重新登录成功后在本页重读原通知，横幅按这次的结果更新（同 UI10-2：先清 err，重复到达只重读一次）
  useEffect(() => { if (err?.kind === 'session-expired') { setErr(null); setTries(t => t + 1); } }, [loginDone.value]);
  useEffect(() => { if (item && !item.read) { try { ctx.app.notices.markRead(id); } catch { /* 标记失败不影响阅读 */ } } }, [id]);
  const names = useMemo(() => new Map(channels().map(c => [c.id as string, c.name])), []);
  const n = d ?? item;
  if (!id || (!n && err)) return (
    <div class="page notices"><EmptyState icon="notices" title="找不到这条通知" actions={<Button onClick={() => pop()}>返回列表</Button>}>它可能已经从本机缓存中移除，刷新通知后再试。</EmptyState></div>
  );
  const url = n?.url ?? '';
  const copy = () => ctx.host.clipboard.write(url).then(() => toast('已复制链接', { kind: 'ok' }), fail);
  return (
    <div class="page notices ndetail">
      <header class="ndetail-head">
        {n ? <h1>{n.title}</h1> : <Skeleton h={28} w="80%" />}
        {n && (
          <div class="ndetail-meta">
            <Badge tone="accent">{n.source === 'oa' ? '校内通知' : names.get(n.source) ?? '学院通知'}</Badge>
            {n.pinned && <span class="pill-warn">置顶</span>}
            {n.dept && <span>{n.dept}</span>}
            {n.publishedAt && <time dateTime={n.publishedAt}>{n.publishedAt.replace('T', ' ').slice(0, 16)}</time>}
          </div>
        )}
        {url && (
          <div class="ndetail-actions">
            <Button size="sm" icon="external" onClick={() => void openUrl(url)}>打开原文</Button>
            <Button size="sm" variant="ghost" icon="copy" onClick={copy}>复制链接</Button>
          </div>
        )}
      </header>
      {err && (
        <Banner kind={err.kind === 'offline' ? 'offline' : 'error'} title={err.kind === 'session-expired' ? '登录已过期' : '正文没有读取成功'}
          action={err.kind === 'session-expired' ? { label: '重新登录', run: () => void openLogin({ reason: 'expired' }) } : { label: '重试', run: () => setTries(t => t + 1) }}>
          {err.text}{url ? ' 也可以「打开原文」在浏览器里查看。' : ''}
        </Banner>
      )}
      <Card class="ndetail-body" padded={false}>
        {d ? (d.html ? (
          <div class="card-pad">
            <SafeHtml html={d.html} images={d.images} title={'通知正文：' + d.title} loadImage={im => ctx.app.notices.image(im)} onLink={u => void openUrl(u)} />
          </div>
        ) : d.text ? (
          <div class="card-pad ntext">{d.text.split(/\n{2,}|\r?\n/).filter(Boolean).map((p, i) => <p key={i}>{p}</p>)}</div>
        ) : (
          <EmptyState compact icon="file" title="正文暂时无法显示" actions={url ? <Button icon="external" onClick={() => void openUrl(url)}>打开原文</Button> : undefined}>学校页面的正文没有可显示的内容。</EmptyState>
        )) : !err ? (
          <div class="card-pad stack" aria-busy="true" aria-label="正在读取正文">{[96, 88, 92, 60].map((w, i) => <Skeleton key={i} h={14} w={w + '%'} />)}</div>
        ) : null}
      </Card>
      {d && d.attachments.length > 0 && (
        <ListGroup header={`附件（${d.attachments.length}）`} class="natt">
          {d.attachments.map((a, i) => (
            <ListRow key={i} icon="file" title={a.name} value={extOf(a.name) ? <Badge>{extOf(a.name)}</Badge> : undefined}
              trailing={<Icon name="download" size="sm" />} onClick={() => void openUrl(a.url)} />
          ))}
        </ListGroup>
      )}
    </div>
  );
}

// ---------- 子页：频道与订阅 ----------
function ManagePage(_: PageProps) {
  const st = state.value;
  const [tab, setTab] = useState<'channels' | 'subs'>('channels');
  const [q, setQ] = useState('');
  const [kw, setKw] = useState('');
  const [scope, setScope] = useState<'all' | 'chosen'>('all');
  const [kwErr, setKwErr] = useState('');
  const [adding, setAdding] = useState(false);
  const changed = useRef(false);
  const all = channels();
  const names = useMemo(() => new Map(all.map(c => [c.id as string, c.name])), [all]);
  const chosen = st.prefs.noticeChannels;
  const groups = useMemo(() => groupChannels(all, q), [all, q]);
  // 离开本页时如果改过频道：重新读取通知（已登录、非演示）
  useEffect(() => () => { if (changed.current) { exhausted.value = false; void refreshNotices(); } }, []);
  const setChannels = (next: NoticeSource[]) => { changed.current = true; void ctx.app.settings.set('noticeChannels', next).catch(fail); };
  const toggle = (id: NoticeSource) => {
    if (chosen.length === 1 && chosen[0] === id) { toast('至少保留一个频道'); return; }
    setChannels(toggleChannel(chosen, id));
  };
  async function add() {
    const k = kw.trim();
    if (!k) { setKwErr('请输入关键词'); return; }
    if (k.length > 40) { setKwErr('关键词不超过 40 个字'); return; }
    setAdding(true); setKwErr('');
    try {
      await ctx.app.notices.subscribe(k, scope === 'all' ? 'all' : [...chosen]);
      setKw('');
      toast(`已订阅「${k}」`, { kind: 'ok' });
    } catch (e) { setKwErr(classify(e).text); } finally { setAdding(false); }
  }
  async function remove(id: string) {
    const s = st.subscriptions.find(x => x.id === id);
    try {
      await ctx.app.notices.unsubscribe(id);
      if (s) toast(`已取消订阅「${s.keyword}」`, { action: { label: '撤销', run: () => void ctx.app.notices.subscribe(s.keyword, s.sources).catch(fail) } });
    } catch (e) { fail(e); }
  }
  const hits = (id: string) => st.notices.reduce((k, n) => k + (n.matched.includes(id) ? 1 : 0), 0);
  return (
    <div class="page notices nmanage">
      <PageHeader title="频道与订阅" />
      <Segmented label="管理内容" value={tab} onChange={v => setTab(v as 'channels' | 'subs')} options={[{ value: 'channels' as const, label: `频道（${chosen.length}）` }, { value: 'subs' as const, label: `关键词订阅（${st.subscriptions.length}）` }]} />
      {tab === 'channels' ? (
        <>
          <ListGroup header="已订阅的频道">
            {chosen.map((id, i) => (
              <div key={id} class="nchan">
                <span class="nchan-text"><span class="t-body">{id === 'oa' ? '校内通知' : names.get(id) ?? id}</span><span class="note">{all.find(c => c.id === id)?.group ?? ''}</span></span>
                <IconButton icon="chevron-up" size="sm" label={'上移 ' + (names.get(id) ?? id)} disabled={i === 0} onClick={() => setChannels(moveChannel(chosen, id, -1))} />
                <IconButton icon="chevron-down" size="sm" label={'下移 ' + (names.get(id) ?? id)} disabled={i === chosen.length - 1} onClick={() => setChannels(moveChannel(chosen, id, 1))} />
                <IconButton icon="close" size="sm" label={'取消订阅 ' + (names.get(id) ?? id)} disabled={chosen.length === 1} onClick={() => toggle(id)} />
              </div>
            ))}
          </ListGroup>
          <div class="sec-head"><h2>全部频道</h2><span class="note">{all.length} 个</span></div>
          <SearchField value={q} onInput={setQ} placeholder="搜索学院或频道" label="搜索频道" />
          {groups.length === 0 && <EmptyState compact icon="search" title={`没有找到「${q.trim()}」`}>换个学院名称试试。</EmptyState>}
          {groups.map(g => (
            <ListGroup key={g.group} header={g.group}>
              {g.items.map(c => (
                <div key={c.id} class="nchan">
                  <label class="t-body" for={'ch-' + c.id}>{c.name}</label>
                  <Switch id={'ch-' + c.id} label={c.name} checked={chosen.includes(c.id)} onChange={() => toggle(c.id)} />
                </div>
              ))}
            </ListGroup>
          ))}
        </>
      ) : (
        <>
          <ListGroup header="添加关键词" footer="匹配标题或发布单位，刷新时生效。">
            {st.demo ? <div class="row-pad note">演示模式不能添加订阅；退出演示并登录后可用。</div> : (
              <div class="nsub-form">
                <TextField id="nsub-kw" label="关键词" value={kw} onInput={v => { setKw(v); setKwErr(''); }} placeholder="例如：推免、奖学金" maxLength={40} error={kwErr || undefined} />
                <Segmented label="适用频道" size="sm" value={scope} onChange={v => setScope(v as 'all' | 'chosen')} options={[{ value: 'all' as const, label: '全部频道' }, { value: 'chosen' as const, label: '仅已订阅频道' }]} />
                <Button variant="primary" icon="plus" loading={adding} onClick={() => void add()}>添加订阅</Button>
              </div>
            )}
          </ListGroup>
          <ListGroup header="我的订阅">
            {st.subscriptions.length === 0 && <div class="row-pad note">还没有关键词订阅。</div>}
            {st.subscriptions.map(s => (
              <div key={s.id} class="nchan">
                <span class="nchan-text"><span class="t-body">{s.keyword}</span><span class="note">{scopeText(s, names)} · 命中 {hits(s.id)} 条</span></span>
                <Button size="sm" variant="plain" onClick={() => { query.value = ''; filter.value = 'matched'; pop(); }} disabled={!hits(s.id)}>查看</Button>
                <IconButton icon="trash" size="sm" label={'取消订阅 ' + s.keyword} onClick={() => void remove(s.id)} />
              </div>
            ))}
          </ListGroup>
        </>
      )}
    </div>
  );
}

export default NoticesPage;
export const routes = { detail: DetailPage, manage: ManagePage };
