// 搜索浮层：桌面在窗口上方居中（⌘/Ctrl+K），手机是全屏、输入框在拇指够得到的底部。解析与匹配见 app/ask.ts（全部在本机完成）。
import { useMemo, useRef, useState } from 'preact/hooks';
import { ctx, clock, isMobile, platform, state } from '../../app/context.ts';
import { scheme } from '../../app/theme.ts';
import { goTab, openDeepLink, push } from '../../app/nav.ts';
import { anyOverlay, openOverlay } from '../../app/overlay.ts';
import { runCommand } from '../../app/keys.ts';
import { toast, errorText } from '../../app/toast.ts';
import { hm, isoMs, shIso } from '../../app/time.ts';
import { ask, examples, type AskAct, type AskEnv, type AskRow } from '../../app/ask.ts';
import type { Session } from '../../types.ts';
import { Icon, IconButton } from '../../components/index.ts';
import { adoptCss } from '../login/css.ts';
import { courseVars, isCancelled, weekCount } from '../schedule/logic.ts';
import css from './ask.css' with { type: 'text' };

adoptCss('ask', css as string);

let close: (() => void) | null = null;
/** 打开；已经打开时再按一次就关掉。其他浮层开着时不打断它。 */
export function toggleAsk() {
  if (close) { close(); return; }
  if (anyOverlay()) return;
  const o = openOverlay<AskAct>({ kind: 'ask', label: '搜索', dismissible: true, render: c => <Ask close={c} /> });
  close = () => o.close();
  void o.result.then(act => { close = null; if (act) run(act); });
}

/** 这门课最近的一次课：先往后找，没有再往前找。 */
function sessionOf(name: string): Session | null {
  const st = state.value, app = ctx.app.schedule, total = weekCount(st.calendar, st.slots), now = clock.value.getTime(), cw = Math.min(total, Math.max(1, app.currentWeek() ?? 1));
  let last: Session | null = null;
  for (let w = cw; w <= total; w++) for (const s of app.week(w)) if (s.name === name && !isCancelled(s)) { if (isoMs(s.date + 'T' + hm(s.end)) >= now) return s; last = s; }
  for (let w = cw; !last && w >= 1; w--) last = app.week(w).filter(s => s.name === name).at(-1) ?? null;
  return last;
}
const showSession = (s: Session) => { openDeepLink('superjlu://schedule/day/' + s.date); import('../schedule/CourseSheets.tsx').then(m => m.openCourseDetail(s, s.week), fail); };
const fail = (e: unknown) => { toast(errorText(e), { kind: 'error' }); };
/** 换页的动作立即执行（浮层在它上面淡出）；要再开浮层的等这一层关完，免得焦点打架。 */
const instant = (a: AskAct) => a.go === 'tab' || a.go === 'push' || a.go === 'link';
function run(a: AskAct) {
  if (a.go === 'tab') goTab(a.tab);
  else if (a.go === 'push') push(a.route, a.tab);
  else if (a.go === 'link') openDeepLink(a.url);
  else if (a.go === 'session') showSession(a.s);
  else if (a.go === 'course') { const s = sessionOf(a.name); if (s) showSession(s); else goTab('schedule'); }
  else if (a.cmd === 'sync') void runCommand('sync');
  else if (a.cmd === 'login') import('../login/index.tsx').then(m => m.openLogin(), fail);
  else if (a.cmd === 'add-course') { goTab('schedule'); import('../schedule/CourseSheets.tsx').then(m => m.openCourseForm({ week: ctx.app.schedule.currentWeek() ?? 1 }), fail); }
  else void ctx.app.settings.set('theme', a.cmd.slice(6) as 'system' | 'light' | 'dark').catch(fail);
}

function Ask({ close: done }: { close(v?: unknown): void }) {
  const st = state.value, now = clock.value, app = ctx.app;
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  const input = useRef<HTMLInputElement>(null), list = useRef<HTMLDivElement>(null);
  const r = useMemo(() => {
    const env: AskEnv = {
      now, state: st, dark: scheme.value === 'dark', day: d => app.schedule.day(d), next: () => app.schedule.next(shIso(now)), currentWeek: () => app.schedule.currentWeek(),
      gpa: () => (st.grades.length ? app.grades.compute({ scheme: st.prefs.defaultScheme, rule: app.grades.effectiveRule() }) : null),
      ruleLabel: () => app.grades.rules().find(x => x.id === app.grades.effectiveRule())?.label ?? '', notices: k => app.notices.search(k),
    };
    return ask(q, env);
  }, [q, now, st]);
  const a = r.answer, flat: { act: AskAct }[] = [...(a?.act ? [{ act: a.act }] : []), ...(a?.rows ?? []), ...r.groups.flatMap(g => g.rows)];
  const cur = Math.min(at, flat.length - 1);
  const pick = (act: AskAct) => { if (instant(act)) { run(act); done(); } else done(act); };
  const type = (v: string) => { setQ(v); setAt(0); list.current?.scrollTo(0, 0); };
  const onKey = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    const d = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (d && flat.length) { e.preventDefault(); const n = (cur + d + flat.length) % flat.length; setAt(n); list.current?.querySelectorAll('[role=option]')[n]?.scrollIntoView({ block: 'nearest' }); }
    else if (e.key === 'Enter' && flat[cur]) { e.preventDefault(); pick(flat[cur]!.act); }
    else if (e.key === 'Escape' && q) { e.preventDefault(); e.stopPropagation(); type(''); }
  };
  let n = a?.act ? 1 : 0;
  const row = (x: AskRow) => {
    const i = n++;
    return (
      <div key={x.key} id={'ask-' + i} role="option" aria-selected={i === cur ? 'true' : 'false'} class="ask-row" onClick={() => pick(x.act)} onPointerMove={e => { if (e.pointerType === 'mouse' && i !== cur) setAt(i); }}>
        <span class="ask-ico">{x.color ? <i class="cdot" style={courseVars(x.color)} /> : <Icon name={x.icon ?? 'arrow-right'} />}</span>
        <span class="ask-text"><span class="ask-title">{x.title}</span>{x.sub && <span class="ask-sub t-footnote">{x.sub}</span>}</span>
        {x.value && <span class="ask-val num">{x.value}</span>}
      </div>
    );
  };
  const mobile = isMobile.value, tips = q ? [] : examples(st);
  return (
    <div class="ask">
      <div class="ask-bar">
        <div class="ask-field">
          <Icon name="search" class="ask-lens" />
          <input ref={input} class="ask-input" type="text" value={q} placeholder={isMobile.value ? '搜索，或输入“明天”' : '搜课程、成绩、通知，或输入“周三下午”“空教室 3-4节”“绩点”'} aria-label="搜索" role="combobox" aria-expanded="true" aria-controls="ask-list" aria-autocomplete="list" aria-activedescendant={flat.length ? 'ask-' + cur : undefined}
            autoComplete="off" autoCapitalize="none" autoCorrect="off" spellcheck={false} enterKeyHint="go" maxLength={80} onInput={e => type(e.currentTarget.value)} onKeyDown={onKey} />
          {q && <IconButton icon="close" size="sm" label="清除" onClick={() => { type(''); input.current?.focus(); }} />}
        </div>
        {mobile && <IconButton icon={platform.value === 'android' ? 'arrow-right' : 'chevron-down'} variant="secondary" class="ask-close" label="关闭搜索" onClick={() => done()} />}
      </div>
      <div class="ask-out" ref={list}>
        {!q && <h2 class="ask-hello">想找什么？</h2>}
        {tips.length > 0 && <div class="ask-tips" role="group" aria-label="试试">{tips.map(t => <button type="button" key={t} class="ask-tip" onClick={() => { type(t); input.current?.focus(); }}>{t}</button>)}</div>}
        <div id="ask-list" role="listbox" aria-label="搜索结果">
          {a && (
            <div class={'ask-answer' + (a.color ? ' moment' : '') + (a.big ? ' big' : '')} style={a.color ? courseVars(a.color) : undefined} {...(a.act ? { id: 'ask-0', role: 'option' as const, 'aria-selected': cur === 0 ? 'true' as const : 'false' as const, onClick: () => pick(a.act!) } : {})}>
              <span class="ask-kicker t-subhead">{a.kicker}</span>
              <span class="ask-main">{a.title}</span>
              {a.sub && <span class="ask-more t-callout">{a.sub}</span>}
            </div>
          )}
          {a && a.rows.length > 0 && <div role="group" aria-label="明细">{a.rows.map(row)}</div>}
          {r.groups.map(g => <div role="group" aria-label={g.label} key={g.label}><div class="ask-group t-footnote" aria-hidden="true">{g.label}</div>{g.rows.map(row)}</div>)}
        </div>
        {q && !flat.length && <p class="ask-none t-callout" role="status">没有找到“{q.trim()}”。可以搜课程名、教师、教室、通知标题，或输入“周三下午”“空教室 3-4节”“绩点”。</p>}
      </div>
    </div>
  );
}
