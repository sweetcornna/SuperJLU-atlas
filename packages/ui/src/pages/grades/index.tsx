// 成绩页：学期筛选、课程列表（分数/等级/通过制/重修/学分/性质）、绩点汇总（排除原因、估算提示、警告）、
// 绩点规则切换与对比（未核实标签；新版停用时明确写"细则待提供"）、入学年级、方案（内置三种 + 自定义勾选/保存/删除）、
// 成绩单导入与数据源切换。列表 200 门以上分批渲染 + content-visibility，切 tab 不重渲染（见 GradesPage）。
import { useEffect, useMemo, useState } from 'preact/hooks';
import { state, ctx, navMode } from '../../app/context.ts';
import { goTab, intent } from '../../app/nav.ts';
import { toast, errorText } from '../../app/toast.ts';
import type { PageProps } from '../../app/tabs.tsx';
import type { GpaRuleId, Grade, GradeTotals, Scheme } from '../../types.ts';
import { PageHeader, IconButton, Button, ScopeButton, EmptyState, Skeleton, Banner, Icon, SearchField, Spinner, ListGroup, ListRow, confirmDialog, openMenu, openSheet } from '../../components/index.ts';
import { REASON, excludedGroups, filterGrades, fmtCredit, fmtGpa, fmtPoint, fmtScore, groupByTerm, isFail, isRequired, previewTotals, retakeLabel, ruleState, selectedBy, sortTerms, termLabel, termLine, termTick, type ExcludeReason, type Preview } from './logic.ts';
import { openExcluded, openImport, openRules, openSaveScheme, setSource } from './sheets.tsx';
import { SyncBanner } from '../_shared/SyncBanner.tsx';
import { editing, ownerOf, query, termOf, termSel, RULE_SHORT } from './store.ts';

const app = () => ctx.app;

function currentScheme(schemes: Scheme[], id: string): Scheme {
  return schemes.find(s => s.id === id) ?? schemes.find(s => s.id === 'comprehensive') ?? schemes[0]!;
}

async function doSync() {
  try {
    const s = await app().sync.module('grades');
    if (s.status === 'error' && s.error) toast(s.error.message, { kind: 'error' });
  } catch (e) { toast(errorText(e), { kind: 'error' }); }
}

/**
 * 进入编辑：初始勾选以核心 compute 的结果为准（有学分的课 = 没被标成 not-selected 的课），保证"打开就和当前汇总一致"，
 * 不依赖 UI 侧对核心 selectedBy 的镜像（核心还有按培养方案补全课程性质后的旧键回退）。0 学分的课不参与计算，按方案镜像显示。
 */
export function startEdit(base: Scheme, asNew: boolean) {
  const st = state.value, grades = st.grades;
  let notSel: Set<string>;
  try { notSel = new Set(app().grades.compute({ scheme: base.id }).excluded.filter(e => e.reason === 'not-selected').map(e => e.key)); }
  catch { notSel = new Set(grades.filter(g => !selectedBy(base, g)).map(g => g.key)); }
  const selected = new Set(grades.filter(g => (g.credit > 0 ? !notSel.has(g.key) : selectedBy(base, g))).map(g => g.key));
  editing.value = { from: asNew ? { ...base, id: '', name: '', builtin: false } : base, initial: new Set(selected), selected, owner: ownerOf(st) };
}

/**
 * 计算范围 sheet：方案 / 学期 / 来源三组单选，点了立即生效（不需要“确定”）。
 * 新建、编辑方案会关掉 sheet 进入列表勾选态；删除自定义方案先确认。
 */
function ScopeBody({ terms, close }: { terms: string[]; close(): void }) {
  const st = state.value, cur = currentScheme(st.schemes, st.prefs.defaultScheme), term = termOf(st.grades);
  const use = (id: string) => { if (id !== cur.id) void app().settings.set('defaultScheme', id).catch(e => toast(errorText(e), { kind: 'error' })); };
  const del = async () => {
    const ok = await confirmDialog({ title: '删除方案「' + cur.name + '」？', message: '只删除这个自定义方案的勾选记录，不影响成绩本身。删除后改用「所有课程」方案。', confirm: '删除', danger: true });
    if (!ok) return;
    try { await app().grades.deleteScheme(cur.id); toast('已删除方案「' + cur.name + '」', { kind: 'ok' }); }
    catch (e) { toast(errorText(e), { kind: 'error' }); }
  };
  return (
    <div class="gr-scope-sheet">
      <ListGroup header="方案" footer="方案决定哪些课计入绩点。自定义方案可以逐门勾选。">
        {st.schemes.map(s => <ListRow key={s.id} title={s.name} subtitle={s.builtin ? undefined : '自定义'} checked={s.id === cur.id} onClick={() => use(s.id)} />)}
        <ListRow icon="plus" title="新建自定义方案…" onClick={() => { close(); startEdit(cur, true); }} />
        {!cur.builtin && <ListRow icon="edit" title={'编辑「' + cur.name + '」'} onClick={() => { close(); startEdit(cur, false); }} />}
        {!cur.builtin && <ListRow icon="trash" danger title={'删除「' + cur.name + '」…'} onClick={() => void del()} />}
      </ListGroup>
      {terms.length > 1 && (
        <ListGroup header="学期">
          {['all', ...terms].map(t => <ListRow key={t} title={t === 'all' ? '全部学期' : termLabel(t)} checked={t === term} onClick={() => { termSel.value = t; }} />)}
        </ListGroup>
      )}
      {st.importedFile && (
        <ListGroup header="成绩来源">
          <ListRow title="教务成绩" subtitle="从教务同步" checked={st.gradeSource === 'school'} onClick={() => { if (st.gradeSource !== 'school') void setSource('school'); }} />
          <ListRow title="导入的成绩单" subtitle={st.importedFile} checked={st.gradeSource === 'import'} onClick={() => { if (st.gradeSource !== 'import') void setSource('import'); }} />
        </ListGroup>
      )}
    </div>
  );
}
function openScope(terms: string[]) {
  openSheet({ title: '计算范围', detents: true, content: close => <ScopeBody terms={terms} close={() => close()} /> });
}

async function moreMenu(el: Element) {
  const st = state.value, canSync = st.gradeSource !== 'import' && !!st.account && navMode.value !== 'sidebar';
  const v = await openMenu<string>(el, [
    ...(canSync ? [{ value: 'sync', label: st.sync.grades.status === 'running' ? '正在同步成绩…' : '同步成绩', icon: 'sync' as const, disabled: st.sync.grades.status === 'running' }] : []),
    { value: 'import', label: '导入成绩单…', icon: 'file' },
    ...(st.importedFile ? [
      { value: 'school', label: '查看教务成绩', checked: st.gradeSource === 'school' },
      { value: 'imported', label: '查看导入的成绩单', checked: st.gradeSource === 'import', hint: st.importedFile },
    ] : []),
    { value: 'rules', label: '绩点规则与对比…', icon: 'sliders' },
  ], '更多成绩操作');
  if (v === 'sync') void doSync();
  else if (v === 'import') openImport();
  else if (v === 'school') void setSource('school');
  else if (v === 'imported') void setSource('import');
  else if (v === 'rules') openRules();
}

// ---------- 汇总（主数字 + 三个次要数字 + 范围按钮 + 规则脚注；不包卡片） ----------
function Stat({ label, value, sub, big }: { label: string; value: string; sub?: string; big?: boolean }) {
  return <div class={'gr-stat' + (big ? ' big' : '')}><dt>{label}</dt><dd class="num">{value}{sub && <span class="gr-stat-sub">{sub}</span>}</dd></div>;
}

/**
 * 各学期绩点：从 0 起的细柱（刻度上限 4，超过时取最高值），数值直接标在柱顶。它同时是学期筛选——点一根只看那个学期，再点一次回到全部。
 * 只有一个系列，不需要图例；完整数值在下面列表的学期标题里也有。
 */
function TermChart({ terms, term, gpa }: { terms: string[]; term: string; gpa(t: string): number | null }) {
  const xs = [...terms].reverse().map(t => ({ t, v: gpa(t) })), { y, path } = termLine(xs.map(x => x.v));
  return (
    <div class="gr-chart" role="group" aria-label="各学期绩点，点选只看一个学期" style={{ '--n': xs.length }}>
      <svg class="gr-line" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path d={path} vector-effect="non-scaling-stroke" /></svg>
      {xs.map(({ t, v }, i) => (
        <button type="button" key={t} class="gr-bar" aria-pressed={t === term ? 'true' : 'false'} title={termLabel(t)} aria-label={termLabel(t) + (v === null ? '，没有绩点' : '，绩点 ' + fmtGpa(v))} onClick={() => { termSel.value = t === term ? 'all' : t; }}>
          <span class="gr-bar-t"><span class="gr-dot" style={{ top: (y[i] ?? 50) + '%' }}>{v !== null && <i />}<span class="gr-bar-v num">{v === null ? '—' : v.toFixed(2)}</span></span></span>
          <span class="gr-bar-x num">{termTick(t)}</span>
        </button>
      ))}
    </div>
  );
}

function Summary({ t, preview, scheme, rule, terms, term, termGpa, gradeCount }: { t: GradeTotals | null; preview: Preview | null; scheme: Scheme; rule: GpaRuleId; terms: string[]; term: string; termGpa(t: string): number | null; gradeCount: number }) {
  const st = state.value, infos = app().grades.rules();
  const info = infos.find(r => r.id === rule)!;
  const rs = ruleState(info, st.grades, app().grades.pointOf);
  const x = preview ?? t;
  const groups = x ? excludedGroups(x) : [];
  const exCount = x ? new Set(x.excluded.filter(e => e.reason !== 'unparseable').map(e => e.key)).size : 0;
  const wantNew = st.prefs.gpaRule === 'jlu-new' && rule !== 'jlu-new';
  const auto = st.prefs.gpaRule === 'auto';
  const scope = [preview ? (editing.value?.from.name || '新方案') + '（编辑中）' : scheme.name, term === 'all' ? (terms.length > 1 ? '全部学期' : '') : termLabel(term, true), st.importedFile && st.gradeSource === 'import' ? '导入的成绩单' : ''].filter(Boolean).join(' · ');
  return (
    <section class={'gr-sum' + (preview ? ' previewing' : '')} aria-label="绩点汇总">
      <dl class="gr-stats" aria-live="polite">
        <Stat big label={rule === 'reported' ? '平均学分绩点（教务绩点优先）' : '平均学分绩点'} value={fmtGpa(x?.gpa ?? null)} />
        <Stat label="加权平均分" value={fmtScore(x?.weightedScore ?? null)} />
        <Stat label="计入学分" value={x ? fmtCredit(x.credits) : '—'} />
        <Stat label="计入门数" value={x ? String(x.courses) : '—'} sub={gradeCount ? ' / ' + gradeCount : undefined} />
      </dl>
      {exCount > 0 && (
        <button type="button" class="gr-link t-footnote" onClick={() => openExcluded(x!, st.grades)}>未计入 {exCount} 门：{groups.filter(g => g.reason !== 'unparseable').map(g => ({ 'not-selected': '方案未选', 'pass-fail': '通过制', 'zero-credit': '0 学分', unparseable: '' } as Record<ExcludeReason, string>)[g.reason] + ' ' + g.keys.length).join('、')}<Icon name="chevron-right" size="sm" /></button>
      )}
      {terms.length > 1 && <TermChart terms={terms} term={term} gpa={termGpa} />}
      <div class="gr-scope-row">
        <ScopeButton class="gr-scope" label={'计算范围：' + scope} onClick={() => openScope(terms)} disabled={!!preview}>{scope}</ScopeButton>
        <button type="button" class="gr-rule-foot t-footnote" aria-haspopup="dialog" onClick={() => openRules()}>
          {auto ? '自动 · ' : ''}{RULE_SHORT[rule]}规则{rs === 'unverified' && <span class="gr-unv"> · 未核实</span>}<Icon name="info" size="sm" />
        </button>
      </div>
      {preview && <p class="gr-preview-note t-footnote" role="status"><Icon name="edit" size="sm" />预览中 · 保存后成为方案</p>}
      {wantNew && <p class="gr-warn t-footnote"><Icon name="alert" size="sm" />「吉大新版」细则待提供，现按「{RULE_SHORT[rule]}」计算。</p>}
    </section>
  );
}

// ---------- 列表 ----------
// 分批渲染：进入时先画汇总卡（列表 0 行），之后每帧补 12 行。4× CPU 降速下实测（npm run perf）每帧的渲染+布局+绘制约 16 ms；
// 一次画 30 行时单帧约 20 ms、首帧带行时 content-visibility 的二次布局会到 22 ms。
const FIRST_BATCH = 0, BATCH = 12;
interface ListProps { groups: { term: string; items: Grade[] }[]; termGpa(term: string): number | null; rule: GpaRuleId; reasons: Map<string, ExcludeReason>; selected: Set<string> | null; total: number }

function Row({ g, rule, reason, selected }: { g: Grade; rule: GpaRuleId; reason?: ExcludeReason; selected: Set<string> | null }) {
  const p = app().grades.pointOf(g, rule), fail = isFail(g), rt = retakeLabel(g);
  const est = rule === 'reported' && g.reportedPoint === null && p !== null;
  const out = reason && reason !== 'unparseable';
  const body = (
    <>
      <span class="gr-main">
        <span class="gr-name"><span class="gr-title">{g.name}</span></span>
        <span class="gr-meta t-footnote">{[g.nature, fmtCredit(g.credit) + ' 学分', g.passFail ? '通过制' : '', rt ?? '', reason ? (reason === 'unparseable' ? '不计入加权均分' : '不计入') : ''].filter(Boolean).join(' · ')}</span>
      </span>
      <span class="gr-score">
        <span class={'gr-val num' + (fail ? ' bad' : '')}>{g.scoreText || '—'}</span>
        <span class="gr-pt t-caption num">{g.passFail ? '—' : '绩点 ' + fmtPoint(p)}{est && <abbr title="教务没有给出，按规则估算" class="gr-est">估</abbr>}</span>
      </span>
    </>
  );
  if (selected) {
    const on = selected.has(g.key), zero = g.credit <= 0;
    return (
      <li class="gr-row editing" data-out={zero || !on ? '' : undefined}>
        <label class="gr-row-in">
          <input type="checkbox" class="gr-check" checked={on && !zero} disabled={zero} data-key={g.key} aria-describedby={zero ? 'gr-zero-hint' : undefined} />
          {body}
        </label>
      </li>
    );
  }
  return <li class="gr-row" data-out={out ? '' : undefined} data-fail={fail ? '' : undefined}><div class="gr-row-in">{body}</div></li>;
}

function GradeList({ groups, termGpa, rule, reasons, selected, total }: ListProps) {
  // 分批渲染（FIRST_BATCH / BATCH 见上）：200 门首次进入时每帧都不超过一帧预算
  const [limit, setLimit] = useState(FIRST_BATCH);
  useEffect(() => {
    if (limit >= total) return;
    const id = requestAnimationFrame(() => setLimit(l => l + BATCH));
    return () => cancelAnimationFrame(id);
  }, [limit, total]);
  let left = limit;
  const onChange = (e: Event) => {
    const el = e.target as HTMLInputElement, ed = editing.value;
    if (!el.classList.contains('gr-check') || !ed) return;
    const next = new Set(ed.selected);
    if (el.checked) next.add(el.dataset.key!); else next.delete(el.dataset.key!);
    editing.value = { ...ed, selected: next };
  };
  return (
    <div class="gr-list" onChange={selected ? onChange : undefined}>
      {groups.map(gr => {
        if (left <= 0) return null;
        const items = gr.items.slice(0, left);
        left -= items.length;
        const id = 'gt-' + gr.term, gpa = termGpa(gr.term); // 学期绩点只给已渲染的学期算
        return (
          <section class="gr-term" key={gr.term} aria-labelledby={id}>
            <h2 class="gr-term-h" id={id}>
              <span>{termLabel(gr.term)}</span>
              <span class="t-footnote ink3 num">{gr.items.length} 门{gpa !== null ? ' · 绩点 ' + fmtGpa(gpa) : ''}</span>
            </h2>
            <ul class="gr-rows">{items.map(g => <Row key={g.key} g={g} rule={rule} reason={reasons.get(g.key)} selected={selected} />)}</ul>
          </section>
        );
      })}
      {limit < total && <p class="gr-more t-footnote ink3" aria-hidden="true">…</p>}
      {selected && <p id="gr-zero-hint" class="vh">0 学分课程不参与计算，无需勾选</p>}
    </div>
  );
}

function EditBar({ visible }: { visible: Grade[] }) {
  const ed = editing.value!;
  const st = state.value;
  const n = st.grades.filter(g => g.credit > 0 && ed.selected.has(g.key)).length, all = st.grades.filter(g => g.credit > 0).length;
  const setMany = (f: (g: Grade) => boolean | null) => {
    const next = new Set(ed.selected);
    for (const g of visible) { const v = f(g); if (v === true) next.add(g.key); else if (v === false) next.delete(g.key); }
    editing.value = { ...ed, selected: next };
  };
  const filtered = visible.length !== st.grades.length;
  return (
    <div class="gr-editbar" role="toolbar" aria-label="编辑方案">
      <span class="gr-editbar-n t-footnote" role="status">已勾选 {n} / {all} 门{filtered ? '（批量操作只作用于当前列表 ' + visible.length + ' 门）' : ''}</span>
      <div class="gr-editbar-bulk">
        <Button size="sm" variant="plain" onClick={() => setMany(() => true)}>全选</Button>
        <Button size="sm" variant="plain" onClick={() => setMany(() => false)}>全不选</Button>
        <Button size="sm" variant="plain" onClick={() => setMany(isRequired)}>只选必修</Button>
        <Button size="sm" variant="plain" onClick={() => setMany(g => ed.initial.has(g.key))}>恢复</Button>
      </div>
      <div class="gr-editbar-main">
        <Button size="sm" variant="secondary" onClick={() => { editing.value = null; }}>取消</Button>
        <Button size="sm" variant="primary" icon="check" onClick={() => openSaveScheme()}>保存方案…</Button>
      </div>
    </div>
  );
}

function Loading() {
  return (
    <div aria-busy="true" aria-label="正在加载成绩">
      <div class="gr-sum"><Skeleton w={180} h={64} r={16} /><div class="gr-stats">{[0, 1, 2].map(i => <Skeleton key={i} h={36} />)}</div></div>
      <ul class="gr-rows">{[0, 1, 2, 3, 4].map(i => <li class="gr-row" key={i}><div class="gr-row-in"><span class="gr-main"><Skeleton w="50%" h={16} /><Skeleton w="30%" h={12} /></span><Skeleton w={36} h={20} /></div></li>)}</ul>
    </div>
  );
}

function Body() {
  const st = state.value, a = app();
  const grades = st.grades;
  // 账号、演示模式或数据源变了：丢弃编辑中的方案（勾选的课程键属于原来的成绩）
  const ed = editing.value && editing.value.owner === ownerOf(st) ? editing.value : null;
  useEffect(() => { if (editing.value && !ed) editing.value = null; });
  const scheme = currentScheme(st.schemes, st.prefs.defaultScheme);
  const rule = useMemo(() => a.grades.effectiveRule(), [st.prefs.gpaRule, st.prefs.cohort, a]);
  const terms = useMemo(() => sortTerms(grades.map(g => g.term)), [grades]);
  const term = termOf(grades);
  // UI8-5：新数据里没有所选学期 → 回到「全部」（提交后再写回，渲染期间先用校验后的值）
  useEffect(() => { if (termSel.value !== term) termSel.value = term; }, [term]);
  const termArg = term === 'all' ? undefined : [term];
  const totals = useMemo(() => {
    if (!grades.length) return null;
    try { return a.grades.compute({ scheme: scheme.id, rule, ...(termArg ? { terms: termArg } : {}) }); } catch { return null; }
  }, [grades, scheme, rule, term, st.prefs.cohort]);
  const preview = useMemo(() => (ed ? previewTotals(grades, ed.selected, rule, a.grades.pointOf, termArg) : null), [ed, grades, rule, term, st.prefs.cohort]);
  const q = query.value;
  const visible = useMemo(() => filterGrades(grades, term, q), [grades, term, q]);
  const x = preview ?? totals;
  const reasons = useMemo(() => {
    const m = new Map<string, ExcludeReason>();
    for (const e of x?.excluded ?? []) if (!m.has(e.key) || e.reason !== 'unparseable') m.set(e.key, e.reason);
    return m;
  }, [x]);
  const groups = useMemo(() => groupByTerm(visible), [visible]);
  // 各学期绩点：按需计算并缓存（分批渲染时只算已画出来的学期）
  const termGpa = useMemo(() => {
    const cache = new Map<string, number | null>();
    return (term: string) => {
      if (cache.has(term)) return cache.get(term)!;
      let gpa: number | null = null;
      try { gpa = ed ? previewTotals(grades, ed.selected, rule, a.grades.pointOf, [term]).gpa : a.grades.compute({ scheme: scheme.id, rule, terms: [term] }).gpa; } catch { /* 方案缺失时不显示 */ }
      cache.set(term, gpa);
      return gpa;
    };
  }, [grades, ed, scheme, rule, st.prefs.cohort]);
  const list = useMemo(() => <GradeList groups={groups} termGpa={termGpa} rule={rule} reasons={reasons} selected={ed?.selected ?? null} total={visible.length} />, [groups, termGpa, rule, reasons, ed, visible.length]);

  // 深链：superjlu://grades/find?q=课程名（搜索结果点进来）
  const pending = intent.value;
  useEffect(() => {
    if (!pending || pending.tab !== 'grades') return;
    intent.value = null;
    if (pending.path[0] === 'find') { query.value = pending.query.q ?? ''; termSel.value = 'all'; }
  }, [pending]);

  const sync = st.sync.grades, running = sync.status === 'running';
  const err = sync.status === 'error' ? sync.error : undefined;
  const imported = st.gradeSource === 'import';
  // 来源只在看导入的成绩单时写出来（教务成绩是默认，不占一行）
  const subtitle = grades.length && imported ? '导入的成绩单' + (st.importedFile ? '「' + st.importedFile + '」' : '') + ' · ' + grades.length + ' 门' : undefined;

  return (
    <div class={'page grades' + (ed ? ' is-editing' : '')}>
      <PageHeader title="成绩" subtitle={subtitle} actions={<>
        {!imported && st.account && navMode.value === 'sidebar' && <IconButton icon="sync" label={running ? '正在同步成绩' : '同步成绩'} disabled={running} onClick={() => void doSync()} />}
        <IconButton icon="dots" label="更多成绩操作" onClick={e => moreMenu(e.currentTarget as Element)} />
      </>} />
      {imported && (
        <Banner kind="info" title="正在查看导入的成绩单" action={{ label: '切回教务成绩', run: () => void setSource('school') }}>
          {st.importedFile ? '「' + st.importedFile + '」' : '导入的成绩'}不覆盖教务成绩，按当前规则计算。
        </Banner>
      )}
      {!imported && <SyncBanner errors={[err]} what="成绩" hasData={grades.length > 0} retry={() => void doSync()} />}
      {running && grades.length > 0 && !imported && <p class="gr-syncing t-footnote ink2" role="status"><Spinner size={14} />正在同步成绩…</p>}
      {!grades.length && running ? <Loading /> : !grades.length ? (
          <EmptyState icon="grades" title={st.account ? '还没有成绩' : '登录后查看成绩'}
            actions={<>
              {st.account ? <Button variant="primary" icon="sync" onClick={() => void doSync()}>同步成绩</Button> : <Button variant="primary" icon="user" onClick={() => goTab('more')}>去登录</Button>}
              <Button variant="secondary" icon="file" onClick={() => openImport()}>导入成绩单</Button>
            </>}>
            {st.account ? '从教务同步后，这里会显示各学期成绩与绩点；也可以导入教务导出的成绩单（.xlsx / .xls / .csv）。' : '登录后会从教务同步成绩；不登录也可以导入成绩单（.xlsx / .xls / .csv）在本机计算绩点。'}
          </EmptyState>
      ) : (
        <div class="gr-cols">
          <Summary t={totals} preview={preview} scheme={scheme} rule={rule} terms={terms} term={term} termGpa={termGpa} gradeCount={visible.length === grades.length ? grades.length : 0} />
          <div class="gr-main-col">
          <div class="gr-tools">
            <SearchField value={q} onInput={v => { query.value = v; }} placeholder="搜索课程、课程号、性质" label="搜索成绩" />
          </div>
          {visible.length ? list : (
            <EmptyState compact icon="search" title="没有符合的课程" actions={<Button size="sm" variant="secondary" onClick={() => { query.value = ''; termSel.value = 'all'; }}>清除筛选</Button>}>
              {q ? '没有找到「' + q + '」。' : '这个学期没有成绩。'}
            </EmptyState>
          )}
          </div>
          {ed && <EditBar visible={visible} />}
        </div>
      )}
    </div>
  );
}

/** Shell 每次切 tab 都会重渲染所有已访问的页面；这里固定返回同一个 vnode，让 Preact 跳过，Body 只随自己读的 signal 更新。 */
export default function GradesPage(_: PageProps) {
  return useMemo(() => <Body />, []);
}
