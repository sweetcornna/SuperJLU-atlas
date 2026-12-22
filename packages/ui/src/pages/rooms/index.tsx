// 空教室：日期、节次 1–14 多选（ui-B16）、校区（记住上次选择，ui-B10）、楼宇多选与收藏（prefs.roomFavorites，ui-B3）、最少座位、排除专用教室；
// 结果按楼分组；全天视图（rooms.day，14 节）；分页不完整时显示「数据不完整」而不是残缺结果。
// 核心 RoomQuery.periods 是 [起, 止]：不连续的多选拆成多个区间分别查询再取交集（教室须在每段都空闲）。
import { useEffect, useMemo, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import type { Room, RoomDay, RoomMeta } from '../../types.ts';
import { state, ctx, today, clock, loginDone, onScopeChange, isMobile } from '../../app/context.ts';
import { push, intent, dispatch } from '../../app/nav.ts';
import { registerKeys } from '../../app/keys.ts';
import { toast } from '../../app/toast.ts';
import { shMinutes, addDays } from '../../app/time.ts';
import type { PageProps } from '../../app/tabs.tsx';
import { PageHeader, IconButton, Button, Card, ListGroup, ListRow, EmptyState, Skeleton, Banner, Icon, Segmented, Switch, TextField, openSheet } from '../../components/index.ts';
import { adoptCss } from '../login/css.ts';
import { classify, type Friendly } from '../login/errors.ts';
import sharedCss from '../login/shared.css' with { type: 'text' };
import css from './rooms.css' with { type: 'text' };
import { ALL_PERIODS, buildingsOf, dateText, dayRows, defaultPeriods, freeText, groupRooms, intersect, periodsText, presets, runs, toggleFav, type RoomSort } from './logic.ts';

adoptCss('pages-b', sharedCss as string);
adoptCss('rooms', css as string);

// ---------- 页面级状态（切 tab 不丢） ----------
interface Form { date: string; periods: number[]; campusId: string; buildingIds: string[]; minSeats: number; excludeSpecial: boolean }
const PREF_KEY = 'ui_rooms_form'; // host.prefs：校区、楼宇、座位、排除专用（不记日期/节次）——ui-B10：v1 的校区记在不持久的 localStorage 键里
const SEATS = [0, 50, 100, 150, 200];
const form = signal<Form | null>(null);
const meta = signal<RoomMeta | null>(null);
const metaErr = signal<Friendly | null>(null);
const busy = signal(false);
const result = signal<{ rooms: Room[]; form: Form } | null>(null);
const queryErr = signal<Friendly | null>(null);
const sortBy = signal<RoomSort>('building');
/** 手机：查询条件收成一行摘要；null = 自动（还没有结果时展开，查到结果后收起） */
const formOpen = signal<boolean | null>(null);
/** 进入页面时按上次查询记住的校区自动查一次（每次启动只一次）；第一次用、没有记住的校区时等用户自己点查询 */
let autoQueried = false, savedCampus = '';
/** 从搜索或日视图的空档带着条件过来：校区与楼宇读到后立即查（没有记住校区时用第一个校区，摘要里看得到、可以改） */
const findNow = signal(false);
/** 用户是否手动改过节次（UI4-P2-2）：没改过时，节次随当前时刻滚动到「下一节」；改过就不再覆盖。 */
let periodsTouched = false;
/** 最近查到的教室（id → Room），给全天视图取名称（RoomDay 只有 roomId）。 */
const known = new Map<string, Room>();
let seq = 0;

const fail = (e: unknown) => { toast(classify(e).text, { kind: 'error' }); };
const openLogin = (o?: { reason?: 'expired' }) => import('../login/index.tsx').then(m => m.openLogin(o)).catch(fail);

// R13-UI1：换档案（退出登录、换账号、进出演示）→ 关掉原档案的全天占用页（组件卸载，仍在等待的读取结果随之丢弃）
onScopeChange(profile => { if (profile) dispatch({ type: 'root', tab: 'rooms' }); });

let metaSeq = 0;
async function loadMeta() {
  const id = ++metaSeq; // 只认最后一次读取：先发出的请求晚到的失败（如登录切换时的「结果已过期」）不覆盖新结果
  metaErr.value = null;
  try {
    const m = await ctx.app.rooms.meta();
    if (id !== metaSeq) return;
    meta.value = m;
    const f = form.value;
    if (f && !m.campuses.some(c => c.id === f.campusId)) form.value = { ...f, campusId: m.campuses[0]?.id ?? '', buildingIds: [] };
  } catch (e) { if (id === metaSeq) metaErr.value = classify(e); }
}

async function initForm() {
  const day = today.value;
  let saved: Partial<Form> = {};
  try { const v = await ctx.host.prefs.get(PREF_KEY); if (v && typeof v === 'object') saved = v as Partial<Form>; } catch { /* 读不到就用默认 */ }
  if (form.value) return;
  if (typeof saved.campusId === 'string') savedCampus = saved.campusId;
  form.value = {
    date: day,
    periods: defaultPeriods(state.value.periods, shMinutes(clock.value), true),
    campusId: typeof saved.campusId === 'string' ? saved.campusId : '',
    buildingIds: Array.isArray(saved.buildingIds) ? saved.buildingIds.filter(x => typeof x === 'string') : [],
    minSeats: typeof saved.minSeats === 'number' && SEATS.includes(saved.minSeats) ? saved.minSeats : 0,
    excludeSpecial: typeof saved.excludeSpecial === 'boolean' ? saved.excludeSpecial : true,
  };
}

function update(p: Partial<Form>) {
  const f = form.value;
  if (!f) return;
  if ('periods' in p) periodsTouched = true;
  const next = { ...f, ...p };
  form.value = next;
  if ('campusId' in p || 'buildingIds' in p || 'minSeats' in p || 'excludeSpecial' in p) {
    const { campusId, buildingIds, minSeats, excludeSpecial } = next;
    void ctx.host.prefs.set(PREF_KEY, { campusId, buildingIds, minSeats, excludeSpecial }).catch(() => { /* 记不住不影响查询 */ });
  }
}

/**
 * UI4-P2-2：表单的日期/默认节次不能只在第一次进页时定下来——桌面托盘常驻时窗口一开好几天。
 * 跨过午夜：早于今天的日期跟到今天；没手动改过节次且查的是今天：按当前时刻重算默认节次。
 */
export function rollForm(day: string, nowMin: number) {
  const f = form.value;
  if (!f) return;
  const patch: Partial<Form> = {};
  if (f.date < day) patch.date = day;
  if (!periodsTouched && (patch.date ?? f.date) === day) {
    const p = defaultPeriods(state.value.periods, nowMin, true);
    if (p.join() !== f.periods.join()) patch.periods = p;
  }
  if (Object.keys(patch).length) form.value = { ...f, ...patch };
}

export async function searchRooms() {
  const f = form.value, st = state.value;
  if (!f || busy.value || st.demo || !st.account) return;
  // 表单 noValidate：日期合法性在这里用中文提示（浏览器原生气泡的文案跟系统语言走、样式不受控，隐藏标签的日期框也说不清原因）
  const day = today.value;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.date) || f.date < day) { update({ date: day }); toast('只能查询今天及以后的空教室，已改为今天'); return; }
  if (f.date > addDays(day, 180)) { toast('只能查询半年以内的空教室'); return; }
  if (!f.periods.length) { toast('请至少选择一节'); return; }
  if (!f.campusId) { toast('请选择校区'); return; }
  const id = ++seq;
  busy.value = true; queryErr.value = null;
  const base = { date: f.date, campusId: f.campusId, ...(f.buildingIds.length ? { buildingIds: f.buildingIds } : {}), ...(f.minSeats ? { minSeats: f.minSeats } : {}), excludeSpecial: f.excludeSpecial };
  try {
    const lists: Room[][] = [];
    for (const p of runs(f.periods)) lists.push(await ctx.app.rooms.query({ ...base, periods: p })); // 逐段查询，避免同时打满教务
    if (id !== seq) return;
    const rooms = intersect(lists);
    for (const r of rooms) known.set(r.id, r);
    result.value = { rooms, form: f };
    formOpen.value = null; // 手机上查到结果后条件收起，结果上移到首屏
    document.querySelector('.tabview[data-tab="rooms"] .stack-page')?.scrollTo(0, 0); // 查询按钮在表单底部：回到顶部，先看到「找到 N 间」
  } catch (e) {
    if (id !== seq) return;
    result.value = null; // 任何失败都不留旧结果：旧结果对应的是别的条件，尤其「数据不完整」时绝不能显示残缺列表
    queryErr.value = classify(e);
  } finally { if (id === seq) busy.value = false; }
}

// ---------- 表单 ----------
function PeriodPicker({ f }: { f: Form }) {
  const ps = state.value.periods;
  const start = useMemo(() => new Map(ps.map(p => [p.n, p.start])), [ps]);
  const pre = useMemo(() => presets(ps), [ps]);
  const sel = new Set(f.periods);
  const toggle = (n: number) => update({ periods: sel.has(n) ? f.periods.filter(x => x !== n) : [...f.periods, n].sort((a, b) => a - b) });
  return (
    <fieldset>
      <legend><span>节次</span><span class="note" aria-live="polite">{periodsText(f.periods) || '未选择'}</span></legend>
      <div class="pgrid" role="group" aria-label="节次，可多选">
        {ALL_PERIODS.map(n => (
          <button key={n} type="button" class="rcell" aria-pressed={sel.has(n) ? 'true' : 'false'} aria-label={`第 ${n} 节${start.get(n) ? ' ' + start.get(n) : ''}`} onClick={() => toggle(n)}>
            <b>{n}</b>{start.get(n) && <small>{start.get(n)}</small>}
          </button>
        ))}
      </div>
      <div class="chips ppresets" role="group" aria-label="快速选择">
        {pre.map(p => {
          const on = p.periods.length === f.periods.length && p.periods.every(n => sel.has(n));
          return <button key={p.id} type="button" class="chip" aria-pressed={on ? 'true' : 'false'} onClick={() => update({ periods: on ? [] : [...p.periods] })}>{p.label}</button>;
        })}
      </div>
    </fieldset>
  );
}

function openFavorites(m: RoomMeta, campusId: string) {
  openSheet({ title: '收藏楼宇', content: () => <FavSheet m={m} campusId={campusId} /> });
}
function FavSheet({ m, campusId }: { m: RoomMeta; campusId: string }) {
  const favs = state.value.prefs.roomFavorites;
  const [all, setAll] = useState(false);
  const list = all ? m.buildings : m.buildings.filter(b => b.campusId === campusId);
  const campusName = (id: string) => m.campuses.find(c => c.id === id)?.name ?? '';
  return (
    <div class="stack">
      <p class="note">收藏的楼宇会排在列表和结果最前。</p>
      <Segmented label="范围" size="sm" value={all ? 'all' : 'campus'} onChange={v => setAll(v === 'all')} options={[{ value: 'campus', label: '当前校区' }, { value: 'all', label: '全部校区' }]} />
      <div class="list fav-list">
        {list.map(b => (
          <div key={b.id} class="fav-row">
            <label class="t-body" for={'fav-' + b.id}>{b.name}{all && <span class="note"> · {campusName(b.campusId)}</span>}</label>
            <Switch id={'fav-' + b.id} label={'收藏 ' + b.name} checked={favs.includes(b.id)} onChange={() => {
              const current = state.value.prefs.roomFavorites;
              const save = ctx.app.rooms.setFavorite ? ctx.app.rooms.setFavorite(b.id, !current.includes(b.id)) :
                ctx.app.settings.set('roomFavorites', toggleFav(current, b.id));
              void save.catch(fail);
            }} />
          </div>
        ))}
      </div>
    </div>
  );
}

function QueryForm({ f, m }: { f: Form; m: RoomMeta }) {
  const favs = state.value.prefs.roomFavorites;
  const day = today.value;
  const bs = buildingsOf(m, f.campusId, favs);
  const selB = new Set(f.buildingIds);
  const dates = [0, 1, 2].map(i => addDays(day, i));
  return (
    <form class="rooms-form" noValidate onSubmit={e => { e.preventDefault(); void searchRooms(); }} aria-label="空教室查询条件">
      <fieldset>
        <legend><span>日期</span><span class="note">{dateText(f.date, day)}</span></legend>
        <div class="rooms-date">
          <div class="chips" role="radiogroup" aria-label="日期">
            {dates.map((d, i) => <button key={d} type="button" role="radio" class="chip" aria-checked={f.date === d ? 'true' : 'false'} onClick={() => update({ date: d })}>{['今天', '明天', '后天'][i]}</button>)}
          </div>
          <TextField id="rooms-date" label="其他日期" hideLabel type="date" value={f.date} min={day} max={addDays(day, 180)} onInput={v => { if (/^\d{4}-\d\d-\d\d$/.test(v)) update({ date: v }); }} />
        </div>
      </fieldset>
      <PeriodPicker f={f} />
      <fieldset>
        <legend><span>校区</span></legend>
        <div class="chips" role="radiogroup" aria-label="校区">
          {m.campuses.map(c => <button key={c.id} type="button" role="radio" class="chip" aria-checked={f.campusId === c.id ? 'true' : 'false'} onClick={() => update({ campusId: c.id, buildingIds: f.campusId === c.id ? f.buildingIds : [] })}>{c.name}</button>)}
        </div>
      </fieldset>
      {f.campusId && (
        <fieldset>
          <legend><span>楼宇</span><button type="button" class="btn btn-ghost btn-sm rfav-btn" onClick={() => openFavorites(m, f.campusId)}><Icon name="star" size="sm" />收藏楼宇</button></legend>
          <div class="chips" role="group" aria-label="楼宇，可多选；不选为全部">
            <button type="button" class="chip" aria-pressed={selB.size ? 'false' : 'true'} onClick={() => update({ buildingIds: [] })}>全部楼宇</button>
            {bs.map(b => (
              <button key={b.id} type="button" class="chip" aria-pressed={selB.has(b.id) ? 'true' : 'false'}
                onClick={() => update({ buildingIds: selB.has(b.id) ? f.buildingIds.filter(x => x !== b.id) : [...f.buildingIds, b.id] })}>
                {favs.includes(b.id) && <Icon name="star" size="sm" label="已收藏" />}{b.name}
              </button>
            ))}
            {!bs.length && <span class="note">这个校区没有可选的楼宇</span>}
          </div>
        </fieldset>
      )}
      <fieldset>
        <legend><span>最少座位</span></legend>
        <div class="chips" role="radiogroup" aria-label="最少座位">
          {SEATS.map(s => <button key={s} type="button" role="radio" class="chip" aria-checked={f.minSeats === s ? 'true' : 'false'} onClick={() => update({ minSeats: s })}>{s ? s + ' 座以上' : '不限'}</button>)}
        </div>
      </fieldset>
      <div class="rooms-switch">
        <label for="rooms-special" class="t-body">排除实验室、机房等专用教室</label>
        <Switch id="rooms-special" label="排除专用教室" checked={f.excludeSpecial} onChange={v => update({ excludeSpecial: v })} />
      </div>
      <Button type="submit" variant="primary" icon="search" class="rooms-go" loading={busy.value} disabled={!state.value.network.online}>查询空教室</Button>
    </form>
  );
}

function FormSkeleton() {
  return (
    <div class="stack" aria-busy="true" aria-label="正在读取校区与楼宇">
      <Skeleton h={14} w="30%" /><Skeleton h={36} w="70%" />
      <Skeleton h={14} w="20%" /><Skeleton h={96} />
      <Skeleton h={14} w="20%" /><Skeleton h={36} w="90%" />
    </div>
  );
}

// ---------- 结果 ----------
/** 一次查询的完整条件（结果标题下、手机收起后的摘要按钮共用：摘要说的是眼前这份结果的条件，不是还没查的表单）。 */
const scopeOf = (f: Form, m: RoomMeta, day: string) => [dateText(f.date, day), periodsText(f.periods), m.campuses.find(c => c.id === f.campusId)?.name ?? '', f.buildingIds.length ? f.buildingIds.length + ' 栋楼' : '全部楼宇', f.minSeats ? f.minSeats + ' 座以上' : ''].filter(Boolean).join(' · ');
function Results() {
  const r = result.value, err = queryErr.value, m = meta.value;
  const favs = state.value.prefs.roomFavorites;
  const sort = sortBy.value;
  const favNames = useMemo(() => new Set((m?.buildings ?? []).filter(b => favs.includes(b.id)).map(b => b.name)), [m, favs]);
  const groups = useMemo(() => (r ? groupRooms(r.rooms, favNames, sort) : []), [r, favNames, sort]);
  if (busy.value) return (
    <div class="rooms-results" aria-busy="true" aria-label="正在查询空教室">
      <div class="rooms-sum"><Skeleton h={22} w="40%" /></div>
      <Card padded={false}>{[0, 1, 2, 3, 4].map(k => <div key={k} class="nskel card-pad stack"><Skeleton h={16} w="50%" /><Skeleton h={12} w="30%" /></div>)}</Card>
    </div>
  );
  if (err) {
    const retry = { label: '重试', run: () => void searchRooms() };
    if (err.kind === 'incomplete') return <div class="rooms-results"><Banner kind="error" title="数据不完整" action={retry}>{err.text.includes('无法确认') ? '教务返回的教室记录缺页或重复，无法确认哪些教室空闲。为避免误导，这次不显示结果，请稍后重试。' : err.text}</Banner></div>;
    if (err.kind === 'session-expired') return <div class="rooms-results"><Banner kind="warn" title="登录已过期" action={{ label: '重新登录', run: () => void openLogin({ reason: 'expired' }) }}>重新登录后再查询。</Banner></div>;
    if (err.kind === 'need-vpn') return <div class="rooms-results"><Banner kind="warn" title={err.title} action={{ label: '检测连接', run: () => { push({ name: 'network' }, 'more'); } }}>{err.text}</Banner></div>;
    return <div class="rooms-results"><Banner kind={err.kind === 'offline' ? 'offline' : 'error'} title={err.title} action={retry}>{err.text}</Banner></div>;
  }
  if (!r) return (
    <div class="rooms-results">
      <EmptyState compact icon="rooms" title="选好条件后查询">选择日期、节次和校区后点击查询。</EmptyState>
    </div>
  );
  const f = r.form;
  const campus = m?.campuses.find(c => c.id === f.campusId)?.name ?? '';
  const scope = m ? scopeOf(f, m, today.value) : [dateText(f.date, today.value), periodsText(f.periods), campus].join(' · ');
  if (!r.rooms.length) return (
    <div class="rooms-results">
      <EmptyState compact icon="search" title="没有符合条件的空教室" actions={<>
        {f.minSeats > 0 && <Button variant="plain" onClick={() => { update({ minSeats: 0 }); void searchRooms(); }}>不限座位再查</Button>}
        {f.buildingIds.length > 0 && <Button variant="plain" onClick={() => { update({ buildingIds: [] }); void searchRooms(); }}>查整个校区</Button>}
      </>}>{scope}。可以少选几节、放宽座位或换个楼宇试试。</EmptyState>
    </div>
  );
  const bId = (name: string) => m?.buildings.find(b => b.name === name && b.campusId === f.campusId)?.id;
  return (
    <div class="rooms-results">
      <div class="rooms-sum">
        <div><h2 aria-live="polite">找到 {r.rooms.length} 间空教室</h2><span class="note">{scope}</span></div>
        <Segmented label="排序" size="sm" value={sort} onChange={v => { sortBy.value = v as RoomSort; }} options={[{ value: 'building', label: '按楼宇' }, { value: 'seats', label: '座位多优先' }]} />
      </div>
      {groups.map(g => {
        const id = bId(g.building);
        return (
          <ListGroup key={g.building} class="rtiles" header={<span class="rgroup-head">{g.fav && <Icon name="star" size="sm" label="已收藏" />}{g.building}<span class="ink3 num"> · {g.rooms.length} 间</span></span>}>
            {g.rooms.map(room => (
              <ListRow key={room.id} title={room.name.length > g.building.length && room.name.startsWith(g.building) ? <><span class="vh">{g.building}</span>{room.name.slice(g.building.length).trim()}</> : room.name} subtitle={[room.type, room.freeUntilPeriod ? `空闲到第 ${room.freeUntilPeriod} 节` : ''].filter(Boolean).join(' · ') || undefined}
                value={room.seats !== null ? <span class="rseats">{room.seats} 座</span> : undefined} chevron={!!id}
                onClick={id ? () => push({ name: 'day', params: { b: id, d: f.date, r: room.id } }) : undefined} />
            ))}
          </ListGroup>
        );
      })}
    </div>
  );
}

// ---------- 根页 ----------
function RoomsPage({ active }: PageProps) {
  const st = state.value;
  const canQuery = !!st.account && !st.demo;
  useEffect(() => { void initForm(); }, []);
  // UI4-P2-2：日期翻过午夜、或「下一节」变了（没手动选过节次时）→ 表单跟着走
  const day = today.value, nowMin = shMinutes(clock.value);
  const nextKey = defaultPeriods(st.periods, nowMin, true).join();
  useEffect(() => { rollForm(day, nowMin); }, [day, nextKey, !!form.value]);
  // UI8-2：之前读取校区遇到「登录已过期」——重新登录成功、换了账号或会话恢复有效之后重读，不一直停在错误上
  // UI9-4：查询结果区的「登录已过期」同理收起（查询条件保留，直接再查）
  const jwxtOk = st.session.jwxt === 'ok';
  useEffect(() => {
    if (canQuery && (!metaErr.value ? !meta.value : metaErr.value.kind === 'session-expired' && jwxtOk)) void loadMeta();
    if (jwxtOk && queryErr.value?.kind === 'session-expired') queryErr.value = null;
  }, [canQuery, st.account?.username, jwxtOk, loginDone.value]);
  // 深链：superjlu://rooms/day/<buildingId>?d=YYYY-MM-DD
  const pending = intent.value;
  useEffect(() => {
    if (!pending || pending.tab !== 'rooms') return;
    intent.value = null;
    const [name, b, p] = pending.path;
    const d = pending.query?.d;
    // 搜索、日视图的空档：superjlu://rooms/find/<日期>/<起>-<止>——带着条件过来，能查就直接查
    if (name === 'find' && b && /^\d{4}-\d{2}-\d{2}$/.test(b)) {
      const m = /^(\d{1,2})-(\d{1,2})$/.exec(p ?? ''), periods = m ? ALL_PERIODS.filter(n => n >= +m[1]! && n <= +m[2]!) : [];
      dispatch({ type: 'root', tab: 'rooms' });
      void initForm().then(() => { update({ date: b, ...(periods.length ? { periods } : {}) }); result.value = null; findNow.value = true; });
      return;
    }
    if (name === 'day' && b) push({ name: 'day', params: { b, d: d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : today.value } });
  }, [pending]);
  // 桌面键盘：Ctrl/⌘+Enter 查询（只在根页可见时；全天视图等子页里不在背后查询）
  useEffect(() => registerKeys('rooms', e => {
    if (!active || e.key !== 'Enter' || !(e.metaKey || e.ctrlKey)) return false;
    void searchRooms();
    return true;
  }), [active]);
  const f = form.value, m = meta.value;
  const open = formOpen.value ?? !result.value;
  useEffect(() => {
    if (autoQueried || !active || !canQuery || !st.network.online || st.session.jwxt === 'expired' || !f || !m || !savedCampus || f.campusId !== savedCampus || result.value || queryErr.value || busy.value) return;
    autoQueried = true;
    void searchRooms();
  }, [active, canQuery, !!f, !!m, f?.campusId]);
  useEffect(() => {
    if (!findNow.value || !canQuery || !m || !f?.campusId || busy.value) return;
    findNow.value = false; autoQueried = true;
    void searchRooms();
  }, [findNow.value, canQuery, !!m, f?.campusId, busy.value]);
  const expired = canQuery && st.session.jwxt === 'expired';
  let body;
  if (!st.account && !st.demo) body = (
    <EmptyState icon="rooms" title="登录后查询空教室" actions={<><Button variant="primary" icon="user" onClick={() => void openLogin()}>登录</Button><Button variant="plain" onClick={() => void ctx.app.demo.enter().catch(fail)}>先看看演示</Button></>}>
      空教室需要实时读取教务系统，登录统一身份认证后可用。
    </EmptyState>
  );
  else if (st.demo) body = (
    <EmptyState icon="rooms" title="演示模式不能查询空教室" actions={<Button onClick={() => void ctx.app.demo.exit().catch(fail)}>退出演示</Button>}>
      空教室需要实时读取教务系统；退出演示并登录后可用。
    </EmptyState>
  );
  else body = (
    <div class="rooms-layout">
      {isMobile.value && f && m && !metaErr.value && (
        <button type="button" class="scope-btn rooms-scope" aria-expanded={open ? 'true' : 'false'} aria-controls="rooms-form-card" onClick={() => { formOpen.value = !open; }}>
          <span>{!open && result.value ? scopeOf(result.value.form, m, day) : [dateText(f.date, day), periodsText(f.periods), m.campuses.find(c => c.id === f.campusId)?.name ?? '选择校区'].join(' · ')}</span><Icon name={open ? 'chevron-up' : 'chevron-down'} size="sm" />
        </button>
      )}
      {(open || !isMobile.value || !f || !m || metaErr.value) && <Card id="rooms-form-card">{metaErr.value ? (
        <EmptyState compact icon="alert" title={metaErr.value.kind === 'session-expired' ? '登录已过期' : '没能读取校区与楼宇'} actions={metaErr.value.kind === 'session-expired'
          ? <><Button variant="primary" onClick={() => void openLogin({ reason: 'expired' })}>重新登录</Button><Button variant="plain" icon="sync" onClick={() => void loadMeta()}>重试</Button></>
          : <Button icon="sync" onClick={() => void loadMeta()}>重试</Button>}>{metaErr.value.text}</EmptyState>
      ) : f && m ? <QueryForm f={f} m={m} /> : <FormSkeleton />}</Card>}
      <Results />
    </div>
  );
  return (
    <div class="page rooms" data-active={active ? '' : undefined}>
      <PageHeader title="教室" subtitle={st.demo ? '演示模式' : undefined} />
      {canQuery && !st.network.online && <Banner kind="offline" title="当前离线">空教室需要联网查询；联网后再试。</Banner>}
      {expired && !queryErr.value && <Banner kind="warn" title="登录已过期" action={{ label: '重新登录', run: () => void openLogin({ reason: 'expired' }) }}>重新登录后才能查询空教室。</Banner>}
      {body}
    </div>
  );
}

// ---------- 子页：全天视图 ----------
function DayPage({ route }: PageProps) {
  const b = route?.params?.b ?? '', focus = route?.params?.r;
  const [date, setDate] = useState(route?.params?.d ?? today.value);
  const [rows, setRows] = useState<RoomDay[] | null>(null);
  const [err, setErr] = useState<Friendly | null>(null);
  const [tries, setTries] = useState(0);
  const m = meta.value;
  const building = m?.buildings.find(x => x.id === b);
  useEffect(() => {
    if (!m && state.value.account && !state.value.demo) void loadMeta();
  }, []);
  // UI10-2：与 UI9-4 一致——这页的「登录已过期」在重新登录成功或会话恢复有效之后收起，按原楼宇、原日期重查一次
  // （先清 err：会话恢复与登录成功常在相邻两次渲染里先后到达，第二次不再重查）
  const jwxtOk = state.value.session.jwxt === 'ok';
  useEffect(() => { if (jwxtOk && err?.kind === 'session-expired') { setErr(null); setTries(t => t + 1); } }, [jwxtOk, loginDone.value]);
  useEffect(() => {
    if (!b) return;
    let dead = false;
    setRows(null); setErr(null);
    ctx.app.rooms.day(date, b).then(r => { if (!dead) setRows(r); }, e => { if (!dead) setErr(classify(e)); });
    return () => { dead = true; };
  }, [b, date, tries]);
  const list = useMemo(() => (rows ? dayRows(rows, known, focus) : []), [rows, focus]);
  const fr = focus ? list.find(x => x.id === focus) : undefined;
  const day = today.value;
  const sel = new Set(result.value?.form.date === date ? result.value.form.periods : []);
  return (
    <div class="page rooms rday-page">
      <PageHeader title={building?.name ?? '全天占用'} subtitle={dateText(date, day) + ' · 第 1–14 节'} />
      <div class="chips" role="radiogroup" aria-label="日期">
        {[0, 1, 2].map(i => { const d = addDays(day, i); return <button key={d} type="button" role="radio" class="chip" aria-checked={date === d ? 'true' : 'false'} onClick={() => setDate(d)}>{['今天', '明天', '后天'][i]}</button>; })}
        <IconButton icon="chevron-left" size="sm" label="前一天" disabled={date <= day} onClick={() => setDate(addDays(date, -1))} />
        <IconButton icon="chevron-right" size="sm" label="后一天" onClick={() => setDate(addDays(date, 1))} />
      </div>
      {err && <Banner kind={err.kind === 'offline' ? 'offline' : 'error'} title={err.kind === 'incomplete' ? '数据不完整' : err.title}
        action={err.kind === 'session-expired' ? { label: '重新登录', run: () => void openLogin({ reason: 'expired' }) } : { label: '重试', run: () => setTries(t => t + 1) }}>{err.text}</Banner>}
      {!err && !rows && <div class="stack" aria-busy="true" aria-label="正在读取全天占用">{[0, 1, 2, 3, 4, 5].map(k => <Skeleton key={k} h={26} />)}</div>}
      {rows && (
        <>
          {fr && <Card class="rday-focus"><strong>{fr.name}</strong><span class="note"> · {freeText([...fr.busy])}</span></Card>}
          {focus && !fr && <Banner kind="info" title="这间教室当天全部占用">全天都没有空闲记录的教室不会出现在下表中。</Banner>}
          <div class="rday-legend" aria-hidden="true"><span><i class="lf" />空闲</span><span><i class="lb" />占用</span>{sel.size > 0 && <span>描边：你查询的节次</span>}</div>
          {list.length ? (
            <div class="rday-wrap" tabIndex={0} role="region" aria-label="全天占用表，可横向滚动">
              <table class="rday">
                <caption class="vh">{(building?.name ?? '') + dateText(date, day)}各教室第 1 到 14 节的占用情况</caption>
                <thead><tr><th scope="col"><span class="vh">教室</span></th>{ALL_PERIODS.map(n => <th key={n} scope="col">{n}</th>)}</tr></thead>
                <tbody>
                  {list.map(x => (
                    <tr key={x.id} class={x.id === focus ? 'focus' : undefined}>
                      <th scope="row" title={x.name}>{x.name}</th>
                      {ALL_PERIODS.map(n => <td key={n} class={(x.busy.has(n) ? 'busy' : 'free') + (sel.has(n) ? ' sel' : '')}><span class="vh">{x.busy.has(n) ? '占用' : '空闲'}</span></td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <EmptyState compact icon="rooms" title="这一天没有空闲教室">这栋楼当天所有教室都被占用，或教务没有返回记录。</EmptyState>}
          <p class="note">仅显示当天有空闲的教室。</p>
        </>
      )}
    </div>
  );
}

export default RoomsPage;
export const routes = { day: DayPage };
