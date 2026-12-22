// 课表页：周视图 / 日视图（手机）、今天高亮、正在上/下一节、翻周（按钮/快划/方向键/触控板）、空白格加课、课程详情、调课标记、空/加载/错误态。
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import { state, ctx, clock, today, haptic, hasCap, navMode } from '../../app/context.ts';
import { intent } from '../../app/nav.ts';
import { registerKeys, runCommand } from '../../app/keys.ts';
import { toast, errorText } from '../../app/toast.ts';
import { shIso, monthDay, addDays, weekdayLabel, weekdayOf, hm } from '../../app/time.ts';
import type { PageProps } from '../../app/tabs.tsx';
import type { HostBridge, Session } from '../../types.ts';
import { PageHeader, IconButton, Button, EmptyState, Skeleton, Banner, Progress, Icon, Segmented, openMenu, openSheet, TextField } from '../../components/index.ts';
import { WeekGrid } from './WeekGrid.tsx';
import { WeekPager, type PagerCtl } from './WeekPager.tsx';
import type { FormInit } from './CourseSheets.tsx';
import { clampWeek, countdown, courseKey, courseVars, maxPeriod, nowInfo, periodsText, weekCount, weekDates, weekOfDate } from './logic.ts';
import { safeFileName, icsSkippedNote } from '../../app/files.ts';

// 课程详情 / 添加修改表单只在点课块或「添加」时才需要：按需加载，不进首屏（UI4-P2-4，约 2.5 KB br）
const sheets = () => import('./CourseSheets.tsx');
const sheetFail = (e: unknown) => toast(errorText(e, '没能打开课程窗口，请重试'), { kind: 'error' });
function openCourseDetail(s: Session, week: number) { sheets().then(m => m.openCourseDetail(s, week), sheetFail); }
function openCourseForm(init: FormInit) { sheets().then(m => m.openCourseForm(init), sheetFail); }

/** 登录页按需加载（不进首屏）。 */
const openLoginLazy = (o?: { reason?: 'expired' }) => { import('../login/index.tsx').then(m => m.openLogin(o), e => toast(errorText(e, '登录页加载失败，请重试'), { kind: 'error' })); };

// 周 / 日视图（手机）：上次用的记在 host.prefs；日视图按需加载，记的是日视图时在首帧前先取好
const VIEW_PREF = 'ui-schedule-view';
type DayMod = typeof import('./DayView.tsx');
const view = signal<'week' | 'day'>('week'), dayMod = signal<DayMod | null>(null);
const loadDay = () => import('./DayView.tsx').then(m => { dayMod.value = m; });
export async function loadScheduleView(host: HostBridge): Promise<void> {
  try { if (await host.prefs.get(VIEW_PREF) === 'day') { await loadDay(); view.value = 'day'; } } catch { /* 用周视图 */ }
}
function setView(v: 'week' | 'day', keep = true) {
  if (v === 'day' && !dayMod.value) { loadDay().then(() => setView(v, keep), e => toast(errorText(e, '日视图没能打开，请重试'), { kind: 'error' })); return; }
  view.value = v;
  if (keep) void ctx.host.prefs.set(VIEW_PREF, v).catch(() => { /* 记不住不影响使用 */ });
}

/** 此刻面板：正在上 / 下一节，用这门课自己的颜色。点按跳到那节课所在周并高亮课块。 */
function NowStrip({ onJump }: { onJump(s: Session): void }) {
  const st = state.value, now = clock.value;
  const cw = ctx.app.schedule.currentWeek();
  // UI4-P3-5：与周视图同一组依赖——调课同步（adjustments）或作息（periods）变化后立即重算，不等下一分钟
  const info = useMemo(() => nowInfo(ctx.app.schedule.next(shIso(now)), now, cw), [now, st.slots, st.calendar, st.adjustments, st.periods, st.prefs.applyAdjustments]);
  const s = info.session;
  if (!s) return st.slots.length ? <p class="now-strip none"><span class="now-title">{info.title}</span></p> : null;
  const on = info.kind === 'now', left = on ? { n: info.minutes, unit: '分钟' } : countdown(info.minutes);
  return (
    <button type="button" class={'now-strip moment ' + info.kind} style={courseVars(courseKey(s.color, s.name))} onClick={() => onJump(s)} aria-label={`${info.label}：${info.title}，${info.sub}`}>
      <span class="now-label">{on && <span class="live-dot" aria-hidden="true" />}{info.label}{on ? '' : ' · ' + info.sub.split(' · ')[0]}</span>
      <span class="now-title">{info.title}</span>
      <span class="now-sub">{[s.place, on ? hm(s.start) + '–' + hm(s.end) : periodsText(s.periods)].filter(Boolean).join(' · ')}</span>
      {left && <span class="now-left num"><b>{left.n}</b>{left.unit}{on ? '后下课' : '后'}</span>}
      {on && <Progress value={info.progress} label="本节课进度" />}
    </button>
  );
}

function GridSkeleton() {
  return (
    <div class="wk wk-skel" aria-busy="true" aria-label="正在加载课表">
      <div class="skel-head">{Array.from({ length: 8 }, (_, i) => <Skeleton w={i ? '70%' : 20} h={12} />)}</div>
      {[[1, 1, 2], [2, 3, 2], [4, 1, 2], [3, 5, 3], [5, 5, 2], [1, 7, 2], [3, 3, 2]].map(([d, p, n]) => (
        <span class="skel skel-block" style={{ '--d': d, '--p': p, '--n': n }} />
      ))}
    </div>
  );
}

function setTermStartSheet() {
  openSheet({ title: '设置开学日期', content: close => <TermStartForm close={() => close()} /> });
}
function TermStartForm({ close }: { close(): void }) {
  const [v, setV] = useState(state.value.calendar?.termStart ?? '');
  const [er, setEr] = useState<string | null>(null);
  return (
    <form class="course-form" onSubmit={async e => {
      e.preventDefault();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) { setEr('请选择第 1 周的周一'); return; }
      try { await ctx.app.schedule.setTermStart(v); toast('已设置开学日期', { kind: 'ok' }); close(); } catch (x) { setEr(errorText(x)); }
    }}>
      <p class="t-footnote ink2">指定第 1 周周一，课表按此排周次。</p>
      <TextField label="第 1 周周一" type="date" value={v} onInput={setV} error={er} />
      <div class="cf-actions"><Button variant="secondary" onClick={close}>取消</Button><Button variant="primary" type="submit">保存</Button></div>
    </form>
  );
}

export default function SchedulePage({ active }: PageProps) {
  const st = state.value, app = ctx.app;
  const cal = st.calendar, total = weekCount(cal, st.slots), termStart = cal?.termStart ?? null;
  const curWeek = termStart ? weekOfDate(termStart, today.value) : null;
  const inTerm = curWeek !== null && curWeek >= 1 && curWeek <= total;
  const [week, setWeek] = useState(() => clampWeek(inTerm ? curWeek! : curWeek && curWeek > total ? total : 1, total));
  const pager = useRef<PagerCtl | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [follow, setFollow] = useState(true);
  const desk = navMode.value === 'sidebar', todayDow = weekdayOf(today.value);
  const [dow, setDow] = useState(todayDow);
  const Day = desk || view.value === 'week' ? null : dayMod.value;

  // 跨周/跨天且用户没手动翻过：跟随今天
  // 已经在今天时什么都不设：effect 晚于渲染执行，多设一次会把连按翻走的那一页拉回来
  useEffect(() => { if (follow && inTerm && (week !== curWeek || dow !== todayDow)) { setWeek(curWeek!); setDow(todayDow); } }, [curWeek, todayDow, follow]);
  // 深链：superjlu://schedule/week/5、superjlu://schedule/today（渲染时读取 intent 以订阅它）
  const pending = intent.value;
  useEffect(() => {
    const d = pending;
    if (!d || d.tab !== 'schedule') return;
    intent.value = null;
    if (d.path[0] === 'week' && /^\d+$/.test(d.path[1] ?? '')) go(clampWeek(+d.path[1]!, total), false);
    else if (d.path[0] === 'today' && inTerm) go(curWeek!, true);
    else if (d.path[0] === 'day' && termStart && /^\d{4}-\d{2}-\d{2}$/.test(d.path[1] ?? '')) { // 搜索结果：手机上直接看那一天，桌面看那一周
      const w = weekOfDate(termStart, d.path[1]!);
      if (w < 1 || w > total) return;
      go(w, false); setDow(weekdayOf(d.path[1]!));
      if (!desk) setView('day', false);
    }
  }, [pending]);

  const go = useCallback((n: number, followToday: boolean) => {
    const w = clampWeek(n, total);
    setWeek(w);
    setFollow(followToday);
    if (followToday) setDow(todayDow);
  }, [total, todayDow]);
  // 按钮 / 方向键翻周：走 WeekPager 的同一套弹簧（到边界时给 warning 触感）
  const flip = useCallback((d: -1 | 1) => { setFollow(false); pager.current?.flip(d); }, []);

  useEffect(() => registerKeys('schedule', e => {
    if (e.key === 'ArrowLeft') { flip(-1); return true; }
    if (e.key === 'ArrowRight') { flip(1); return true; }
    if ((e.key === 't' || e.key === 'T') && inTerm) { go(curWeek!, true); return true; }
    if (e.key === 'n' || e.key === 'N') { openCourseForm({ week }); return true; }
    return false;
  }), [flip, go, inTerm, curWeek, week]);

  // 当周与相邻两周的课程实例（翻周时邻周已画好）；依赖变了整表重算
  const weekCache = useMemo(() => new Map<number, Session[]>(), [st.slots, st.calendar, st.adjustments, st.prefs.applyAdjustments, st.periods]);
  const weekOf = (w: number) => { let v = weekCache.get(w); if (!v) { v = termStart ? app.schedule.week(w) : []; weekCache.set(w, v); } return v; };
  const sessions = weekOf(week);
  const dates = termStart ? weekDates(termStart, week) : null;
  const maxP = maxPeriod(st.periods, sessions);
  const sync = st.sync.schedule;
  const loading = !st.slots.length && sync.status === 'running';
  const userIds = useMemo(() => new Set(st.slots.filter(s => s.source === 'user').map(s => s.id)), [st.slots]);

  const jump = (s: Session) => {
    if (s.week !== week) go(s.week, s.week === curWeek);
    setHighlight(s.slotId + s.date);
    setTimeout(() => setHighlight(null), 1600);
  };

  const moreMenu = async (anchor: Element) => {
    const v = await openMenu(anchor, [
      { value: 'add', label: '添加课程', icon: 'plus', ...(desk ? { hint: 'N' } : {}) },
      ...(inTerm && week !== curWeek ? [{ value: 'today', label: '回到本周', icon: 'schedule' as const, ...(desk ? { hint: 'T' } : {}) }] : []),
      { value: 'adj', label: st.prefs.applyAdjustments ? '按教务原始安排显示' : '显示调课/停课', icon: 'swap' },
      { value: 'term', label: '设置开学日期', icon: 'clock' },
      ...(hasCap('file-save') ? [{ value: 'ics', label: '导出到日历（.ics）', icon: 'download' as const }] : []),
      ...(st.account ? [{ value: 'sync', label: '同步课表', icon: 'sync' as const, ...(desk ? { hint: '⌘R' } : {}) }] : []),
    ], '课表操作');
    if (v === 'add') openCourseForm({ week });
    else if (v === 'today') go(curWeek!, true);
    else if (v === 'term') setTermStartSheet();
    else if (v === 'sync') void runCommand('sync');
    else if (v === 'adj') { const on = !st.prefs.applyAdjustments; await app.settings.set('applyAdjustments', on); toast(on ? '已开启，调课会显示在课表上' : '已关闭，课表按教务原始安排显示'); }
    else if (v === 'ics') {
      try {
        const skipped: string[] = [];
        const ics = app.schedule.exportIcs({ reminderMinutes: st.prefs.classReminderMinutes ?? 0, onSkipped: s => skipped.push(s.name) }); // 关 = 0（省略时核心默认 15 分钟，C8-6）
        const r = await ctx.host.file.save({ name: safeFileName('SuperJLU-' + (cal?.termId ?? '课表'), 'ics'), mime: 'text/calendar', data: btoa(unescape(encodeURIComponent(ics))) });
        const note = icsSkippedNote(skipped); // core-B6：缺上课时间的课不写入日历，要说出来
        if (r !== 'cancelled') toast(note ?? (r === 'shared' ? '已打开分享' : '已导出日历文件'), note ? { ms: 8000 } : { kind: 'ok' });
      } catch (e) { toast(errorText(e), { kind: 'error' }); }
    }
  };

  // 日视图：把“天”当页码交给同一个翻页器（第 1 周周一 = 1）
  const dayN = (week - 1) * 7 + dow, day = dates?.[dow - 1] ?? '';
  const goDay = (n: number) => { const w = Math.ceil(n / 7), d = n - (w - 1) * 7; setWeek(w); setDow(d); setFollow(w === curWeek && d === todayDow); };
  const pickView = (v: 'week' | 'day') => { if (v === 'week' && week === curWeek) setFollow(true); setView(v); };
  const range = dates ? `${monthDay(dates[0]!)} – ${monthDay(dates[6]!)}` : '', cur = Day ? day === today.value : week === curWeek;
  const rel = !inTerm ? (curWeek !== null && curWeek > total ? '学期已结束' : curWeek !== null && curWeek < 1 ? '尚未开学' : '') : week === curWeek ? '本周' : week === curWeek! + 1 ? '下周' : week === curWeek! - 1 ? '上周' : '';

  const away = inTerm && (Day ? day !== today.value : week !== curWeek), backText = Day ? '回到今天' : '回到本周';
  const hasGrid = st.slots.length > 0 && !!termStart;
  const pickWeek = async (e: Event) => {
    const v = await openMenu(e.currentTarget as Element, Array.from({ length: total }, (_, i) => ({ value: i + 1, label: `第 ${i + 1} 周`, checked: i + 1 === week, hint: termStart ? monthDay(addDays(termStart, i * 7)) + (i + 1 === curWeek ? ' · 本周' : '') : '' })), '选择周次');
    if (v) go(v, v === curWeek);
  };
  const header = (
    <PageHeader
      title={hasGrid ? <button type="button" class="wk-title" aria-label={`第 ${week} 周，选择周次`} onClick={pickWeek}>第 {week} 周<Icon name="chevron-down" size="sm" /></button> : '课表'}
      subtitle={hasGrid ? <>{Day ? monthDay(day) + ' ' + weekdayLabel(dow) : range}{(Day ? day === today.value : rel) && <span class={cur ? 'rel cur' : 'rel'}> · {Day ? '今天' : rel}</span>}</> : undefined}
      actions={hasGrid ? (
        <>
          {desk && away && <Button size="sm" class="today-btn" onClick={() => go(curWeek!, true)}>{backText}</Button>}
          {desk && <IconButton icon="chevron-left" label="上一周" onClick={() => flip(-1)} disabled={week <= 1} />}
          {desk && <IconButton icon="chevron-right" label="下一周" onClick={() => flip(1)} disabled={week >= total} />}
          {!desk && <Segmented label="视图" size="sm" value={Day ? 'day' : 'week'} onChange={pickView} options={[{ value: 'week', label: '周' }, { value: 'day', label: '日' }]} />}
          <IconButton icon="dots" label="更多课表操作" onClick={e => moreMenu(e.currentTarget as Element)} />
        </>
      ) : undefined} />
  );

  let body;
  if (loading) body = <div class="grid-card"><GridSkeleton /></div>;
  else if (!st.slots.length) body = (
      <EmptyState icon="schedule" title="还没有课表"
        actions={<>
          {!st.account && <Button variant="primary" icon="user" onClick={() => openLoginLazy()}>登录并同步</Button>}
          {st.account && <Button variant="primary" icon="sync" onClick={() => runCommand('sync')}>同步课表</Button>}
          <Button variant="secondary" icon="plus" onClick={() => openCourseForm({ week })}>手动添加</Button>
          {!st.account && !st.demo && <Button variant="plain" onClick={() => app.demo.enter()}>先看看演示</Button>}
        </>}>
        {st.account ? '点「同步课表」从教务读取本学期课程；读不到时也可以手动添加。' : '登录后会从教务自动同步本学期课表，也可以先手动添加课程，或看看演示数据。'}
      </EmptyState>
  );
  else if (!termStart) body = (
      <EmptyState icon="clock" title="还不知道开学日期" actions={<Button variant="primary" onClick={setTermStartSheet}>设置开学日期</Button>}>
        已有 {st.slots.length} 门课程安排。设置第 1 周的周一后，就能按周查看课表。
      </EmptyState>
  );
  else if (Day) body = (
    <>
      <Day.DayStrip dates={dates!} dow={dow} sessions={sessions} onPick={d => goDay((week - 1) * 7 + d)} />
      <WeekPager week={dayN} total={total * 7} ctl={pager} onCommit={goDay} render={n => {
        const w = Math.ceil(n / 7), d = n - (w - 1) * 7;
        return <Day.DayAgenda date={weekDates(termStart, w)[d - 1]!} sessions={weekOf(w)} onOpen={s => openCourseDetail(s, w)} onAdd={() => openCourseForm({ week: w, seed: { weekday: d as 1, periods: [1, 2], weeks: [w] } })} />;
      }} />
    </>
  );
  else body = (
    <div class="grid-card">
      <WeekPager week={week} total={total} ctl={pager} onCommit={w => { setFollow(w === curWeek); setWeek(w); }} render={(w, cur) => (
        <WeekGrid week={w} dates={weekDates(termStart, w)} today={today.value} now={clock.value} sessions={weekOf(w)} periods={st.periods} maxP={maxP} highlight={cur ? highlight : null} userIds={userIds}
          {...(desk ? {} : { onDay: (d: number) => { goDay((w - 1) * 7 + d); setView('day', false); } })}
          onOpen={s => openCourseDetail(s, w)} onAdd={seed => { haptic('medium'); openCourseForm({ week: w, seed }); }} />
      )} />
      {!sessions.length && <p class="wk-none t-footnote ink2" role="status">第 {week} 周没有课 · 双击{hasCap('haptics') ? '或长按' : ''}空白格可以添加</p>}
    </div>
  );

  return (
    <div class="page schedule" data-active={active ? '' : undefined}>
      {header}
      {sync.status === 'error' && sync.error && (
        <Banner kind={sync.error.code === 'offline' ? 'offline' : 'warn'} title={sync.error.code === 'session-expired' ? '登录已过期' : '课表同步失败'}
          action={sync.error.code === 'session-expired' ? { label: '重新登录', run: () => openLoginLazy({ reason: 'expired' }) } : st.account ? { label: '重试', run: () => { app.sync.module('schedule').catch(e => toast(errorText(e), { kind: 'error' })); } } : undefined}>
          {sync.error.message}
        </Banner>
      )}
      {sync.status === 'running' && st.slots.length > 0 && <div class="sync-line" role="status" aria-label="正在同步课表"><Progress value={null} /></div>}
      {hasGrid && !Day && <NowStrip onJump={jump} />}
      {body}
      {hasGrid && !desk && away && <button type="button" class="btn btn-primary today-btn float" onClick={() => go(curWeek!, true)}><Icon name={week > curWeek! || (week === curWeek && dow > todayDow) ? 'chevron-left' : 'chevron-right'} size="sm" /><span class="btn-label">{backText}</span></button>}
    </div>
  );
}
