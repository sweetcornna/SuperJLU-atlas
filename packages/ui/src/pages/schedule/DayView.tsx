// 日视图（手机）：上方一条星期，下面是这一天的日程——课、考试、空档；空档可以直接去查空教室。按需加载，不进首屏。
import type { Exam, Session } from '../../types.ts';
import { clock, state } from '../../app/context.ts';
import { openDeepLink } from '../../app/nav.ts';
import { WEEKDAY_CN, hm, monthDay, shDate } from '../../app/time.ts';
import { Icon } from '../../components/Icon.tsx';
import { examView } from '../exams/logic.ts';
import { adoptCss } from '../login/css.ts';
import { agenda, courseKey, courseVars, isCancelled, periodsText, phaseOf, spanText } from './logic.ts';
import css from './day.css' with { type: 'text' };

adoptCss('day', css as string);

/** 星期条：每天下面的圆点是当天各门课的颜色。 */
export function DayStrip({ dates, dow, sessions, onPick }: { dates: string[]; dow: number; sessions: readonly Session[]; onPick(dow: number): void }) {
  const today = shDate(clock.value);
  return (
    <div class="day-strip" role="group" aria-label="选择日期">
      {dates.map((d, i) => {
        const keys = [...new Set(sessions.filter(s => s.date === d && !isCancelled(s)).map(s => courseKey(s.color, s.name)))];
        return (
          <button type="button" key={d} class={'ds-day' + (d === today ? ' today' : '')} aria-pressed={i + 1 === dow ? 'true' : 'false'} onClick={() => onPick(i + 1)}>
            <span class="t-caption"><span class="vh">周</span>{WEEKDAY_CN[i]}</span>
            <b class="num">{d === today && <span class="vh">今天，</span>}{+d.slice(8)}</b>
            <span class="ds-dots" aria-hidden="true">{keys.slice(0, 4).map(k => <i style={courseVars(k)} />)}</span>
          </button>
        );
      })}
    </div>
  );
}

function ExamItem({ e }: { e: Exam }) {
  const v = examView(e, clock.value);
  return (
    <li class="ag-item">
      <span class="ag-time num">{v.start === null ? '' : hm(e.start!)}</span>
      <button type="button" class="ag-card ag-exam" onClick={() => openDeepLink('superjlu://exams')}>
        <span class="ag-tag">考试</span><span class="ag-name">{e.name}</span><span class="ag-sub">{[v.when.replace(/^\S+ \S+ (· )?/, ''), e.place, e.seat && '座位 ' + e.seat].filter(Boolean).join(' · ')}</span>
      </button>
    </li>
  );
}

export function DayAgenda({ date, sessions, onOpen, onAdd }: { date: string; sessions: readonly Session[]; onOpen(s: Session): void; onAdd(): void }) {
  const st = state.value, now = clock.value, t = now.getTime(), today = shDate(now);
  const items = agenda(sessions.filter(s => s.date === date)), exams = st.exams.filter(e => e.date === date);
  const canFind = !!st.account && !st.demo && date >= today;
  if (!items.length && !exams.length) return (
    <div class="ag-empty">
      <p class="t-title3">{date === today ? '今天没有课' : monthDay(date) + '没有课'}</p>
      <button type="button" class="btn btn-secondary btn-sm" onClick={onAdd}><Icon name="plus" size="sm" /><span class="btn-label">添加课程</span></button>
    </div>
  );
  return (
    <ol class="agenda">
      {exams.map(e => <ExamItem key={e.id} e={e} />)}
      {items.map(x => {
        if (x.kind === 'gap') return (
          <li class="ag-item ag-gap" key={'g' + x.from}>
            <span class="ag-time" /><span class="ag-free">空 {spanText(x.minutes)}</span>
            {canFind && <button type="button" class="ag-find" onClick={() => openDeepLink(`superjlu://rooms/find/${date}/${x.from}-${x.to}`)}>找空教室</button>}
          </li>
        );
        const s = x.s, off = isCancelled(s), ph = off ? 'next' : phaseOf(s, t), adj = s.adjusted;
        return (
          <li class={'ag-item is-' + ph} key={s.slotId + s.periods[0]}>
            <span class="ag-time num">{hm(s.start)}<small>{hm(s.end)}</small></span>
            <button type="button" class={'ag-card' + (off ? ' cancelled' : '')} style={courseVars(courseKey(s.color, s.name))} onClick={() => onOpen(s)}>
              {(off || ph === 'now' || adj) && <span class="ag-tag">{off ? '停课' : ph === 'now' ? '正在上' : '调课'}</span>}
              <span class="ag-name">{s.name}</span>
              <span class="ag-sub">{[s.place, periodsText(s.periods), s.teacher].filter(Boolean).join(' · ')}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}
