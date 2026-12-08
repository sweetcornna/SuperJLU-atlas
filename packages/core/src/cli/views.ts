import type { GradeApp } from '../grades/index.ts';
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

export function gpa(app: GradeApp, options: Options) {
  const { prefs, schemes, grades, sync, gradeSource } = app.state.get();
  if (!grades.length && sync.grades.status !== 'ok' && gradeSource === 'school') throw new CliError('本地暂无成绩，请先同步。');
  const name = value(options, 'scheme', prefs.defaultScheme);
  const scheme = schemes.find(s => s.id === name) ?? schemes.find(s => s.name === name);
  if (!scheme) throw new CliError('找不到绩点方案，请用 gpa --list-schemes 查看方案。');

  const rule = options.rule ? oneOf(value(options, 'rule'), ['auto', 'jlu-2016', 'jlu-new', 'reported'], '绩点规则') : undefined;
  const terms = value(options, 'term').split(',').map(t => t.trim()).filter(Boolean);
  return app.grades.compute({ scheme: scheme.id, rule, terms: terms.length ? terms : undefined });
}
