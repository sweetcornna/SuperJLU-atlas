// 成绩页的浮层：绩点规则（切换 / 入学年级 / 各规则对比与逐课差异）、成绩单导入与报告、保存自定义方案、未计入课程。
import { useState } from 'preact/hooks';
import { state, ctx, hasCap, isMobile } from '../../app/context.ts';
import { toast, errorText } from '../../app/toast.ts';
import type { GpaRuleId, Grade, GradeTotals, Prefs, Scheme } from '../../types.ts';
import { Badge, Button, Icon, Segmented, Spinner, Switch, TextField, confirmDialog, openSheet } from '../../components/index.ts';
import { REASON, autoRule, cohortText, delta, excludedGroups, fmtGpa, fmtPoint, fmtScore, ruleDiff, ruleState, schemeNameError, termLabel, type Preview, type RuleState } from './logic.ts';
import { editing, termOf, RULE_SHORT } from './store.ts';
const app = () => ctx.app;

export async function setSource(s: 'school' | 'import') {
  try { await app().grades.useSource(s); editing.value = null; toast(s === 'import' ? '已切换到导入的成绩单' : '已切回教务成绩', { kind: 'ok' }); }
  catch (e) { toast(errorText(e), { kind: 'error' }); }
}

// ---------- 绩点规则 ----------
const STATE_BADGE: Record<RuleState, { tone: 'ok' | 'warn' | 'neutral'; text: string }> = {
  verified: { tone: 'ok', text: '已核实' }, unverified: { tone: 'warn', text: '未核实' }, disabled: { tone: 'neutral', text: '未启用' },
};

function RuleSheet() {
  const st = state.value, a = app();
  const infos = a.grades.rules(), eff = a.grades.effectiveRule();
  const pointOf = a.grades.pointOf;
  const states = Object.fromEntries(infos.map(i => [i.id, ruleState(i, st.grades, pointOf)])) as Record<GpaRuleId, RuleState>;
  const pref = st.prefs.gpaRule;
  const [cohort, setCohort] = useState(st.prefs.cohort === null ? '' : String(st.prefs.cohort));
  const [cErr, setCErr] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const enabled = infos.filter(i => states[i.id] !== 'disabled').map(i => i.id);
  const others = enabled.filter(id => id !== eff);
  const [other, setOther] = useState<GpaRuleId | undefined>(others[0]);
  const cmp = other && others.includes(other) ? other : others[0];
  const scheme = st.schemes.find(s => s.id === st.prefs.defaultScheme)?.id ?? 'comprehensive';
  const term = termOf(st.grades), terms = term === 'all' ? undefined : [term];

  const setRule = async (v: Prefs['gpaRule']) => {
    try { await a.settings.set('gpaRule', v); } catch (e) { toast(errorText(e), { kind: 'error' }); }
  };
  const saveCohort = async (v: number | null) => {
    if (v !== null && (!Number.isInteger(v) || v < 1900 || v > 2099)) { setCErr('请填写四位入学年份，例如 2024'); return; }
    setCErr(undefined); setBusy(true);
    try { await a.settings.set('cohort', v); const now = state.value.prefs.cohort; setCohort(now === null ? '' : String(now)); toast(v === null ? (now === null ? '学号里看不出入学年级，请手动填写' : '已按学号推断为 ' + now + ' 级') : '入学年级已设为 ' + v + ' 级', { kind: v === null && now === null ? 'info' : 'ok' }); }
    catch (e) { setCErr(errorText(e)); } finally { setBusy(false); }
  };
  const rows = infos.map(i => {
    let t: GradeTotals | null = null;
    if (states[i.id] !== 'disabled' && st.grades.length) { try { t = a.grades.compute({ scheme, rule: i.id, ...(terms ? { terms } : {}) }); } catch { t = null; } }
    return { i, t };
  });
  const effRow = rows.find(r => r.i.id === eff);
  const base = effRow?.t ?? null;
  const effInfo = effRow?.i;
  const effWarnings = base ? base.warnings.filter(w => !(states[eff] === 'disabled' && /细则|未启用/.test(w)) && !/采用估算绩点/.test(w)) : [];
  const diffs = cmp ? ruleDiff(st.grades.filter(g => !terms || terms.includes(g.term)), pointOf, eff, cmp) : [];

  return (
    <div class="gr-rule-sheet">
      <fieldset class="gr-rules">
        <legend class="t-footnote ink2">计算平均学分绩点时使用</legend>
        <label class="gr-rule">
          <input type="radio" name="gpa-rule" value="auto" checked={pref === 'auto'} onChange={() => void setRule('auto')} />
          <span class="gr-rule-body">
            <span class="gr-rule-name">自动（按入学年级）<Badge tone="accent">{pref === 'auto' ? '当前：' : '会用：'}{RULE_SHORT[pref === 'auto' ? eff : autoRule(infos, states, st.prefs.cohort)]}</Badge></span>
            <span class="t-footnote ink2">按入学年级选择适用的吉大规则{st.prefs.cohort ? '（' + st.prefs.cohort + ' 级）' : '（未设置入学年级，按旧版）'}。</span>
          </span>
        </label>
        {infos.map(i => {
          const s = states[i.id], b = STATE_BADGE[s], c = cohortText(i.cohorts);
          return (
            <label class={'gr-rule' + (s === 'disabled' ? ' disabled' : '')} key={i.id}>
              <input type="radio" name="gpa-rule" value={i.id} checked={pref === i.id} disabled={s === 'disabled' && pref !== i.id} onChange={() => void setRule(i.id)} aria-describedby={'gr-rule-d-' + i.id} />
              <span class="gr-rule-body" id={'gr-rule-d-' + i.id}>
                <span class="gr-rule-name">{i.label}<Badge tone={b.tone} title={s === 'unverified' ? '换算表未对照学校正式文件核实' : undefined}>{b.text}</Badge></span>
                <span class="t-footnote ink2">{i.summary}</span>
                {c && <span class="t-caption ink3">适用：{c}</span>}
                {i.source && <span class="t-caption ink3">出处：{i.source}</span>}
                {s === 'unverified' && <span class="t-caption gr-warn-text">未核实：换算未对照学校正式文件核实，结果仅供参考，以教务为准。</span>}
                {s === 'disabled' && <span class="t-footnote gr-rule-note"><Icon name="info" size="sm" />新版细则待提供：学校公布正式换算表后启用，选「自动」时按旧版计算。</span>}
              </span>
            </label>
          );
        })}
      </fieldset>

      {base && (base.estimatedPoints > 0 || effWarnings.length > 0) && (
        <div class="gr-rule-notes t-footnote ink2">
          {base.estimatedPoints > 0 && effInfo && (
            <p><Icon name="info" size="sm" />{eff === 'reported'
              ? `${base.estimatedPoints} 门课教务没有给单科绩点，已按规则估算。`
              : `${base.estimatedPoints} 门课的绩点由「${effInfo.label}」规则从分数换算，不是教务给出的数值。`}</p>
          )}
          {effWarnings.map(w => <p key={w}><Icon name="alert" size="sm" />{w}</p>)}
        </div>
      )}

      <div class="gr-cohort">
        <TextField label="入学年级" type="number" inputMode="numeric" min={1900} max={2099} value={cohort} onInput={v => { setCohort(v); setCErr(undefined); }} error={cErr}
          hint="用于「自动」匹配规则" placeholder="例如 2024" />
        <div class="gr-cohort-act">
          <Button size="sm" variant="secondary" loading={busy} onClick={() => void saveCohort(cohort.trim() === '' ? null : Number(cohort))}>保存</Button>
          <Button size="sm" variant="plain" disabled={busy} onClick={() => void saveCohort(null)}>按学号推断</Button>
        </div>
      </div>

      <section class="gr-compare" aria-labelledby="gr-cmp-h">
        <h3 id="gr-cmp-h" class="t-headline">各规则结果对比</h3>
        <p class="t-footnote ink2">「{st.schemes.find(s => s.id === scheme)?.name}」· {terms ? termLabel(terms[0]!) : '全部学期'}</p>
        <div class="gr-table-wrap">
          <table class="gr-table">
            <thead><tr><th scope="col">规则</th><th scope="col">绩点</th><th scope="col">与当前相比</th><th scope="col">加权均分</th><th scope="col">估算门数</th></tr></thead>
            <tbody>
              {rows.map(({ i, t }) => (
                <tr key={i.id} aria-current={i.id === eff ? 'true' : undefined}>
                  <th scope="row">{i.label}{i.id === eff && <span class="t-caption ink3">（当前）</span>}</th>
                  {states[i.id] === 'disabled' ? <td colSpan={4} class="ink3">未启用（细则待提供）</td> : <>
                    <td class="num">{fmtGpa(t?.gpa ?? null)}</td>
                    <td class="num">{i.id === eff ? '—' : delta(base?.gpa ?? null, t?.gpa ?? null, 3) ?? '—'}</td>
                    <td class="num">{fmtScore(t?.weightedScore ?? null)}</td>
                    <td class="num">{t ? t.estimatedPoints : '—'}</td>
                  </>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {cmp && (
          <>
            <div class="gr-diff-head">
              <h4 class="t-subhead">逐课差异：{RULE_SHORT[eff]} → {RULE_SHORT[cmp]}</h4>
              {others.length > 1 && <Segmented<GpaRuleId> size="sm" label="对比的规则" value={cmp} onChange={setOther} options={others.map(id => ({ value: id, label: RULE_SHORT[id] }))} />}
            </div>
            {diffs.length ? (
              <ul class="gr-diffs">
                {diffs.map(d => (
                  <li key={d.grade.key} class="gr-diff">
                    <span class="gr-diff-name">{d.grade.name}<span class="t-caption ink3"> {d.grade.scoreText} · {d.grade.credit} 学分</span></span>
                    <span class="num t-footnote">{fmtPoint(d.a)} → <strong>{fmtPoint(d.b)}</strong></span>
                  </li>
                ))}
              </ul>
            ) : <p class="t-footnote ink2">两种规则下每门课的绩点都相同。</p>}
          </>
        )}
        {!cmp && <p class="t-footnote ink2">目前只有一种可用规则，没有可对比的。</p>}
      </section>
    </div>
  );
}
export const openRules = () => openSheet({ title: '绩点规则', wide: true, content: () => <RuleSheet /> });

// ---------- 导入 ----------
const MAX = 5 * 1024 * 1024;
const EXT = /\.(xlsx|xls|csv)$/i;
type ImportState = { k: 'idle' } | { k: 'busy'; name: string } | { k: 'done'; name: string; count: number; notes: string[] } | { k: 'error'; message: string };

function readAsBase64(f: File): Promise<string> {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => { const s = String(r.result); res(s.slice(s.indexOf(',') + 1)); };
    r.onerror = () => rej(new Error('读取文件失败'));
    r.readAsDataURL(f);
  });
}

function ImportSheet({ close }: { close(): void }) {
  const [s, setS] = useState<ImportState>({ k: 'idle' });
  const [drag, setDrag] = useState(false);
  const st = state.value;
  const run = async (name: string, data: () => Promise<string>) => {
    if (!EXT.test(name)) { setS({ k: 'error', message: '请选择 .xlsx、.xls 或 .csv 成绩单（选的是「' + name + '」）' }); return; }
    setS({ k: 'busy', name });
    try {
      const r = await app().grades.importFile(name, await data());
      editing.value = null;
      setS({ k: 'done', name, count: r.count, notes: r.notes });
    } catch (e) { setS({ k: 'error', message: errorText(e, '导入失败，请检查文件后重试') }); }
  };
  const fromFile = (f: File | undefined) => {
    if (!f) return;
    if (f.size > MAX) { setS({ k: 'error', message: '成绩单超过 5 MB，请只导出成绩表后再试' }); return; }
    void run(f.name, () => readAsBase64(f));
  };
  const pick = async () => {
    const h = ctx.host.file;
    if (hasCap('file-pick') && h.pick) {
      try {
        const r = await h.pick({ accept: ['.xlsx', '.xls', '.csv'], maxBytes: MAX });
        if (r) void run(r.name, async () => r.data);
      } catch (e) { setS({ k: 'error', message: errorText(e, '打不开文件选择器') }); }
      return;
    }
    const input = document.createElement('input');
    input.type = 'file'; input.accept = '.xlsx,.xls,.csv';
    input.onchange = () => fromFile(input.files?.[0]);
    input.click();
  };
  if (s.k === 'done') return (
    <div class="gr-import">
      <p class="gr-import-ok" role="status"><Icon name="check" />已导入「{s.name}」中的 <strong>{s.count}</strong> 门课程，正在查看导入的成绩。</p>
      {s.notes.length > 0 && (
        <section aria-labelledby="gr-imp-notes"><h3 id="gr-imp-notes" class="t-subhead">导入报告</h3>
          <ul class="gr-import-notes t-footnote">{s.notes.map(n => <li key={n}>{n}</li>)}</ul>
          <p class="t-caption ink3">请核对识别出的列；不对时把列名改成「课程名称 / 成绩 / 学分 / 学期 / 课程性质 / 绩点」后重新导入。</p>
        </section>
      )}
      <div class="gr-sheet-actions">
        <Button variant="secondary" onClick={() => { close(); void setSource('school'); }}>切回教务成绩</Button>
        <Button variant="primary" onClick={() => close()}>查看导入的成绩</Button>
      </div>
    </div>
  );
  return (
    <div class="gr-import">
      <p class="t-callout ink2">本机计算绩点，不覆盖教务成绩，随时可切回。</p>
      <div class={'gr-drop' + (drag ? ' over' : '')} onDragOver={e => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
        onDrop={e => { e.preventDefault(); setDrag(false); fromFile(e.dataTransfer?.files?.[0]); }}>
        <Icon name="file" size="lg" />
        <Button variant="primary" icon="file" loading={s.k === 'busy'} onClick={() => void pick()}>{s.k === 'busy' ? '正在导入…' : '选择成绩单文件'}</Button>
        {!isMobile.value && <span class="t-footnote ink3">或把文件拖到这里</span>}
      </div>
      {s.k === 'busy' && <p class="t-footnote ink2" role="status"><Spinner size={14} /> 正在读取「{s.name}」…</p>}
      {s.k === 'error' && <p class="gr-import-err t-callout" role="alert"><Icon name="alert" size="sm" />{s.message}</p>}
      <dl class="gr-import-help t-footnote">
        <dt>支持的格式</dt><dd>.xlsx、.xls、.csv（UTF-8 或 GBK），不超过 5 MB</dd>
        <dt>必需的列</dt><dd>课程名称、成绩（或「总成绩」）、学分</dd>
        <dt>可选的列</dt><dd>学期、课程性质、绩点（缺少时性质显示「未标注」，绩点按规则换算）</dd>
      </dl>
      {st.importedFile && st.gradeSource === 'school' && <p class="t-footnote ink2">之前导入过「{st.importedFile}」。<button type="button" class="gr-link" onClick={() => { close(); void setSource('import'); }}>直接查看它</button></p>}
    </div>
  );
}
export const openImport = () => openSheet({ title: '导入成绩单', content: close => <ImportSheet close={() => close()} /> });

// ---------- 保存自定义方案 ----------
function SaveSheet({ close }: { close(): void }) {
  const ed = editing.value;
  const st = state.value;
  const [name, setName] = useState(ed?.from.builtin === false ? ed.from.name : '');
  const [keepBase, setKeepBase] = useState(!!ed?.from.base);
  const [err, setErr] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  if (!ed) return null;
  const base = ed.from.base;
  const save = async () => {
    const e = schemeNameError(name);
    if (e) { setErr(e); return; }
    const n = name.trim();
    const clash = st.schemes.find(s => !s.builtin && s.name === n);
    if (clash && clash.id !== ed.from.id && !(await confirmDialog({ title: '覆盖方案「' + n + '」？', message: '已经有同名的自定义方案，保存会替换它的勾选。', confirm: '覆盖' }))) return;
    setBusy(true);
    try {
      const s = await app().grades.saveScheme({ name: n, base: keepBase ? base : null, selected: [...ed.selected] });
      await app().settings.set('defaultScheme', s.id);
      editing.value = null;
      close();
      toast('已保存方案「' + s.name + '」', { kind: 'ok' });
    } catch (e2) { setErr(errorText(e2)); } finally { setBusy(false); }
  };
  return (
    <form class="gr-save" onSubmit={e => { e.preventDefault(); void save(); }}>
      <TextField label="方案名" value={name} onInput={v => { setName(v); setErr(undefined); }} error={err} maxLength={40} autoFocus placeholder="例如：保研（含实验课）" />
      {base && (
        <div class="gr-save-row">
          <span><span class="t-callout">新成绩按「{st.schemes.find(s => s.id === base)?.name ?? base}」自动决定</span><br /><span class="t-footnote ink2">关闭后新成绩需手动勾选</span></span>
          <Switch checked={keepBase} onChange={setKeepBase} label="以后的新成绩按基础方案自动决定是否计入" />
        </div>
      )}
      <p class="t-footnote ink2">共勾选 {st.grades.filter(g => g.credit > 0 && ed.selected.has(g.key)).length} 门有学分的课程。</p>
      <div class="gr-sheet-actions">
        <Button variant="secondary" onClick={() => close()}>取消</Button>
        <Button variant="primary" type="submit" loading={busy}>保存并使用</Button>
      </div>
    </form>
  );
}
export const openSaveScheme = () => openSheet({ title: '保存方案', content: close => <SaveSheet close={() => close()} /> });

// ---------- 未计入课程 ----------
function ExcludedSheet({ t, grades }: { t: Preview; grades: Grade[] }) {
  const by = new Map(grades.map(g => [g.key, g]));
  return (
    <div class="gr-excluded">
      {excludedGroups(t).map(gr => (
        <section key={gr.reason} aria-labelledby={'gx-' + gr.reason}>
          <h3 id={'gx-' + gr.reason} class="t-subhead">{REASON[gr.reason]} · {gr.keys.length} 门</h3>
          {gr.reason === 'unparseable' && <p class="t-caption ink3">非百分制不计入加权均分；能换算绩点的仍计入 GPA。</p>}
          <ul>{gr.keys.map(k => { const g = by.get(k); return g ? <li key={k} class="gr-ex-row"><span>{g.name}</span><span class="t-footnote ink3">{termLabel(g.term, true)} · {g.scoreText || '—'} · {g.credit} 学分</span></li> : null; })}</ul>
        </section>
      ))}
    </div>
  );
}
export const openExcluded = (t: Preview, grades: Grade[]) => openSheet({ title: '未计入的课程', content: () => <ExcludedSheet t={t} grades={grades} /> });
