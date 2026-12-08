import { flatMap, matchAll } from '../compat.ts';
import type { Grade } from '../api.ts';
import { ParseError } from '../internal.ts';
import { finite, makeGrades, parseScore } from '../grades/index.ts';
import { badFile, base64Bytes, maxUpload } from './bytes.ts';
import { decodeCsv, parseCsv } from './csv.ts';
import { readXlsx } from './xlsx.ts';
import { readXls } from './xls.ts';

const aliases = {
  name: '课程名 课程名称 科目 科目名称 课程 教学科目 course coursename coursetitle subject subjectname',
  nature: '课程性质 性质 课程类型 课程类别 修读类型 修读性质 课程属性 类别 coursetype type nature category',
  credit: '学分 课程学分 修读学分 学分数 credit credits coursecredits',
  point: '绩点 教务绩点 课程绩点 成绩绩点 gradepoint gradepoints gpa gp',
  term: '学年学期 学期 开课学期 修读学期 修读时间 学期名称 semester term academicterm',
  year: '学年 学年度 academicyear year',
};
const scoreLabels = [
  new Set('总成绩 最终成绩 综合成绩 总评 总评成绩 总分 finalscore finalgrade'.split(' ')),
  new Set('成绩 分数 得分 课程成绩 score mark marks grade result'.split(' ')),
  new Set(['考试成绩']),
];
type Column = keyof typeof aliases | 'score';
type SheetRows = Iterable<unknown[] | undefined>;
const names: Record<Column, string> = { name: '课程名', score: '总成绩', credit: '学分', nature: '课程性质', point: '绩点', term: '学年学期', year: '学年' };
const must: Column[] = ['name', 'score', 'credit'];
const clean = (value: unknown): string => value == null ? '' : String(value).trim();
function normalized(value: string): string {
  const label = value.normalize('NFKC').toLowerCase();
  const lastParen = label.lastIndexOf(')'), lastBracket = label.lastIndexOf(']');
  const openings = /[([]/g;
  const parts: string[] = [];
  let at = 0;
  for (const match of matchAll(label, openings)) {
    const i = match.index;
    const paren = match[0] === '(';
    if (i < at || i >= (paren ? lastParen : lastBracket)) continue;
    parts.push(label.slice(at, i));
    at = label.indexOf(paren ? ')' : ']', i + 1) + 1;
  }
  parts.push(label.slice(at));
  return parts.join('').replace(/[\s_\-:：/]+/g, '');
}
export interface ImportResult { grades: Grade[]; notes: string[] }

function columns(headers: string[]) {
  const positions = new Map<Column, number>(), used = new Set<number>();
  const labels = headers.map(normalized);
  for (const [field, words] of Object.entries(aliases) as [keyof typeof aliases, string][]) {
    for (const word of words.split(' ')) {
      const hits = flatMap(labels, (label, i) => label === word && !used.has(i) ? [i] : []);
      if (hits.length > 1) throw badFile(`存在多个同名的${names[field]}列，请区分列名后重新导入`);
      if (hits.length === 1) {
        const index = hits[0]!;
        used.add(index);
        positions.set(field, index);
        break;
      }
    }
  }
  return { positions, used, labels };
}

function scoreColumn(labels: string[], used: Set<number>): number | undefined {
  for (const names of scoreLabels) {
    const hits = flatMap(labels, (label, i) => !used.has(i) && names.has(label) ? [i] : []);
    if (hits.length > 1) throw badFile('存在多个同级的总成绩列，请区分列名后重新导入');
    if (hits.length === 1) return hits[0];
  }
}
function inferScore(rows: SheetRows, labels: string[], used: Set<number>): number | undefined {
  const candidates = new Map<number, { nonempty: number; numeric: number[] }>();
  labels.forEach((label, i) => {
    if (!used.has(i) && !/学号|编号|代码|序号|排名|学时|课时|电话|id|rank|hour|code|number|平时|期中|期末|考试|补考|重修/.test(label)) {
      candidates.set(i, { nonempty: 0, numeric: [] });
    }
  });
  for (const row of rows) {
    if (!row) continue;
    for (const index of Object.keys(row)) {
      const stat = candidates.get(Number(index));
      if (!stat) continue;
      const value = clean(row[Number(index)]);
      if (!value) continue;
      stat.nonempty++;
      const score = parseScore(value);
      if (score !== null) stat.numeric.push(score);
    }
  }
  let possible: number | undefined;
  for (const [index, { nonempty, numeric }] of candidates) {
    if (numeric.length < 3 || numeric.length / nonempty < 0.8) continue;
    numeric.sort((a, b) => a - b);
    const mid = (numeric[Math.floor(numeric.length / 2)]! + numeric[Math.floor((numeric.length - 1) / 2)]!) / 2;
    if (mid < 50) continue;
    if (possible !== undefined) throw badFile('发现多个可能的成绩列，请将最终成绩列改名为“成绩”或“总成绩”');
    possible = index;
  }
  return possible;
}

export function importRows(rows: SheetRows): ImportResult {
  const iterator = rows[Symbol.iterator]();
  for (let index = 0; index < 30; index++) {
    const next = iterator.next();
    if (next.done) break;
    if (!next.value) continue;
    const headers = Array.from(next.value, (value, i) => clean(value) || `未命名列${i + 1}`);
    const { positions, used, labels } = columns(headers);
    if (!positions.has('name') || !positions.has('credit')) continue;
    const notes: string[] = [];
    let data: SheetRows = { [Symbol.iterator]: () => iterator };
    let score = scoreColumn(labels, used);
    if (new Set(headers).size !== headers.length) throw badFile('成绩单有重复列名');
    if (score === undefined) {
      score = inferScore(data, labels, used);
      if (score === undefined) throw badFile('无法识别成绩单字段：总成绩');
      const again = rows[Symbol.iterator]();
      for (let i = 0; i <= index; i++) again.next();
      data = { [Symbol.iterator]: () => again };
      notes.push(`根据数据特征将“${headers[score]!}”识别为成绩列，请核对导入后的成绩。`);
    }
    positions.set('score', score);
    const mapped = flatMap(must, field => {
      const heading = headers[positions.get(field)!]!;
      return heading !== names[field] ? [`${heading}→${names[field]}`] : [];
    });
    if (mapped.length) notes.push('已识别字段：' + mapped.join('、'));
    if (!positions.has('nature')) notes.push('未提供课程性质，显示为“未标注”。');
    if (!positions.has('point')) notes.push('未提供单科绩点，计算时使用所选规则。');
    const records = [];
    for (const row of data) {
      if (!row) continue;
      const field = (column: Column) => clean(row[positions.get(column) ?? -1]);
      const name = field('name');
      if (!name || /^(?:合计|总计|汇总|平均|平均成绩)$/.test(name)) continue;
      let term = field('term');
      const year = field('year');
      if (year && !term.includes(year)) term = term ? `${year} / ${term}` : year;
      const point = finite(field('point'));
      records.push({ name, nature: field('nature'), scoreText: field('score'), term, credit: finite(field('credit')) ?? 0,
        reportedPoint: point !== null && point >= 0 ? point : null });
    }
    const grades = makeGrades(records);
    if (!grades.length) throw badFile('已识别表头，但没有找到课程记录');
    return { grades, notes };
  }
  throw badFile('未找到成绩单表头，请确保有课程名称、成绩和学分列');
}

export function importGrades(name: string, data: Uint8Array): ImportResult {
  if (data.length > maxUpload) throw badFile('成绩单不能超过 5 MB');
  const kind = name.toLowerCase().split('.').pop();
  if (kind === 'csv') {
    const csv = decodeCsv(data);
    const failures: ParseError[] = [];
    for (const delimiter of [',', ';', '\t']) {
      try { return importRows(parseCsv(csv, delimiter)); } catch (error) {
        if (!(error instanceof ParseError)) throw error;
        failures.push(error);
      }
    }
    throw failures.find(error => !error.message.startsWith('未找到成绩单表头')) ?? failures[0]!;
  }
  if (kind !== 'xls' && kind !== 'xlsx') throw badFile('请选择 CSV、XLSX 或 XLS 成绩单');
  try {
    const failures: ParseError[] = [];
    for (const sheet of kind === 'xlsx' ? readXlsx(data) : readXls(data)) {
      try {
        const result = importRows(sheet.rows);
        return { ...result, notes: [`已读取工作表“${sheet.name}”。`, ...result.notes] };
      } catch (error) {
        if (!(error instanceof ParseError)) throw error;
        failures.push(error);
      }
    }
    throw failures.find(error => !error.message.startsWith('未找到成绩单表头')) ?? failures[0] ?? badFile('工作簿没有可读取的成绩表');
  } catch (error) {
    if (error instanceof ParseError) throw error;
    throw badFile(`${kind.toUpperCase()} 文件已损坏或格式不受支持`);
  }
}

export const importBase64Grades = (name: string, base64: string) => importGrades(name, base64Bytes(base64, maxUpload));
