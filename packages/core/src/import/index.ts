import type { Grade } from '../api.ts';
import { ParseError } from '../internal.ts';
import { finite, makeGrades, parseScore } from '../grades/index.ts';
import { badFile, base64Bytes, maxUpload } from './bytes.ts';
import { decodeCsv, parseCsv } from './csv.ts';
import { readXlsx } from './xlsx.ts';
import { readXls } from './xls.ts';

const aliases = {
  name: '课程名 课程名称 科目 科目名称 课程 教学科目 course coursename coursetitle subject subjectname',
  score: '总成绩 成绩 分数 得分 最终成绩 课程成绩 考试成绩 综合成绩 总评 总评成绩 总分 score mark marks grade finalscore finalgrade result',
  nature: '课程性质 性质 课程类型 课程类别 修读类型 修读性质 课程属性 类别 coursetype type nature category',
  credit: '学分 课程学分 修读学分 学分数 credit credits coursecredits',
  point: '绩点 教务绩点 课程绩点 成绩绩点 gradepoint gradepoints gpa gp',
  term: '学年学期 学期 开课学期 修读学期 修读时间 学期名称 semester term academicterm',
  year: '学年 学年度 academicyear year',
};
type Column = keyof typeof aliases;
const names: Record<Column, string> = { name: '课程名', score: '总成绩', credit: '学分', nature: '课程性质', point: '绩点', term: '学年学期', year: '学年' };
const must: Column[] = ['name', 'score', 'credit'];
const clean = (value: unknown): string => value == null ? '' : String(value).trim();
const normalized = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\([^)]*\)|\[[^\]]*\]|[\s_\-:：/]+/g, '');
export interface ImportResult { grades: Grade[]; notes: string[] }

function columns(headers: string[]) {
  const positions = new Map<Column, number>(), used = new Set<number>();
  const labels = headers.map(normalized);
  for (const [field, words] of Object.entries(aliases) as [Column, string][]) {
    for (const word of words.split(' ')) {
      const hits = labels.flatMap((label, i) => label === word && !used.has(i) ? [i] : []);
      if (hits.length > 1) throw badFile(`存在多个同名的${names[field]}列，请区分列名后重新导入`);
      if (hits.length === 1) {
        const index = hits[0]!;
        used.add(index);
        positions.set(field, index);
        break;
      }
    }
  }
  return { positions, used };
}

export function importRows(rows: unknown[][]): ImportResult {
  for (let index = 0; index < Math.min(rows.length, 30); index++) {
    const headers = Array.from(rows[index] ?? [], (value, i) => clean(value) || `未命名列${i + 1}`);
    const { positions, used } = columns(headers);
    if (!positions.has('name') || !positions.has('credit')) continue;
    if (new Set(headers).size !== headers.length) throw badFile('成绩单有重复列名');
    const data = rows.slice(index + 1);
    const notes: string[] = [];
    if (!positions.has('score')) {
      const possible = headers.flatMap((label, i) => {
        if (used.has(i) || /学号|编号|代码|序号|排名|学时|课时|电话|id|rank|hour|code|number|平时|期中|期末|考试|补考|重修/.test(normalized(label))) return [];
        const values = data.flatMap(row => clean(row?.[i]) ? [parseScore(row[i])] : []);
        const valid = values.filter((value): value is number => value !== null).sort((a, b) => a - b);
        if (valid.length < 3 || valid.length / values.length < 0.8) return [];
        const mid = (valid[Math.floor(valid.length / 2)]! + valid[Math.floor((valid.length - 1) / 2)]!) / 2;
        return mid >= 50 ? [i] : [];
      });
      if (possible.length > 1) throw badFile('发现多个可能的成绩列，请将最终成绩列改名为“成绩”或“总成绩”');
      if (possible.length) {
        positions.set('score', possible[0]!);
        notes.push(`根据数据特征将“${headers[possible[0]!]!}”识别为成绩列，请核对导入后的成绩。`);
      }
    }
    if (!positions.has('score')) throw badFile('无法识别成绩单字段：总成绩');
    const mapped = must.flatMap(field => {
      const heading = headers[positions.get(field)!]!;
      return heading !== names[field] ? [`${heading}→${names[field]}`] : [];
    });
    if (mapped.length) notes.push('已识别字段：' + mapped.join('、'));
    if (!positions.has('nature')) notes.push('未提供课程性质，显示为“未标注”。');
    if (!positions.has('point')) notes.push('未提供单科绩点，计算时使用所选规则。');
    const grades = makeGrades(data.flatMap(row => {
      const field = (column: Column) => clean(row[positions.get(column) ?? -1]);
      const name = field('name');
      if (!name || /^(?:合计|总计|汇总|平均|平均成绩)$/.test(name)) return [];
      let term = field('term');
      const year = field('year');
      if (year && !term.includes(year)) term = term ? `${year} / ${term}` : year;
      const point = finite(field('point'));
      return [{ name, nature: field('nature'), scoreText: field('score'), term, credit: finite(field('credit')) ?? 0,
        reportedPoint: point !== null && point >= 0 ? point : null }];
    }));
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
