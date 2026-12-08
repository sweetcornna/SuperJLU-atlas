// 周视图网格：节次 × 星期；今天高亮、当前时间线、重叠课并排、调/停/自标记；
// 手势：明确的横向快划翻周（轻扫/斜划/竖滑不触发，竖向交给浏览器滚动）、双击/双击触摸/长按空白格加课（修 ui-B1）、触控板横向滚动翻周。
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Period, Session } from '../../types.ts';
import { blankSeed, cellKey, courseKey, dragAxis, isCancelled, nowLine, occupied, placeSessions, swipeDecision, type BlankSeed, type Placed } from './logic.ts';
import { WEEKDAY_CN, shortDate, hm } from '../../app/time.ts';

export interface WeekGridProps {
  week: number; dates: string[] | null; today: string; nowMinutes: number; sessions: Session[]; periods: Period[]; maxP: number;
  highlight?: string | null; dir?: -1 | 0 | 1; userIds?: ReadonlySet<string>;
  onFlip(d: -1 | 1): void; onOpen(s: Session): void; onAdd(seed: BlankSeed): void; onHint?(kind: 'mouse' | 'touch'): void;
}

const LONG_PRESS_MS = 500, DOUBLE_TAP_MS = 350;

/** 表头日期：常规显示「10/26」「今天」；大字号只显示日（「26」，今天也是日 + 强调底），见 schedule.css 的 .hd-pre / .hd-alt（UI4-P2-5） */
function HeadDate({ date, today }: { date: string; today: boolean }) {
  const sd = shortDate(date), cut = sd.indexOf('/') + 1, day = sd.slice(cut);
  return today
    ? <span class="hdate num"><span class="hd-pre">今天</span><span class="hd-alt">{day}</span></span>
    : <span class="hdate num"><span class="hd-pre">{sd.slice(0, cut)}</span>{day}</span>;
}

export function WeekGrid(p: WeekGridProps) {
  const ref = useRef<HTMLDivElement>(null), track = useRef<HTMLDivElement>(null);
  const g = useRef<{ id: number; x: number; y: number; t: number; type: string; cell: HTMLElement | null; axis: 'x' | 'y' | null; timer: ReturnType<typeof setTimeout> | undefined; fired: boolean } | null>(null);
  const lastTap = useRef<{ key: string; t: number } | null>(null);
  const wheel = useRef({ acc: 0, last: 0, flip: -Infinity });
  // 触摸打开表单后吞掉这次触摸合成的 click（否则会落在刚弹出的 sheet 遮罩上把它关掉）
  const swallow = useRef(false);
  const [hint, setHint] = useState<string | null>(null);
  const hintTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const occ = occupied(p.sessions);
  const placed = placeSessions(p.sessions);
  const todayIdx = p.dates ? p.dates.indexOf(p.today) : -1;
  const weekend = [6, 7].map(d => placed.some(x => x.weekday === d));
  const line = todayIdx >= 0 ? nowLine(p.periods, p.nowMinutes) : null;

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
  const resetTrack = () => { const t = track.current; if (t) { t.style.transition = ''; t.style.transform = ''; } };

  const down = (e: PointerEvent) => {
    if (e.button !== 0 || !e.isPrimary) { if (g.current) { clearTimeout(g.current.timer); g.current = null; resetTrack(); } return; }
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
    if (s.axis === 'x' && s.type !== 'mouse' && track.current) {
      const r = Math.sign(dx) * Math.min(56, Math.abs(dx) * 0.3);
      track.current.style.transition = 'none';
      track.current.style.transform = `translateX(${r}px)`;
    }
  };
  const up = (e: PointerEvent) => {
    const s = g.current;
    if (!s || e.pointerId !== s.id) return;
    g.current = null;
    clearTimeout(s.timer);
    resetTrack();
    if (s.fired) return;
    const dx = e.clientX - s.x, dy = e.clientY - s.y, dt = e.timeStamp - s.t;
    if (s.type !== 'mouse') {
      const d = swipeDecision(dx, dy, dt, ref.current?.clientWidth ?? innerWidth);
      if (d) { lastTap.current = null; p.onFlip(d); return; }
    }
    if (Math.abs(dx) > 10 || Math.abs(dy) > 10 || !s.cell || s.type === 'mouse') return;
    // 触摸：同一格 350 ms 内点两次 = 加课；点一次 = 提示
    const key = s.cell.dataset.d + '-' + s.cell.dataset.p, now = e.timeStamp;
    if (lastTap.current && lastTap.current.key === key && now - lastTap.current.t < DOUBLE_TAP_MS) { lastTap.current = null; swallow.current = true; add(s.cell); }
    else { lastTap.current = { key, t: now }; if (seedFor(s.cell)) showHint(s.cell, 'touch'); }
  };
  const cancel = () => { if (g.current) { clearTimeout(g.current.timer); g.current = null; } resetTrack(); };

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // 触控板横向滚动翻周（桌面）：累计 deltaX，超过阈值且冷却 700 ms
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaX) < Math.abs(e.deltaY) * 1.5 || e.ctrlKey) return;
      e.preventDefault();
      const w = wheel.current, t = e.timeStamp;
      if (t - w.last > 250) w.acc = 0;
      w.last = t; w.acc += e.deltaX;
      if (Math.abs(w.acc) > 140 && t - w.flip > 700) { w.flip = t; const d = w.acc > 0 ? 1 : -1; w.acc = 0; p.onFlip(d); }
    };
    const onTouchEnd = (e: TouchEvent) => { if (swallow.current) { swallow.current = false; if (e.cancelable) e.preventDefault(); } };
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: false });
    return () => { el.removeEventListener('wheel', onWheel); el.removeEventListener('touchend', onTouchEnd); };
  }, [p.onFlip]);

  const cols = `var(--pcol) repeat(5, minmax(0, 1fr)) ${weekend.map(w => (w ? 'minmax(0, 1fr)' : 'minmax(0, .62fr)')).join(' ')}`;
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
      <div class={'wk-track' + (p.dir ? (p.dir > 0 ? ' from-right' : ' from-left') : '')} ref={track} key={p.week}>
        {/* UI4-P3-4：不声明 role=grid（没有 row/gridcell，也没有方向键漫游，读屏按表格模式找不到单元格反而更糟）；
            作为一组按钮呈现，每个课块的名称自带星期与节次 */}
        <div class="wk-grid" style={{ gridTemplateColumns: cols, gridTemplateRows: rows }} role="group" aria-label={`第 ${p.week} 周课表`}>
          <div class="hcell corner" style={{ gridRow: 1, gridColumn: 1 }} aria-hidden="true">{p.dates ? <span class="t-caption ink3">{+p.dates[0]!.slice(5, 7)}月</span> : null}</div>
          {WEEKDAY_CN.map((w, i) => (
            <div class={'hcell' + (i === todayIdx ? ' today' : '')} style={{ gridRow: 1, gridColumn: i + 2 }}>
              <span class="hday"><span class="hd-pre">周</span>{w}</span>{p.dates && <HeadDate date={p.dates[i]!} today={i === todayIdx} />}
            </div>
          ))}
          {todayIdx >= 0 && <div class="today-col" style={{ gridRow: `1 / ${p.maxP + 2}`, gridColumn: todayIdx + 2 }} aria-hidden="true" />}
          {cells}
          {placed.map(x => <Block key={x.s.slotId} x={x} periods={p.periods} highlight={p.highlight === x.s.slotId + x.s.date} user={p.userIds?.has(x.s.slotId) ?? false} onOpen={p.onOpen} />)}
          {line !== null && todayIdx >= 0 && (
            <div class="now-wrap" style={{ gridRow: `2 / ${p.maxP + 2}`, gridColumn: todayIdx + 2 }} aria-hidden="true">
              <div class="now-line" style={{ top: `calc(${line} * var(--row))` }} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function Block({ x, periods, highlight, user, onOpen }: { x: Placed; periods: Period[]; highlight: boolean; user: boolean; onOpen(s: Session): void }) {
  const s = x.s, key = courseKey(s.color, s.name), cancelled = isCancelled(s);
  const mark = cancelled ? '停' : s.adjusted?.kind === 'moved' || s.adjusted?.kind === 'added' ? '调' : user ? '自' : null;
  const span = x.to - x.from + 1;
  const t0 = hm(s.start) || periods.find(p => p.n === x.from)?.start || '', t1 = hm(s.end) || periods.find(p => p.n === x.to)?.end || '';
  return (
    <button type="button" class={'course' + (cancelled ? ' cancelled' : '') + (mark === '调' ? ' moved' : '') + (highlight ? ' pulse' : '') + (span <= 1 ? ' short' : '')} data-c={key}
      style={{ gridRow: `${x.from + 1} / ${x.to + 2}`, gridColumn: x.weekday + 1, '--c': `var(--${key})`, '--c-ink': `var(--${key}-ink)`, '--c-bar': `var(--${key}-bar)`, '--i': x.col, '--n': x.cols }}
      aria-label={`周${WEEKDAY_CN[x.weekday - 1] ?? ''} 第 ${x.from === x.to ? x.from : x.from + '–' + x.to} 节 ${s.name}，${t0}–${t1}${s.place ? '，' + s.place : ''}${cancelled ? '，本周停课' : mark === '调' ? '，调课' : mark === '自' ? '，你添加的课' : ''}`}
      onClick={e => { e.stopPropagation(); onOpen(s); }}>
      <span class="c-name">{s.name}</span>
      {s.place && <span class="c-place">{s.place}</span>}
      {span >= 3 && t0 && <span class="c-time num">{t0}–{t1}</span>}
      {mark && <span class={'c-mark ' + (mark === '停' ? 'bad' : mark === '调' ? 'warn' : 'own')} aria-hidden="true">{mark}</span>}
    </button>
  );
}
