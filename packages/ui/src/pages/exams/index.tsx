// 考试页：页首只讲“下一场”（主数字倒计时），其余是分组列表；倒计时随分钟时钟刷新，按结束时间判定已结束（修 ui-B13）。
// 进行中 / 已结束 / 时间待定、加入日历（.ics：单场在行菜单里，全部在页头菜单里）、加载骨架、空状态、同步失败 / 会话过期横幅。
import { useMemo } from 'preact/hooks';
import { state, ctx, clock, hasCap, isMobile } from '../../app/context.ts';
import { goTab } from '../../app/nav.ts';
import { toast, errorText } from '../../app/toast.ts';
import type { PageProps } from '../../app/tabs.tsx';
import type { Exam } from '../../types.ts';
import { PageHeader, IconButton, Button, EmptyState, Skeleton, Icon, Spinner, openMenu } from '../../components/index.ts';
import { colorOf, courseVars } from '../schedule/logic.ts';
import { examView, isPending, sortExams, type ExamView } from './logic.ts';
import { examsIcs, utf8Base64 } from './ics.ts';
import { SyncBanner } from '../_shared/SyncBanner.tsx';
import { safeFileName } from '../../app/files.ts';

async function saveIcs(list: Exam[], name: string) {
  const { ics, count } = examsIcs(list, clock.value);
  if (!count) { toast('没有可以加入日历的考试（时间待定或已结束）'); return; }
  try {
    const r = await ctx.host.file.save({ name, mime: 'text/calendar', data: utf8Base64(ics) });
    if (r !== 'cancelled') toast(r === 'shared' ? '已打开分享，选择「日历」即可添加' : `已导出 ${count} 场考试的日历文件，打开它即可加入日历`, { kind: 'ok' });
  } catch (e) { toast(errorText(e), { kind: 'error' }); }
}
const saveOne = (e: Exam) => saveIcs([e], safeFileName('SuperJLU-考试-' + e.name, 'ics'));
const whereOf = (e: Exam) => [e.place && e.place !== '待定' ? e.place : '地点待定', e.seat ? '座位 ' + e.seat : ''].filter(Boolean).join(' · ');

/** 页首：下一场（或正在考的那场）。时间待定的只写日期，不编倒计时。 */
function NextExam({ v, canSave }: { v: ExamView; canSave: boolean }) {
  const e = v.exam, tbd = v.phase === 'unscheduled';
  const big = tbd ? v.when.replace(/ · 时间待定$/, '') : v.big, unit = tbd ? '时间待定' : v.unit;
  return (
    <section class="exam-next moment" style={courseVars(colorOf(state.value.slots, e.name))} data-phase={v.phase} aria-label={v.phase === 'ongoing' ? '正在进行的考试' : '下一场考试'}>
      <p class="ex-label">{v.phase === 'ongoing' ? '正在考' : '下一场'}</p>
      <p class="ex-name">{e.name}</p>
      <p class="ex-meta">{!tbd && <><span class="num">{v.when}</span> </>}<span>{whereOf(e)}{e.kind ? ' · ' + e.kind : ''}</span></p>
      <p class="ex-big"><span class={'ex-num num' + (/^\d+$/.test(big) ? '' : ' word')}>{big}</span> <span class="ex-unit">{unit}</span></p>
      {canSave && v.start !== null && <Button size="sm" icon="download" class="ex-save" aria-label={'加入日历：' + e.name} onClick={() => saveOne(e)}>加入日历</Button>}
    </section>
  );
}

/** 列表行：课名 + 时间地点；右侧相对时间。能加入日历的整行可点，弹出行菜单。 */
function ExamRow({ v, canSave }: { v: ExamView; canSave: boolean }) {
  const e = v.exam, act = canSave && (v.phase === 'upcoming' || v.phase === 'ongoing');
  const body = (
    <>
      <i class="cdot" style={courseVars(colorOf(state.value.slots, e.name))} aria-hidden="true" />
      <span class="exam-main">
        <span class="vh">{v.aria}。</span>
        <span class="exam-title">{e.name}</span>
        <span class="exam-meta t-footnote num">{v.when !== '时间待定' && <span>{v.when}</span>}<span>{[v.phase === 'unscheduled' ? '' : whereOf(e), e.kind].filter(Boolean).join(' · ')}</span></span>
      </span>
      <span class="exam-cd" aria-hidden="true"><span class="exam-big num">{v.big}</span> <span class="exam-unit">{v.phase === 'finished' || v.phase === 'unscheduled' ? '' : v.unit}</span></span>
    </>
  );
  return (
    <li class="exam" data-phase={v.phase} data-soon={v.soon && v.phase === 'upcoming' ? '' : undefined}>
      {act
        ? <button type="button" class="exam-btn" aria-haspopup="menu" onClick={ev => { void openMenu(ev.currentTarget, [{ value: 'ics', label: '加入日历', icon: 'download' }], e.name).then(x => { if (x === 'ics') void saveOne(e); }); }}>{body}</button>
        : <div class="exam-btn">{body}</div>}
    </li>
  );
}

function ListSkeleton() {
  return (
    <ul class="exam-list" aria-busy="true" aria-label="正在加载考试安排">
      {[0, 1, 2].map(i => (
        <li class="exam" key={i}><div class="exam-btn"><span class="exam-main"><Skeleton w="45%" h={16} /><Skeleton w="70%" h={12} /></span></div></li>
      ))}
    </ul>
  );
}

function Body() {
  const st = state.value, now = clock.value, app = ctx.app;
  const views = useMemo(() => sortExams(st.exams.map(e => examView(e, now))), [st.exams, now]);
  const sync = st.sync.exams;
  const running = sync.status === 'running';
  const canSave = hasCap('file-save');
  const pending = views.filter(v => v.phase === 'upcoming' || v.phase === 'ongoing');
  const tbd = views.filter(v => v.phase === 'unscheduled');
  const done = views.filter(v => v.phase === 'finished');
  // R12-UI4：只公布了日期（今天或以后）的也计入待考；它们留在「时间待定」里，不倒计时。「下一场」取日期最早的一场
  const dated = tbd.filter(v => isPending(v.exam, now));
  const first = dated.reduce<ExamView | undefined>((a, v) => (!a || v.exam.date! < a.exam.date! ? v : a), undefined);
  const next = first && (!pending[0] || first.exam.date! < (pending[0].exam.date ?? '')) ? first : pending[0];
  const count = pending.length + dated.length;
  const doSync = () => { app.sync.module('exams').then(s => { if (s.status === 'error' && s.error) toast(s.error.message, { kind: 'error' }); }, e => toast(errorText(e), { kind: 'error' })); };
  const allIcs = canSave && pending.some(v => v.start !== null);
  const saveAll = () => saveIcs(pending.map(v => v.exam), 'SuperJLU-考试安排.ics');
  const menu = async (el: Element) => {
    const v = await openMenu<string>(el, [
      ...(allIcs ? [{ value: 'ics', label: '全部加入日历', icon: 'download' as const }] : []),
      ...(st.account && isMobile.value ? [{ value: 'sync', label: running ? '正在同步考试安排…' : '同步考试安排', icon: 'sync' as const, disabled: running }] : []),
    ], '更多考试操作');
    if (v === 'ics') void saveAll();
    else if (v === 'sync') doSync();
  };
  const hasMenu = allIcs || (!!st.account && isMobile.value);
  const rest = (list: ExamView[]) => list.filter(v => v !== next);

  const subtitle = !st.exams.length ? undefined : count ? `${count} 场待考` : '没有待考的考试';
  const err = sync.status === 'error' ? sync.error : undefined;
  return (
    <div class="page exams">
      <PageHeader title="考试" subtitle={subtitle} actions={<>
        {st.account && !isMobile.value && <IconButton icon="sync" label={running ? '正在同步考试安排' : '同步考试安排'} disabled={running} onClick={doSync} />}
        {hasMenu && <IconButton icon="dots" label="更多考试操作" onClick={e => void menu(e.currentTarget as Element)} />}
      </>} />
      <SyncBanner errors={[err]} what="考试安排" hasData={st.exams.length > 0} retry={doSync} />
      {running && st.exams.length > 0 && <p class="exam-syncing t-footnote ink2" role="status"><Spinner size={14} />正在同步考试安排…</p>}
      {!st.exams.length && running ? <ListSkeleton /> : !st.exams.length ? (
        <EmptyState icon="exams" title="暂无考试安排"
          actions={st.account ? <Button variant="primary" icon="sync" loading={running} onClick={doSync}>同步考试安排</Button> : <Button variant="primary" icon="user" onClick={() => goTab('more')}>去登录</Button>}>
          {st.account ? '教务发布考试安排后会显示在这里；同步后仍为空，说明本学期还没有安排。' : '登录后会从教务同步考试安排，并按开考时间倒计时。'}
        </EmptyState>
      ) : (
        <div class="exam-cols">
          {next && <NextExam v={next} canSave={canSave} />}
          <div class="exam-lists">
            {rest(pending).length > 0 && <section aria-labelledby="ex-up"><h2 id="ex-up" class="exam-sec">即将开考</h2><ul class="exam-list">{rest(pending).map(v => <ExamRow key={v.exam.id} v={v} canSave={canSave} />)}</ul></section>}
            {rest(tbd).length > 0 && <section aria-labelledby="ex-tbd"><h2 id="ex-tbd" class="exam-sec">时间待定</h2><ul class="exam-list">{rest(tbd).map(v => <ExamRow key={v.exam.id} v={v} canSave={false} />)}</ul></section>}
            {done.length > 0 && (
              <details class="exam-done" open={!pending.length && !tbd.length}>
                <summary class="exam-sec"><Icon name="chevron-right" size="sm" class="exam-chev" />已结束 · {done.length} 场</summary>
                <ul class="exam-list">{done.map(v => <ExamRow key={v.exam.id} v={v} canSave={false} />)}</ul>
              </details>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** Shell 每次切 tab 都会重渲染所有已访问的页面；固定返回同一个 vnode 让 Preact 跳过，Body 只随自己读的 signal（state、clock）更新。 */
export default function ExamsPage(_: PageProps) {
  return useMemo(() => <Body />, []);
}
