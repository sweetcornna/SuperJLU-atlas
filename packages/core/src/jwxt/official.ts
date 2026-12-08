import { flatMap, fromEntries } from '../compat.ts';
import type { Grade, ModuleStatus, OfficialGpa } from '../api.ts';
import type { Persist } from '../internal.ts';
import { NetworkError, ParseError, SessionExpiredError } from '../internal.ts';
import { isRow, s } from './rows.ts';
import type { Row } from './rows.ts';
import type { SavedState } from '../state.ts';

const abbreviations = [
  ['ZGCJGPA', '官方GPA（最高成绩）'], ['CJDPM', '成绩排名'], ['XZNJ', '年级'], ['YXDM', '学院'], ['ZYDM', '专业'], ['BJDM', '班级'],
  ['PJJD', '平均绩点'], ['JQPJF', '加权平均分'], ['PJF', '平均分'], ['SYBXKGPA', '全部必修课绩点'],
  ['SYBXXXKGPA', '全部必修+选修绩点'], ['XQBXKGPA', '本学期必修课绩点'], ['XQBXXXKGPA', '本学期必修+选修绩点'],
  ['XQPJF', '本学期平均分'], ['GPA', '绩点（学期统计）'], ['JDF', '绩点分'], ['HDXF', '获得学分'], ['XKXF', '选课学分'],
  ['PPJDCX', '平均学分绩点（初修）'], ['PPJDZG', '平均学分绩点（最高）'], ['BXKPPJD', '必修课平均学分绩点'],
  ['XWKPJJDCX', '学位课绩点（初修）'], ['XWKPJJDZG', '学位课绩点（最高）'], ['SSPJF', '算术平均分'],
  ['XWKJQPJF', '学位课加权平均分'], ['BXKHDXF', '必修课已获学分'], ['XXKHDXF', '选修课已获学分'],
  ['XWKHDXF', '学位课已获学分'], ['BXKBJGXF', '必修课不及格学分'],
] as const;
const labels = new Map<string, string>(abbreviations);
const summaryKeys = new Set('GPA PJJD JQPJF PJF XQPJF SSPJF SYBXKGPA SYBXXXKGPA XQBXKGPA XQBXXXKGPA PPJDCX PPJDZG BXKPPJD XWKPJJDCX XWKPJJDZG XWKJQPJF ZGCJGPA'.split(' '));
const skip = new Set('XH XM WID SFFB XNXQDM XNXQ XN XQ PYFADM PYFAMC TJLX SFZJH SJHM DZYX'.split(' '));
const root = '/jwapp/sys/cjcx/';
export const gpaPaths = ['modules%2Acjcx', 'modules*cjcx', 'modules/cjcx', 'modules'].map(prefix => root + prefix + '/rxylgpacx/rxylgpacxcx.do');
export const GPA_ENDPOINT = 'gpa_endpoint';
export type EmapCall = (app: string, path: string, form?: Record<string, string | number>) => Promise<unknown>;

export function parseOfficial(row: Row, captions: ReadonlyMap<string, string> = new Map()): OfficialGpa['items'] {
  const keys = new Set([...labels.keys(), ...Object.keys(row)]);
  return flatMap([...keys], key => {
    if (!Object.hasOwnProperty.call(row, key) || skip.has(key) || key.endsWith('_DISPLAY') || !/^[A-Z][A-Z0-9_]{1,30}$/.test(key)) return [];
    const value = s(row[key + '_DISPLAY']) || s(row[key]);
    return value ? [{ key, label: captions.get(key) || labels.get(key) || key, value }] : [];
  });
}
function hasSummary(row: Row): boolean {
  return Object.keys(row).some(key => summaryKeys.has(key));
}
function resultRows(value: unknown, broader: boolean): Row[] {
  if (!isRow(value)) return [];
  const datas = value.datas;
  const rowList = (block: unknown) => Array.isArray(block) ? block.filter(isRow) :
    isRow(block) && Array.isArray(block.rows) ? block.rows.filter(isRow) : broader && isRow(block) ? [block] : [];
  if (Array.isArray(datas)) return datas.filter(isRow);
  if (isRow(datas)) {
    const result = Object.values(datas).map(rowList).find(rows => rows.length);
    if (result?.length) return result;
  }
  return broader ? [value, ...flatMap([value.data, value.result, value.rows], rowList)] : [];
}
function readCaptions(data: unknown): Map<string, string> {
  const captions = new Map<string, string>();
  const stack = [data];
  while (stack.length) {
    const item = stack.pop();
    if (Array.isArray(item)) for (const child of item) stack.push(child);
    if (!isRow(item)) continue;
    const name = s(item.name), caption = s(item.caption);
    if (name && caption) captions.set(name, caption);
    for (const child of Object.values(item)) if (child && typeof child === 'object') stack.push(child);
  }
  return captions;
}

export function unavailable(error: unknown): boolean {
  if (error instanceof SessionExpiredError) return false;
  if (error instanceof NetworkError) return error.kind === 'http' && [400, 403, 404, 405, 500, 501].includes(error.status ?? 0);
  return error instanceof ParseError;
}

async function tryEmap(call: EmapCall, path: string, form: Record<string, string>): Promise<unknown> {
  try {
    return await call('cjcx', path, form);
  } catch (error) {
    if (!unavailable(error)) throw error;
    return null;
  }
}
export async function fetchOfficial(call: EmapCall, persist: Persist, now: () => string,
  student: () => Promise<{ xh: string; term?: string }>, getGrades: () => Promise<Grade[]>): Promise<OfficialGpa> {
  const cached = await persist.get<string>(GPA_ENDPOINT);
  const paths = cached && gpaPaths.includes(cached) ? [...new Set([cached, ...gpaPaths])] : gpaPaths;
  for (const path of paths) {
    const data = await tryEmap(call, path, { pageSize: '10', pageNumber: '1' });
    const rows = resultRows(data, false);
    const row = rows.find(hasSummary) ?? rows[0];
    if (!row || (!/[＊*]|%2A/.test(path) && !hasSummary(row))) continue;
    const initial = parseOfficial(row);
    if (!initial.length || !hasSummary(row) && !initial.some(item => labels.has(item.key))) continue;

    const metaPath = path.replace('/rxylgpacx/rxylgpacxcx.do', '/rxylgpacx.do');
    const meta = await tryEmap(call, metaPath, { '*json': '1' });
    const items = parseOfficial(row, readCaptions(meta));
    if (cached !== path) await persist.set(GPA_ENDPOINT, path);
    return { source: 'official', items, fetchedAt: now() };
  }

  const { xh, term } = await student();
  if (xh) {
    for (const endpoint of ['cxxspjjdxx', 'cxsfwfcsj', 'cxcjcxsfkf', 'cxzxfaxfjd']) {
      const path = root + 'modules/cjcx/' + endpoint + '.do';
      const alternatives = endpoint === 'cxzxfaxfjd' ?
        [fromEntries(Array.from({ length: 6 }, (_, i) => ['XH' + (i + 1), xh])), { XH: xh }] :
        [{ XH: xh }, ...(term ? [{ XH: xh, XNXQDM: term }] : [])];
      for (const form of alternatives) {
        const data = await tryEmap(call, path, form as Record<string, string>);
        const row = resultRows(data, true).find(hasSummary);
        if (row) return { source: 'official', items: parseOfficial(row), fetchedAt: now() };
      }
    }
  }
  const fallback = fallbackOfficialGpa(await getGrades(), now());
  if (!fallback) throw new ParseError('officialGpa', '未找到可用的官方绩点');
  return fallback;
}

export function fallbackOfficialGpa(records: Grade[], fetchedAt: string): OfficialGpa | null {
  const grades = records.filter(grade => grade.credit > 0 && grade.reportedPoint !== null);
  const credits = grades.reduce((total, grade) => total + grade.credit, 0);
  if (!credits) return null;
  return { source: 'grades_jw_point', fetchedAt, items: [
    { key: 'JW_WEIGHTED', label: '教务单科绩点学分加权（全部课程）',
      value: (grades.reduce((total, grade) => total + grade.credit * grade.reportedPoint!, 0) / credits).toFixed(3) },
    { key: 'JW_COUNT', label: '含教务绩点的课程数', value: String(grades.length) },
  ] };
}

export function commitGradeSync(record: SavedState, result: Grade[] | OfficialGpa, status: ModuleStatus): ModuleStatus {
  if (Array.isArray(result)) {
    record.schoolGrades = result;
    if (record.officialGpa?.source === 'grades_jw_point') {
      record.officialGpa = fallbackOfficialGpa(result, record.officialGpa.fetchedAt);
    }
  } else if (result.source === 'official') record.officialGpa = result;
  else if (record.officialGpa?.source !== 'official') {
    record.officialGpa = fallbackOfficialGpa(record.schoolGrades, result.fetchedAt);
    if (!record.officialGpa) return { ...status, status: 'error', error: { code: 'parse', message: '未找到可用的官方绩点' } };
  }
  return status;
}
