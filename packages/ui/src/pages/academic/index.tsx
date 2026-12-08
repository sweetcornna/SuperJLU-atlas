// 学业页：教务官方绩点、学业完成情况（课组进度树 + 课程状态筛选）、从教务更新、请教务重新计算（二次确认 + 任务进度；
// "提交结果未知"单独提示先去教务核对，不当成普通可重试失败——修 ui-B17 进度从不显示）。
import { signal } from '@preact/signals';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { state, ctx } from '../../app/context.ts';
import { goTab } from '../../app/nav.ts';
import { toast, errorText } from '../../app/toast.ts';
import { hm, monthDay } from '../../app/time.ts';
import type { PageProps } from '../../app/tabs.tsx';
import type { CompletionGroup, ModuleId } from '../../types.ts';
import { PageHeader, IconButton, Button, Card, EmptyState, Skeleton, Banner, Badge, Progress, Icon, Segmented, confirmDialog, openMenu } from '../../components/index.ts';
import { SyncBanner } from '../_shared/SyncBanner.tsx';
import { allCodes, classifyJob, countCourses, credit, progressOf, ratio, remaining, showsSubmitted, statusCounts, type CourseFilter, type JobPhase } from './logic.ts';

// ---------- 重算任务（模块级：切走 tab 也继续轮询，回来状态还在） ----------
interface Recalc { phase: JobPhase; progress: number | null; message: string; jobId?: string; seen: boolean; owner: string }
/** 任务属于哪个账号（演示模式单独算）：换账号/进出演示后旧任务的卡片不再显示，轮询也停止。 */
const ownerOf = (s: { demo: boolean; account: { username: string } | null }) => (s.demo ? 'demo' : s.account?.username ?? '');
export const recalc = signal<Recalc | null>(null);
const POLL_MS = 1500, GIVE_UP_MS = 150_000;
let pollToken = 0;

async function startRecalc() {
  const token = ++pollToken, owner = ownerOf(state.value);
  recalc.value = { phase: 'starting', progress: null, message: '正在请求教务重新计算…', seen: false, owner };
  let jobId: string;
  try { jobId = (await ctx.app.academic.recalculate(true)).jobId; }
  catch (e) { if (token === pollToken) recalc.value = { phase: 'failed', progress: null, message: errorText(e, '暂时无法请求计算，请检查登录与网络。'), seen: false, owner }; return; }
  const t0 = Date.now();
  let seen = false;
  while (token === pollToken) {
    await new Promise(r => setTimeout(r, POLL_MS));
    if (token !== pollToken) return;
    let j;
    try { j = await ctx.app.academic.job(jobId); }
    catch (e) {
      // 读不到任务状态 ≠ 没提交：按结果未知处理
      recalc.value = { phase: 'unknown', progress: recalc.value?.progress ?? null, message: errorText(e, '暂时读不到计算进度。'), jobId, seen, owner };
      return;
    }
    if (token !== pollToken) return;
    seen ||= showsSubmitted(j);
    const phase = classifyJob(j, seen);
    recalc.value = { phase, progress: progressOf(j), message: j.message ?? '', jobId, seen, owner };
    if (phase === 'done') { toast('教务已重新计算，学业数据已更新', { kind: 'ok' }); return; }
    if (phase !== 'running') return;
    if (Date.now() - t0 > GIVE_UP_MS) { recalc.value = { phase: 'unknown', progress: progressOf(j), message: '等了很久仍未确认教务计算完成。', jobId, seen, owner }; return; }
  }
}

async function askRecalc(again = false) {
  const ok = await confirmDialog(again ? {
    title: '确认要重新提交吗？',
    message: '上一次提交的结果还不确定，教务可能已经在计算。请先到教务网站「学业完成情况」核对计算时间；确认没有新结果再重新提交，避免重复计算。',
    confirm: '我已核对，重新提交', cancel: '先不提交',
  } : {
    title: '让教务重新计算？',
    message: '教务会重新统计你已修过的课程和学分，完成后 SuperJLU 会自动更新这里的数据。如果你刚在教务网站上计算过，只需点「从教务更新」，不用再次计算。',
    confirm: '确认重新计算', cancel: '暂不计算',
  });
  if (ok) void startRecalc();
}

const ACADEMIC_MODULES: ModuleId[] = ['completion', 'plan', 'officialGpa'];
async function refresh() {
  const r = await Promise.all(ACADEMIC_MODULES.map(m => ctx.app.sync.module(m).catch(e => ({ status: 'error' as const, at: null, error: { code: 'internal' as const, message: errorText(e) } }))));
  const bad = r.find(s => s.status === 'error');
  toast(bad ? (bad.error?.message ?? '更新没有完成，已保留原有数据') : '已从教务更新学业数据', { kind: bad ? 'error' : 'ok' });
}

async function openJwxt() {
  try { const { url } = await ctx.app.campus.jump('jwxt'); await ctx.host.open.url(url); }
  catch (e) { toast(errorText(e, '打不开教务网站，请在浏览器里访问本科教务'), { kind: 'error' }); }
}

function RecalcCard() {
  const r = recalc.value;
  if (!r || r.owner !== ownerOf(state.value)) return null;
  const close = () => { pollToken++; recalc.value = null; };
  if (r.phase === 'starting' || r.phase === 'running') return (
    <Card class="ac-job" label="教务重新计算进度">
      <div class="ac-job-row" role="status" aria-live="polite">
        <Icon name="sync" class="ac-job-icon" />
        <div class="ac-job-text"><strong>正在请教务重新计算</strong><span class="t-footnote ink2">{r.message || '教务正在重新计算，请稍候。'}{r.progress !== null ? ` · ${Math.round(r.progress * 100)}%` : ''}</span></div>
      </div>
      <Progress value={r.progress} label="教务重新计算进度" />
      <p class="t-footnote ink3">可以先去别的页面，完成后会提示你；不要重复提交。</p>
    </Card>
  );
  if (r.phase === 'done') return <Banner kind="info" title="教务已重新计算" onDismiss={close}>学业完成情况已更新为最新结果。</Banner>;
  if (r.phase === 'calculated') return (
    // 教务已算完，只是刷新学业数据失败：给「从教务更新」，不给重新提交
    <Banner kind="warn" title="教务已重新计算，但学业数据没有更新" action={{ label: '从教务更新', run: () => { close(); void refresh(); } }} onDismiss={close}>
      {r.message.replace(/^教务已重新计算。?/, '') || '刷新学业数据时中断。'}请点「从教务更新」读取最新结果，不需要再次计算。
    </Banner>
  );
  if (r.phase === 'failed') return (
    <Banner kind="error" title="没有提交成功" action={{ label: '重试', run: () => void askRecalc() }} onDismiss={close}>{r.message}（这次没有提交到教务，可以直接重试。）</Banner>
  );
  return (
    <Card class="ac-job ac-unknown" label="提交结果未知">
      <div class="ac-job-row" role="alert">
        <Icon name="alert" class="ac-job-icon warn" />
        <div class="ac-job-text">
          <strong>提交结果未知：请先到教务核对</strong>
          <span class="t-callout ink2">请求可能已经送到教务，但 SuperJLU 没能确认计算是否完成{r.message && !/尚未确认/.test(r.message) ? `（${r.message.replace(/。$/, '')}）` : ''}。请先打开教务网站「学业完成情况」查看计算时间，或稍后点「从教务更新」；确认没有新结果后再决定是否重新提交，避免重复计算。</span>
        </div>
      </div>
      <div class="ac-job-actions">
        <Button variant="primary" icon="external" onClick={openJwxt}>打开教务网站核对</Button>
        <Button variant="secondary" icon="sync" onClick={() => void refresh()}>从教务更新</Button>
        <Button variant="plain" onClick={() => void askRecalc(true)}>仍要重新提交…</Button>
        <Button variant="plain" onClick={close}>关闭</Button>
      </div>
    </Card>
  );
}

function GroupRow({ g, depth, filter, open, toggle }: { g: CompletionGroup; depth: number; filter: CourseFilter; open: Set<string>; toggle(code: string): void }) {
  const isOpen = open.has(g.code), left = remaining(g), done = g.required > 0 && left === 0;
  const shown = countCourses(g, filter);
  if (filter !== 'all' && !shown) return null;
  const id = 'acg-' + g.code;
  const hasBody = g.children.length > 0 || g.courses.length > 0;
  const Head = hasBody ? 'button' : 'div'; // 没有明细的课组不是可点的按钮
  return (
    <li class="ac-group" data-depth={depth}>
      <Head class="ac-group-head" {...(hasBody ? { type: 'button', 'aria-expanded': isOpen ? 'true' : 'false', 'aria-controls': id, onClick: () => toggle(g.code) } : {})}>
        {hasBody ? <Icon name="chevron-right" size="sm" class="ac-chev" /> : <span class="ac-chev-pad" />}
        <span class="ac-group-main">
          <span class="ac-group-name">{g.name}</span>
          <Progress value={ratio(g.earned, g.required)} label={`${g.name}完成进度`} />
        </span>
        <span class="ac-group-num num">
          <span class="ac-earned">{credit(g.earned)}<span class="ink3"> / {credit(g.required)}</span></span>
          <span class={'t-caption ' + (done ? 'ac-ok' : 'ink3')}>{done ? '已满足' : g.required > 0 ? `差 ${credit(left)}` : ''}{g.inProgress > 0 ? ` · 在修 ${credit(g.inProgress)}` : ''}</span>
        </span>
      </Head>
      {isOpen && hasBody && (
        <div class="ac-group-body" id={id}>
          {g.children.length > 0 && <ul class="ac-groups">{g.children.map(ch => <GroupRow key={ch.code} g={ch} depth={Math.min(depth + 1, 4)} filter={filter} open={open} toggle={toggle} />)}</ul>}
          {g.courses.length > 0 && (
            <ul class="ac-courses">
              {g.courses.filter(c => filter === 'all' || c.status === filter).map(c => (
                <li class="ac-course" key={c.code + c.name}>
                  <Badge tone={c.status === '已修' ? 'ok' : c.status === '在修' ? 'accent' : c.status === '未通过' ? 'bad' : 'neutral'}>{c.status}</Badge>
                  <span class="ac-course-name">{c.name}<span class="t-caption ink3">{c.code ? ' ' + c.code : ''}{c.term ? ' · ' + c.term : ''}</span></span>
                  <span class="ac-course-num num t-footnote">{c.score ? <span class={c.status === '未通过' ? 'bad' : ''}>{c.score}</span> : null}<span class="ink3">{credit(c.credit)} 学分</span></span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </li>
  );
}

function Loading() {
  return (
    <div aria-busy="true" aria-label="正在加载学业数据">
      <Card class="ac-sum"><Skeleton w={140} h={14} /><Skeleton w={200} h={34} /><Skeleton h={6} /></Card>
      <Card class="ac-ogpa"><Skeleton w={120} h={14} /><div class="ac-ogpa-grid">{[0, 1, 2, 3].map(i => <Skeleton key={i} h={40} />)}</div></Card>
    </div>
  );
}

function Body() {
  const st = state.value, c = st.completion, og = st.officialGpa;
  const [filter, setFilter] = useState<CourseFilter>('all');
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  // UI4-P3-7：筛选时默认展开全部课组（直接看到符合的课程），但用户仍可逐个收起——另记一份「筛选时手动收起」的集合，换筛选时清空
  const [closedF, setClosedF] = useState<Set<string>>(() => new Set());
  const counts = useMemo(() => (c ? statusCounts(c.groups) : null), [c]);
  const allOpen = useMemo(() => new Set(c ? allCodes(c.groups) : []), [c]);
  const filteredOpen = useMemo(() => new Set([...allOpen].filter(k => !closedF.has(k))), [allOpen, closedF]);
  const flip = (s: Set<string>, code: string) => { const n = new Set(s); if (n.has(code)) n.delete(code); else n.add(code); return n; };
  const toggle = (code: string) => (filter === 'all' ? setOpen(s => flip(s, code)) : setClosedF(s => flip(s, code)));
  const pickFilter = (v: CourseFilter) => { setFilter(v); setClosedF(new Set()); };
  const running = ACADEMIC_MODULES.some(m => st.sync[m].status === 'running');
  const errs = ACADEMIC_MODULES.map(m => st.sync[m].status === 'error' ? st.sync[m].error : undefined).filter(e => e !== undefined);
  const owner = ownerOf(st);
  const job = recalc.value && recalc.value.owner === owner ? recalc.value : null, busy = job?.phase === 'starting' || job?.phase === 'running';
  useEffect(() => { if (recalc.value && recalc.value.owner !== owner) { pollToken++; recalc.value = null; } }, [owner]);
  const left = c ? Math.max(0, c.totalRequired - c.totalEarned) : 0;
  const inProgress = c ? c.groups.reduce((s, g) => s + g.inProgress, 0) : 0;

  const more = async (el: Element) => {
    const v = await openMenu(el, [
      { value: 'refresh', label: '从教务更新', icon: 'sync' },
      { value: 'recalc', label: '请教务重新计算…', icon: 'academic', disabled: busy || !st.account || st.demo, ...(st.demo ? { hint: '演示模式不可用' } : {}) },
      { value: 'jwxt', label: '在教务网站查看', icon: 'external' },
    ], '学业操作');
    if (v === 'refresh') void refresh();
    else if (v === 'recalc') void askRecalc(job?.phase === 'unknown');
    else if (v === 'jwxt') void openJwxt();
  };

  const subtitle = c ? <>{c.plan || '培养方案'} · 教务数据 {monthDay(c.fetchedAt)} {hm(c.fetchedAt)}</> : undefined;
  return (
    <div class="page academic">
      <PageHeader title="学业" subtitle={subtitle} actions={st.account || st.demo ? <>
        <IconButton icon="sync" label={running ? '正在从教务更新' : '从教务更新'} disabled={running || !st.account} onClick={() => void refresh()} />
        <IconButton icon="dots" label="更多学业操作" onClick={e => more(e.currentTarget as Element)} />
      </> : undefined} />
      <RecalcCard />
      <SyncBanner errors={errs} what="学业数据" hasData={!!(c || og)} retry={() => void refresh()} />
      {!c && !og && running ? <Loading /> : !c && !og ? (
        <Card>
          <EmptyState icon="academic" title="还没有学业数据"
            actions={st.account ? <Button variant="primary" icon="sync" onClick={() => void refresh()}>从教务更新</Button> : <Button variant="primary" icon="user" onClick={() => goTab('more')}>去登录</Button>}>
            {st.account ? '点「从教务更新」读取培养方案、学业完成情况与教务官方绩点。' : '登录后可以查看培养方案完成情况和教务官方绩点。'}
          </EmptyState>
        </Card>
      ) : (
        <>
          {c && (
            <Card class="ac-sum" label="学业完成情况">
              <div class="ac-sum-head">
                <div>
                  <p class="t-footnote ink2">已修学分 / 毕业要求</p>
                  <p class="ac-sum-big num"><span>{credit(c.totalEarned)}</span><span class="ink3"> / {credit(c.totalRequired)}</span></p>
                </div>
                {left === 0 && c.totalRequired > 0 ? <Badge tone="ok">已满足毕业学分</Badge> : <Badge tone="neutral">还差 {credit(left)} 学分</Badge>}
              </div>
              <Progress value={ratio(c.totalEarned, c.totalRequired)} label="毕业学分完成进度" />
              <p class="t-footnote ink2 ac-sum-foot">{inProgress > 0 ? `本学期在修 ${credit(inProgress)} 学分，修完后为 ${credit(c.totalEarned + inProgress)} 学分。` : ''}在教务网站计算过了？点「从教务更新」；课程仍不完整时，可以让教务重新计算。</p>
              {(st.account && !st.demo) && <div class="ac-sum-actions"><Button size="sm" variant="secondary" icon="academic" disabled={busy} onClick={() => void askRecalc(job?.phase === 'unknown')}>请教务重新计算…</Button></div>}
            </Card>
          )}
          <Card class="ac-ogpa" label="教务官方绩点">
            <div class="ac-card-head"><h2 class="t-title3">教务官方绩点</h2><Badge tone="neutral">只读</Badge></div>
            {og && og.items.length ? (
              <>
                <dl class="ac-ogpa-grid">{og.items.map(it => <div class="ac-ogpa-item" key={it.key}><dt class="t-footnote ink2">{it.label}</dt><dd class="num">{it.value}</dd></div>)}</dl>
                <p class="t-caption ink3">来自{/[\u4e00-\u9fff]/.test(og.source) ? og.source : '教务系统'} · {monthDay(og.fetchedAt)} {hm(og.fetchedAt)}。与「成绩」页按规则换算的绩点口径可能不同。</p>
              </>
            ) : <p class="t-callout ink2">教务暂未提供官方绩点统计。「成绩」页可按教务单科绩点或吉大规则估算。</p>}
          </Card>
          {c && (
            <section class="ac-tree" aria-labelledby="ac-tree-h">
              <div class="ac-tree-head">
                <h2 id="ac-tree-h" class="t-title3">培养方案课组</h2>
                {counts && counts.all > 0 && (
                  <Segmented<CourseFilter> size="sm" label="按课程状态筛选" value={filter} onChange={pickFilter}
                    options={[{ value: 'all', label: '全部' }, { value: '已修', label: `已修 ${counts.已修}` }, { value: '在修', label: `在修 ${counts.在修}` }, { value: '未修', label: `未修 ${counts.未修}` }, { value: '未通过', label: `未通过 ${counts.未通过}` }]} />
                )}
              </div>
              {c.groups.length ? (
                <ul class="ac-groups card">{c.groups.map(g => <GroupRow key={g.code} g={g} depth={0} filter={filter} open={filter === 'all' ? open : filteredOpen} toggle={toggle} />)}</ul>
              ) : <p class="t-callout ink2">暂时没有课组明细，只显示总学分。点「从教务更新」重新同步培养方案；如仍不显示，说明教务没有返回你所在专业的课组数据。</p>}
              {filter !== 'all' && counts && !counts[filter] && <p class="t-callout ink2 ac-none" role="status">没有「{filter}」的课程。</p>}
            </section>
          )}
        </>
      )}
    </div>
  );
}

/** Shell 每次切 tab 都会重渲染所有已访问的页面；固定返回同一个 vnode 让 Preact 跳过，Body 只随自己读的 signal 更新。 */
export default function AcademicPage(_: PageProps) {
  return useMemo(() => <Body />, []);
}
