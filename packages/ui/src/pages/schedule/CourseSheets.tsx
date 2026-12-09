// 课程详情 sheet 与 添加/修改 表单 sheet。
import { useState } from 'preact/hooks';
import type { CourseSlot, OverlayOp, Period, Session } from '../../types.ts';
import { ctx, state, haptic, scopeOf } from '../../app/context.ts';
import { toast, errorText } from '../../app/toast.ts';
import { openSheet, confirmDialog, Button, Badge, Icon, TextField, Segmented } from '../../components/index.ts';
import { weekdayLabel, weekdayOf, WEEKDAY_CN, monthDay, hm } from '../../app/time.ts';
import { courseKey, periodsText, timeRange, weeksText } from './logic.ts';
import { adoptCss } from '../login/css.ts';
import sharedCss from '../login/shared.css' with { type: 'text' };
import sheetsCss from './sheets.css' with { type: 'text' };

adoptCss('pages-b', sharedCss as string);
adoptCss('course-sheets', sheetsCss as string);

/**
 * UI8-1：核心只保留最近一笔撤销记录。撤销提示用同一个 key 原位替换（旧提示连同撤销按钮一起换掉）；
 * 按钮另按代次核对：新修改提交中旧按钮失效，提交失败才恢复（核心的撤销记录仍是旧的那笔）。
 * UI9-1：撤销记录属于发起时的档案与学期——换了档案或学期，提示由 main.tsx 收起，淡出中点到也不执行。
 */
let undoGen = 0;
async function run(op: OverlayOp, done: string) {
  const prev = undoGen, gen = ++undoGen, scope = scopeOf(state.peek());
  try {
    await ctx.app.schedule.overlay(op);
    haptic('success');
    toast(done, { kind: 'ok', key: 'overlay-undo', action: { label: '撤销', run: async () => {
      if (gen !== undoGen || scope !== scopeOf(state.peek())) return;
      try { await ctx.app.schedule.overlay({ op: 'undo' }); toast('已撤销'); } catch (e) { toast(errorText(e), { kind: 'error' }); }
    } } });
    return true;
  } catch (e) { if (undoGen === gen) undoGen = prev; haptic('error'); toast(errorText(e), { kind: 'error' }); return false; }
}

function Detail({ s, week, close }: { s: Session; week: number; close: () => void }) {
  const st = state.value;
  const slot = st.slots.find(x => x.id === s.slotId);
  const cancelled = s.adjusted?.kind === 'cancelled';
  const key = courseKey(s.color, s.name);
  const time = hm(s.start) && hm(s.end) ? `${hm(s.start)}–${hm(s.end)}` : timeRange(st.periods, s.periods);
  return (
    <div class="course-detail" style={{ '--c': `var(--${key})`, '--c-ink': `var(--${key}-ink)`, '--c-bar': `var(--${key}-bar)` }}>
      <div class="cd-tags">
        {slot?.source === 'user' && <Badge>你添加的课</Badge>}
        {s.adjusted?.kind === 'moved' && <Badge tone="warn">调课</Badge>}
        {s.adjusted?.kind === 'added' && <Badge tone="warn">补课</Badge>}
        {cancelled && <Badge tone="bad">本周停课</Badge>}
        {!slot && !s.adjusted && <Badge>教务课表</Badge>}
      </div>
      <dl class="cd-rows">
        <div><dt><Icon name="clock" size="sm" label="时间" /></dt><dd><span>{weekdayLabel(weekdayOf(s.date))} {periodsText(s.periods)}</span><span class="ink2 num"> · {time} · {monthDay(s.date)}</span></dd></div>
        {s.place && <div><dt><Icon name="pin" size="sm" label="地点" /></dt><dd>{s.place}</dd></div>}
        {s.teacher && <div><dt><Icon name="user" size="sm" label="教师" /></dt><dd>{s.teacher}</dd></div>}
        {slot && <div><dt><Icon name="schedule" size="sm" label="周次" /></dt><dd>{weeksText(slot.weeks)}</dd></div>}
        {s.adjusted && <div><dt><Icon name={cancelled ? 'ban' : 'swap'} size="sm" label="调课" /></dt><dd>{s.adjusted.detail}</dd></div>}
        {slot?.note && <div><dt><Icon name="file" size="sm" label="备注" /></dt><dd>{slot.note}</dd></div>}
      </dl>
      {cancelled ? (
        <p class="cd-note t-footnote ink2">第 {week} 周停课，其他周照常。</p>
      ) : slot ? (
        <div class="cd-actions">
          <Button variant="secondary" icon="edit" onClick={() => { close(); openCourseForm({ slot, week }); }}>修改</Button>
          {slot.weeks.includes(week) && slot.weeks.length > 1 && (
            <Button variant="secondary" icon="eye-off" onClick={async () => { if (await run({ op: 'hide', id: slot.id, weeks: [week] }, `第 ${week} 周的「${slot.name}」已标记为不上`)) close(); }}>本周不上</Button>
          )}
          <Button variant="danger" icon="trash" onClick={async () => {
            const ok = await confirmDialog({ title: slot.source === 'user' ? `删除你添加的「${slot.name}」？` : `在课表里隐藏「${slot.name}」的所有周？`, message: slot.source === 'user' ? '可以马上撤销。' : '刷新课表也不会再出现；可以马上撤销，或在设置的「我的课表修改」里恢复。', confirm: '删除', danger: true });
            if (ok && await run({ op: 'hide', id: slot.id }, '已删除')) close();
          }}>{slot.source === 'user' ? '删除' : '删除这门课'}</Button>
        </div>
      ) : null}
    </div>
  );
}

export function openCourseDetail(s: Session, week: number) {
  haptic('light');
  openSheet({ title: s.name || '未命名课程', content: close => <Detail s={s} week={week} close={() => close()} /> });
}

const ALL_WD = [1, 2, 3, 4, 5, 6, 7] as const;
export interface FormInit { slot?: CourseSlot; seed?: { weekday: number; periods: [number, number]; weeks: number[] }; week: number }

function Form({ init, close }: { init: FormInit; close: () => void }) {
  const st = state.value, total = st.calendar?.weeks ?? 16, maxP = Math.max(11, st.periods.length);
  const src = init.slot;
  const [name, setName] = useState(src?.name ?? '');
  const [place, setPlace] = useState(src?.place ?? '');
  const [teacher, setTeacher] = useState(src?.teacher ?? '');
  const [weekday, setWeekday] = useState<number>(src?.weekday ?? init.seed?.weekday ?? 1);
  const [from, setFrom] = useState(src?.periods[0] ?? init.seed?.periods[0] ?? 1);
  const [to, setTo] = useState(src?.periods[1] ?? init.seed?.periods[1] ?? 2);
  const [weeks, setWeeks] = useState<number[]>(src?.weeks ?? init.seed?.weeks ?? [init.week]);
  const [scope, setScope] = useState<'all' | 'week'>('all');
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const all = Array.from({ length: total }, (_, i) => i + 1);
  const toggle = (w: number) => setWeeks(ws => (ws.includes(w) ? ws.filter(x => x !== w) : [...ws, w].sort((a, b) => a - b)));
  const periodOpts = (min: number) => Array.from({ length: maxP - min + 1 }, (_, i) => min + i);
  const P = (n: number): Period | undefined => st.periods.find(p => p.n === n);

  async function submit(e: Event) {
    e.preventDefault();
    const er: Record<string, string> = {};
    if (!name.trim()) er.name = '请填写课程名';
    if (to < from) er.to = '结束节不能早于开始节';
    if (!weeks.length && !(src && scope === 'week')) er.weeks = '请至少选择一周';
    setErrs(er);
    if (Object.keys(er).length) { haptic('warning'); return; }
    setBusy(true);
    const slot = { name: name.trim(), place: place.trim(), teacher: teacher.trim(), weekday: weekday as CourseSlot['weekday'], periods: [from, to] as [number, number] };
    let ok: boolean;
    if (!src) ok = await run({ op: 'add', slot: { ...slot, weeks } }, '已添加，刷新课表也不会覆盖');
    else if (scope === 'week') {
      const edit = { op: 'edit' as const, id: src.id, week: init.week, patch: slot };
      ok = await run(edit, `已只修改第 ${init.week} 周`);
    } else ok = await run({ op: 'edit', id: src.id, patch: { ...slot, weeks } }, '已保存，刷新课表也不会覆盖');
    setBusy(false);
    if (ok) close();
  }

  return (
    <form class="course-form" onSubmit={submit} noValidate>
      {init.seed && !src && <p class="cf-hint t-footnote ink2">已预填：{weekdayLabel(weekday)} {periodsText([from, to])}、第 {init.week} 周</p>}
      <TextField label="课程名" value={name} onInput={setName} error={errs.name ?? null} required autoFocus={!src} maxLength={40} placeholder="例如：羽毛球社团训练" />
      <div class="cf-two">
        <TextField label="地点" value={place} onInput={setPlace} maxLength={40} placeholder="选填" />
        <TextField label="教师" value={teacher} onInput={setTeacher} maxLength={20} placeholder="选填" />
      </div>
      <div class="cf-block">
        <span class="field-label t-footnote">星期</span>
        <Segmented label="星期" size="sm" value={String(weekday)} onChange={v => setWeekday(+v)} options={ALL_WD.map(d => ({ value: String(d), label: WEEKDAY_CN[d - 1]! }))} />
      </div>
      <div class="cf-two">
        <label class="field"><span class="field-label t-footnote">开始节</span>
          <select class="field-input" value={from} onChange={e => { const v = +(e.currentTarget as HTMLSelectElement).value; setFrom(v); if (to < v) setTo(v); }}>
            {periodOpts(1).map(n => <option value={n}>第 {n} 节{P(n) ? ' · ' + P(n)!.start : ''}</option>)}
          </select></label>
        <label class={'field' + (errs.to ? ' field-error' : '')}><span class="field-label t-footnote">结束节</span>
          <select class="field-input" value={to} onChange={e => setTo(+(e.currentTarget as HTMLSelectElement).value)} aria-invalid={errs.to ? 'true' : undefined}>
            {periodOpts(1).map(n => <option value={n} disabled={n < from}>第 {n} 节{P(n) ? ' · ' + P(n)!.end : ''}</option>)}
          </select>{errs.to && <span class="field-msg t-footnote" role="alert">{errs.to}</span>}</label>
      </div>
      {src && src.weeks.includes(init.week) && (
        <div class="cf-block">
          <span class="field-label t-footnote">修改范围</span>
          <Segmented<'all' | 'week'> label="修改范围" size="sm" value={scope} onChange={setScope} options={[{ value: 'all', label: '所有周' }, { value: 'week', label: `只改第 ${init.week} 周` }]} />
        </div>
      )}
      {!(src && scope === 'week') && (
        <fieldset class={'cf-block weeks' + (errs.weeks ? ' field-error' : '')}>
          <legend class="field-label t-footnote">上课周 <span class="ink3">{weeksText(weeks) || '未选择'}</span></legend>
          <div class="wk-presets">
            {([['全选', all], ['单周', all.filter(w => w % 2)], ['双周', all.filter(w => !(w % 2))], ['清空', []]] as [string, number[]][]).map(([l, ws]) => <button type="button" class="chip" onClick={() => setWeeks(ws)}>{l}</button>)}
          </div>
          <div class="wk-chips" role="group" aria-label="选择上课周">
            {all.map(w => <button type="button" class={'wchip num' + (weeks.includes(w) ? ' on' : '') + (w === init.week ? ' cur' : '')} aria-pressed={weeks.includes(w) ? 'true' : 'false'} onClick={() => toggle(w)}>{w}</button>)}
          </div>
          {errs.weeks && <span class="field-msg t-footnote" role="alert">{errs.weeks}</span>}
        </fieldset>
      )}
      <div class="cf-actions">
        <Button variant="secondary" onClick={close}>取消</Button>
        <Button variant="primary" type="submit" loading={busy}>{src ? '保存' : '添加课程'}</Button>
      </div>
    </form>
  );
}

export function openCourseForm(init: FormInit) {
  openSheet({ title: init.slot ? `修改「${init.slot.name}」` : '添加课程', content: close => <Form init={init} close={() => close()} /> });
}
