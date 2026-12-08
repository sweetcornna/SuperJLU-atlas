import type { CompletionGroup, Exam, GpaRuleId, NoticeItem, NoticeSource, SuperJLU } from '../api.ts';
import { CliError, int, oneOf, value } from './args.ts';
import type { Options } from './args.ts';

export function currentDate() {
  return new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
}

export function dateMs(date: string) {
  const ms = Date.parse(date);
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || !Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== date) {
    throw new CliError('日期须为有效的 YYYY-MM-DD。');
  }
  return ms;
}

export function dayOf(app: SuperJLU, week: number, weekday: number) {
  const first = app.state.get().calendar?.termStart;
  if (!first) throw new CliError('缺少开学周一，请先同步或设置校历。');
  return new Date(dateMs(first) + ((week - 1) * 7 + weekday - 1) * 86_400_000).toISOString().slice(0, 10);
}

export function range(raw: string, label: string, min: number, max?: number, open = false): [number | undefined, number | undefined] {
  const match = /^(\d+)?(?:-(\d+)?)?$/.exec(raw);
  if (!match || !match[1] && !match[2] || !open && (!match[1] || raw.includes('-') && !match[2])) {
    throw new CliError(`${label}格式有误，示例为 3-4。`);
  }
  const first = match[1] === undefined ? undefined : int(match[1], label, min, max);
  const last = match[2] === undefined ? (raw.includes('-') ? undefined : first) : int(match[2], label, min, max);
  if (first !== undefined && last !== undefined && last < first) throw new CliError(`${label}的结束值应大于或等于开始值。`);
  return [first, last];
}

export function terminalText(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
}

export function showList<T>(rows: readonly T[], display: (row: T) => string, empty = '暂无数据。') {
  return terminalText(rows.length ? rows.map(display).join('\n') : empty);
}

export function gpa(app: SuperJLU, options: Options) {
  const { prefs, schemes, grades, sync, gradeSource } = app.state.get();
  if (!grades.length && sync.grades.status !== 'ok' && gradeSource === 'school') throw new CliError('本地暂无成绩，请先同步。');
  const name = value(options, 'scheme', prefs.defaultScheme);
  const scheme = schemes.find(s => s.id === name) ?? schemes.find(s => s.name === name);
  if (!scheme) throw new CliError('找不到绩点方案，请用 gpa --list-schemes 查看方案。');

  const rule = options.rule ? oneOf(value(options, 'rule'), ['auto', 'jlu-2016', 'jlu-new', 'reported'], '绩点规则') : undefined;
  let applied: GpaRuleId | undefined;
  if (rule === 'auto') {
    const cohorts = app.grades.rules().find(r => r.id === 'jlu-new')?.cohorts;
    applied = prefs.gpaRule === 'auto' ? app.grades.effectiveRule()
      : cohorts && prefs.cohort !== null && prefs.cohort >= (cohorts.from ?? -Infinity) && prefs.cohort <= (cohorts.to ?? Infinity)
        ? 'jlu-new' : 'jlu-2016';
  } else {
    applied = rule;
  }
  const terms = value(options, 'term').split(',').map(t => t.trim()).filter(Boolean);
  return app.grades.compute({ scheme: scheme.id, rule: applied, terms: terms.length ? terms : undefined });
}

function examMs(exam: Exam, value: string | null) {
  if (!value) return NaN;
  const local = value.includes('T') ? value : `${exam.date}T${value}`;
  return Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(local) ? local : local + '+08:00');
}

export function countdowns(exams: Exam[], all: boolean) {
  const now = Date.now();
  return exams.map(exam => ({ exam, start: examMs(exam, exam.start), end: examMs(exam, exam.end) }))
    .filter(({ start, end }) => all || (Number.isFinite(end) ? end : start) >= now)
    .sort((a, b) => (Number.isFinite(a.start) ? a.start : Infinity) - (Number.isFinite(b.start) ? b.start : Infinity))
    .map(({ exam, start, end }) => {
      const minutesUntil = Number.isFinite(start) && start >= now ? Math.ceil((start - now) / 60_000) : null;
      const countdown = minutesUntil !== null
        ? `${Math.floor(minutesUntil / 1440)} 天 ${Math.floor(minutesUntil / 60) % 24} 小时 ${minutesUntil % 60} 分钟`
        : !Number.isFinite(start) ? '时间待定' : end > now ? '考试进行中' : '已结束';
      return { ...exam, minutesUntil, countdown };
    });
}

export function planCourses(groups: CompletionGroup[]) {
  type Row = CompletionGroup['courses'][number] & { group: string; groupCode: string };
  const rows: Row[] = [];
  function append(group: CompletionGroup) {
    for (const course of group.courses) rows.push({ ...course, group: group.name, groupCode: group.code });
    for (const child of group.children) append(child);
  }
  for (const group of groups) append(group);
  return rows;
}

export function sourceId(app: SuperJLU, selection: string, collegeOnly = false): NoticeSource {
  const channels = app.notices.channels().filter(c => !collegeOnly || c.id.startsWith('college:'));
  const exact = channels.find(c => c.id === selection || c.id === 'college:' + selection || c.name === selection);
  const matches = exact ? [exact] : channels.filter(c => c.name.includes(selection));
  if (!selection || matches.length !== 1) throw new CliError('未找到唯一栏目，请先查看栏目列表。');
  return matches[0]!.id;
}

export function noticeRows(app: SuperJLU, source: NoticeSource, options: Options) {
  const limit = int(value(options, 'limit', '30'), '条数', 1);
  return app.notices.search(value(options, 'keyword')).filter(n => n.source === source).slice(0, limit)
    .map(({ id, source, title, dept, publishedAt, pinned, url, read, matched }: NoticeItem) =>
      ({ id, source, title, dept, publishedAt, pinned, url, read, matched }));
}
