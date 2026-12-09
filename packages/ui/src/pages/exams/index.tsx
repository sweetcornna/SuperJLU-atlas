// 考试页：倒计时（随分钟时钟刷新，按结束时间判定已结束——修 ui-B13）、进行中/已结束/时间待定、加入日历（.ics）、
// 加载骨架、空状态、同步失败/会话过期横幅。
import { useMemo } from 'preact/hooks';
import { state, ctx, clock, hasCap, isMobile } from '../../app/context.ts';
import { goTab } from '../../app/nav.ts';
import { toast, errorText } from '../../app/toast.ts';
import type { PageProps } from '../../app/tabs.tsx';
import type { Exam } from '../../types.ts';
import { PageHeader, IconButton, Button, EmptyState, Skeleton, Badge, Icon, Card, Spinner } from '../../components/index.ts';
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

function ExamRow({ v, canSave, hero }: { v: ExamView; canSave: boolean; hero?: boolean }) {
  const e = v.exam, word = !/^\d+$/.test(v.big);
  const where = [e.place && e.place !== '待定' ? e.place : '地点待定', e.seat ? '座位 ' + e.seat : ''].filter(Boolean).join(' · ');
  return (
    <li class="exam" data-phase={v.phase} data-hero={hero ? '' : undefined} data-soon={v.soon && v.phase === 'upcoming' ? '' : undefined} data-today={v.today ? '' : undefined}>
      <div class="exam-cd" aria-hidden="true"><span class={'exam-big num' + (word ? ' word' : '')}>{v.big}</span><span class="exam-unit">{v.unit}</span></div>
      <div class="exam-main">
        <span class="vh">{v.aria}。</span>
        <span class="exam-name"><span class="exam-title">{e.name}</span>{e.kind && <Badge tone={v.phase === 'finished' ? 'neutral' : /期末/.test(e.kind) ? 'accent' : 'neutral'}>{e.kind}</Badge>}</span>
        <span class="exam-when t-subhead num">{v.when}</span>
        <span class="exam-where t-footnote"><Icon name="location" size="sm" />{where}</span>
      </div>
      {canSave && (v.phase === 'upcoming' || v.phase === 'ongoing') && (
        <IconButton icon="download" label={'加入日历：' + e.name} onClick={() => saveIcs([e], safeFileName('SuperJLU-考试-' + e.name, 'ics'))} />
      )}
    </li>
  );
}

function ListSkeleton() {
  return (
    <ul class="exam-list" aria-busy="true" aria-label="正在加载考试安排">
      {[0, 1, 2].map(i => (
        <li class="exam" key={i}><div class="exam-cd"><Skeleton w={28} h={20} /></div><div class="exam-main"><Skeleton w="45%" h={16} /><Skeleton w="70%" h={12} /><Skeleton w="35%" h={12} /></div></li>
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
  // R12-UI4：只公布了日期（今天或以后）的也计入待考；它们留在「时间待定」里，不倒计时。「最近」取日期最早的一场
  const dated = tbd.filter(v => isPending(v.exam, now));
  const first = dated.reduce<ExamView | undefined>((a, v) => (!a || v.exam.date! < a.exam.date! ? v : a), undefined);
  const next = first && (!pending[0] || first.exam.date! < (pending[0].exam.date ?? '')) ? first : pending[0];
  const count = pending.length + dated.length;
  const doSync = () => { app.sync.module('exams').then(s => { if (s.status === 'error' && s.error) toast(s.error.message, { kind: 'error' }); }, e => toast(errorText(e), { kind: 'error' })); };

  const subtitle = !st.exams.length ? undefined
    : count ? <>{count} 场待考{next && <span class="exam-next"> · 最近：{next.exam.name} {next.phase === 'unscheduled' ? next.when : next.phase === 'ongoing' ? '正在进行' : next.big === '明天' ? '明天' : next.big + ' ' + next.unit}</span>}</>
      : '没有待考的考试';

  const err = sync.status === 'error' ? sync.error : undefined;
  return (
    <div class="page exams">
      <PageHeader title="考试" subtitle={subtitle} actions={<>
        {canSave && pending.some(v => v.start !== null) && (isMobile.value
          ? <IconButton icon="download" label="全部加入日历" onClick={() => saveIcs(pending.map(v => v.exam), 'SuperJLU-考试安排.ics')} />
          : <Button size="sm" variant="secondary" icon="download" onClick={() => saveIcs(pending.map(v => v.exam), 'SuperJLU-考试安排.ics')}>全部加入日历</Button>)}
        {st.account && <IconButton icon="sync" label={running ? '正在同步考试安排' : '同步考试安排'} disabled={running} onClick={doSync} />}
      </>} />
      <SyncBanner errors={[err]} what="考试安排" hasData={st.exams.length > 0} retry={doSync} />
      {running && st.exams.length > 0 && <p class="exam-syncing t-footnote ink2" role="status"><Spinner size={14} />正在同步考试安排…</p>}
      {!st.exams.length && running ? <ListSkeleton /> : !st.exams.length ? (
        <Card>
          <EmptyState icon="exams" title="暂无考试安排"
            actions={st.account ? <Button variant="primary" icon="sync" loading={running} onClick={doSync}>同步考试安排</Button> : <Button variant="primary" icon="user" onClick={() => goTab('more')}>去登录</Button>}>
            {st.account ? '教务发布考试安排后会显示在这里；同步后仍为空，说明本学期还没有安排。' : '登录后会从教务同步考试安排，并按开考时间倒计时。'}
          </EmptyState>
        </Card>
      ) : (
        <>
          {pending.length > 0 && <section aria-labelledby="ex-up"><h2 id="ex-up" class="exam-sec t-footnote">即将开考</h2><ul class="exam-list">{pending.map((v, i) => <ExamRow key={v.exam.id} v={v} canSave={canSave} hero={i === 0} />)}</ul></section>}
          {tbd.length > 0 && <section aria-labelledby="ex-tbd"><h2 id="ex-tbd" class="exam-sec t-footnote">时间待定</h2><ul class="exam-list">{tbd.map(v => <ExamRow key={v.exam.id} v={v} canSave={false} />)}</ul></section>}
          {done.length > 0 && (
            <details class="exam-done" open={!pending.length && !tbd.length}>
              <summary class="exam-sec t-footnote"><Icon name="chevron-right" size="sm" class="exam-chev" />已结束 · {done.length} 场</summary>
              <ul class="exam-list">{done.map(v => <ExamRow key={v.exam.id} v={v} canSave={false} />)}</ul>
            </details>
          )}
        </>
      )}
    </div>
  );
}

/** Shell 每次切 tab 都会重渲染所有已访问的页面；固定返回同一个 vnode 让 Preact 跳过，Body 只随自己读的 signal（state、clock）更新。 */
export default function ExamsPage(_: PageProps) {
  return useMemo(() => <Body />, []);
}
