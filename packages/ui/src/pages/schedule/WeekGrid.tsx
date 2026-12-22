// 周视图网格：节次 × 星期；今天高亮、当前时间线、重叠课并排、调/停/自标记；
// 手势：双击/双击触摸/长按空白格加课（修 ui-B1）。横向翻周（触摸拖动、触控板）由外层 WeekPager 跟手处理，这里只在横向拖动开始时取消长按。
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Period, Session } from '../../types.ts';
import { blankSeed, cellKey, courseKey, courseVars, dragAxis, isCancelled, nowLine, occupied, phaseOf, placeSessions, type BlankSeed, type Placed } from './logic.ts';
import { WEEKDAY_CN, shortDate, hm, shMinutes } from '../../app/time.ts';

export interface WeekGridProps {
  week: number; dates: string[] | null; today: string; now: Date; sessions: Session[]; periods: Period[]; maxP: number;
  highlight?: string | null; userIds?: ReadonlySet<string>;
  onOpen(s: Session): void; onAdd(seed: BlankSeed): void; onHint?(kind: 'mouse' | 'touch'): void;
  /** 给了就把表头变成按钮：点星期进入那一天（手机） */
  onDay?(weekday: number): void;
}

const LONG_PRESS_MS = 500, DOUBLE_TAP_MS = 350;

/** 表头日期：只显示日（「26」）；今天是黑色实心圆里的日。月份在页头副标题里。 */
function HeadDate({ date, today }: { date: string; today: boolean }) {
  const sd = shortDate(date), day = sd.slice(sd.indexOf('/') + 1);
  return <span class={'hdate num' + (today ? ' on' : '')}>{today && <span class="vh">今天，</span>}{day}</span>;
}

export function WeekGrid(p: WeekGridProps) {
  const ref = useRef<HTMLDivElement>(null);
  const g = useRef<{ id: number; x: number; y: number; t: number; type: string; cell: HTMLElement | null; axis: 'x' | 'y' | null; timer: ReturnType<typeof setTimeout> | undefined; fired: boolean } | null>(null);
  const lastTap = useRef<{ key: string; t: number } | null>(null);
  // 触摸打开表单后吞掉这次触摸合成的 click（否则会落在刚弹出的 sheet 遮罩上把它关掉）
  const swallow = useRef(false);
  const [hint, setHint] = useState<string | null>(null);
  const hintTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const occ = occupied(p.sessions);
  const placed = placeSessions(p.sessions);
  const todayIdx = p.dates ? p.dates.indexOf(p.today) : -1;
  const weekend = [6, 7].map(d => placed.some(x => x.weekday === d));
  const inClass = p.sessions.some(s => s.date === p.today && !isCancelled(s) && phaseOf(s, p.now.getTime()) === 'now');
  const line = todayIdx >= 0 && !inClass ? nowLine(p.periods, shMinutes(p.now)) : null;

  const seedFor = (el: HTMLElement | null): BlankSeed | null => {
    if (!el?.dataset.d) return null;
    return blankSeed(+el.dataset.d, +el.dataset.p!, occ, p.week, p.maxP);
  };
  const showHint = (el: HTMLElement, kind: 'mouse' | 'touch') => {
    const k = el.dataset.d + '-' + el.dataset.p;
    setHint(k + ':' + kind);
    clearTimeout(hintTimer.current);
    hintTimer.current = setTimeout(() => setHint(null), 1800);
    p.onHint?.(kind);
  };
  const add = (el: HTMLElement | null) => { const s = seedFor(el); if (s) { setHint(null); p.onAdd(s); } };
  const cellOf = (t: EventTarget | null) => (t as Element | null)?.closest?.('.cell') as HTMLElement | null;

  const down = (e: PointerEvent) => {
    if (e.button !== 0 || !e.isPrimary) { if (g.current) { clearTimeout(g.current.timer); g.current = null; } return; }
    const cell = cellOf(e.target);
    const st = { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp, type: e.pointerType, cell, axis: null as 'x' | 'y' | null, timer: undefined as ReturnType<typeof setTimeout> | undefined, fired: false };
    if (cell && e.pointerType !== 'mouse' && seedFor(cell)) st.timer = setTimeout(() => { st.fired = true; swallow.current = true; add(cell); }, LONG_PRESS_MS);
    g.current = st;
  };
  const move = (e: PointerEvent) => {
    const s = g.current;
    if (!s || e.pointerId !== s.id) return;
    const dx = e.clientX - s.x, dy = e.clientY - s.y;
    if (!s.axis) s.axis = dragAxis(dx, dy);
    if (s.axis) clearTimeout(s.timer);
  };
  const up = (e: PointerEvent) => {
    const s = g.current;
    if (!s || e.pointerId !== s.id) return;
    g.current = null;
    clearTimeout(s.timer);
    if (s.fired) return;
    const dx = e.clientX - s.x, dy = e.clientY - s.y;
    if (Math.abs(dx) > 10 || Math.abs(dy) > 10 || !s.cell || s.type === 'mouse') return;
    // 触摸：同一格 350 ms 内点两次 = 加课；点一次 = 提示
    const key = s.cell.dataset.d + '-' + s.cell.dataset.p, now = e.timeStamp;
    if (lastTap.current && lastTap.current.key === key && now - lastTap.current.t < DOUBLE_TAP_MS) { lastTap.current = null; swallow.current = true; add(s.cell); }
    else { lastTap.current = { key, t: now }; if (seedFor(s.cell)) showHint(s.cell, 'touch'); }
  };
  const cancel = () => { if (g.current) { clearTimeout(g.current.timer); g.current = null; } };

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onTouchEnd = (e: TouchEvent) => { if (swallow.current) { swallow.current = false; if (e.cancelable) e.preventDefault(); } };
    el.addEventListener('touchend', onTouchEnd, { passive: false });
    return () => el.removeEventListener('touchend', onTouchEnd);
  }, []);

  const rows = `var(--hdr) repeat(${p.maxP}, var(--row))`;
  const cells = [];
  for (let per = 1; per <= p.maxP; per++) {
    const pt = p.periods.find(x => x.n === per);
    cells.push(
      <div class={'pcell' + (per === 4 || per === 8 ? ' brk' : '')} style={{ gridRow: per + 1, gridColumn: 1 }} aria-hidden="true">
        <span class="pnum num">{per}</span>{pt && <span class="ptime num">{pt.start}</span>}
      </div>,
    );
    for (let d = 1; d <= 7; d++) {
      const k = cellKey(d, per), taken = occ.has(k), h = hint?.startsWith(k + ':');
      cells.push(<div class={'cell' + (taken ? ' taken' : '') + (per === 4 || per === 8 ? ' brk' : '') + (h ? ' hint' : '')} data-d={d} data-p={per} style={{ gridRow: per + 1, gridColumn: d + 1 }} data-hint={h ? (hint!.endsWith('touch') ? '再点一次或长按添加' : '双击添加课程') : undefined} />);
    }
  }
  return (
    <div class="wk" ref={ref} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={cancel}
      onDblClick={e => { const c = cellOf(e.target); if (c && !(e.target as Element).closest('.course')) { e.preventDefault(); add(c); } }}
      onClick={e => { const c = cellOf(e.target); if (c && (e as MouseEvent).detail === 1 && seedFor(c) && !matchMedia('(pointer: coarse)').matches) showHint(c, 'mouse'); }}
      onContextMenu={e => { if (cellOf(e.target) && (g.current?.type ?? 'mouse') !== 'mouse') e.preventDefault(); }}>
        {/* UI4-P3-4：不声明 role=grid（没有 row/gridcell，也没有方向键漫游，读屏按表格模式找不到单元格反而更糟）；
            作为一组按钮呈现，每个课块的名称自带星期与节次 */}
        <div class="wk-grid" data-sat={weekend[0] ? '1' : '0'} data-sun={weekend[1] ? '1' : '0'} style={{ gridTemplateRows: rows }} role="group" aria-label={`第 ${p.week} 周课表`}>
          <div class="hcell corner" style={{ gridRow: 1, gridColumn: 1 }} aria-hidden="true" />
          {WEEKDAY_CN.map((w, i) => {
            const H = p.onDay ? 'button' : 'div';
            return (
              <H class={'hcell' + (i === todayIdx ? ' today' : '')} data-d={i + 1} style={{ gridRow: 1, gridColumn: i + 2 }} {...(p.onDay ? { type: 'button' as const, title: '查看这一天', onClick: () => p.onDay!(i + 1) } : {})}>
                <span class="hday"><span class="vh">周</span>{w}</span>{p.dates && <HeadDate date={p.dates[i]!} today={i === todayIdx} />}
              </H>
            );
          })}
          {todayIdx >= 0 && <div class="today-col" data-d={todayIdx + 1} style={{ gridRow: `1 / ${p.maxP + 2}`, gridColumn: todayIdx + 2 }} aria-hidden="true" />}
          {cells}
          {placed.map(x => <Block key={x.s.slotId} x={x} periods={p.periods} highlight={p.highlight === x.s.slotId + x.s.date} user={p.userIds?.has(x.s.slotId) ?? false} now={p.now.getTime()} onOpen={p.onOpen} />)}
          {line !== null && todayIdx >= 0 && (
            <div class="now-wrap" data-d={todayIdx + 1} style={{ gridRow: `2 / ${p.maxP + 2}`, gridColumn: todayIdx + 2 }} aria-hidden="true">
              <div class="now-line" style={{ top: `calc(${line} * var(--row))` }} />
            </div>
          )}
        </div>
    </div>
  );
}

function Block({ x, periods, highlight, user, now, onOpen }: { x: Placed; periods: Period[]; highlight: boolean; user: boolean; now: number; onOpen(s: Session): void }) {
  const s = x.s, key = courseKey(s.color, s.name), cancelled = isCancelled(s);
  const mark = cancelled ? '停' : s.adjusted?.kind === 'moved' || s.adjusted?.kind === 'added' ? '调' : user ? '自' : null;
  const span = x.to - x.from + 1, phase = cancelled ? 'next' : phaseOf(s, now);
  const t0 = hm(s.start) || periods.find(p => p.n === x.from)?.start || '', t1 = hm(s.end) || periods.find(p => p.n === x.to)?.end || '';
  return (
    <button type="button" class={'course' + (cancelled ? ' cancelled' : '') + (mark === '调' ? ' moved' : '') + (highlight ? ' pulse' : '') + (phase === 'next' ? '' : ' is-' + phase) + (span <= 1 ? ' short' : '')} data-c={key} data-d={x.weekday}
      style={{ gridRow: `${x.from + 1} / ${x.to + 2}`, gridColumn: x.weekday + 1, ...courseVars(key), '--i': x.col, '--n': x.cols }}
      aria-label={`周${WEEKDAY_CN[x.weekday - 1] ?? ''} 第 ${x.from === x.to ? x.from : x.from + '–' + x.to} 节 ${s.name}，${t0}–${t1}${s.place ? '，' + s.place : ''}${cancelled ? '，本周停课' : mark === '调' ? '，调课' : mark === '自' ? '，你添加的课' : ''}${phase === 'now' ? '，正在上' : ''}`}
      onClick={e => { e.stopPropagation(); onOpen(s); }}>
      <span class="c-name">{s.name}</span>
      {s.place && <span class={'c-place' + (/\d/.test(s.place) ? '' : ' even')}>{s.place}</span>}
      {span >= 3 && t0 && <span class="c-time num">{t0}–{t1}</span>}
      {mark && <span class={'c-mark ' + (mark === '停' ? 'bad' : mark === '调' ? 'warn' : 'own')} aria-hidden="true">{mark}</span>}
    </button>
  );
}
