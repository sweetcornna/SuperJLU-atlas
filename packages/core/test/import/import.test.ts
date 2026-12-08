import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import fc from 'fast-check';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { decodeUtf8 } from '../../src/import/bytes.ts';
import { parseCsv } from '../../src/import/csv.ts';
import { importGrades, importRows } from '../../src/import/index.ts';
import { fuzzSpreadsheet } from './fuzz.ts';

test('CSV 支持 UTF-8 BOM、GB18030、引号换行和三种分隔符', () => {
  for (const delimiter of [',', ';', '\t']) {
    const payload = Buffer.from('\uFEFF课程' + delimiter + '成绩' + delimiter + '学分\r\n"实验\n课"' + delimiter + '优秀' + delimiter + '2');
    assert.equal(importGrades('成绩.CSV', payload).grades[0]?.name, '实验\n课');
  }
  const encoded = Buffer.from('bf ce b3 cc 2c b3 c9 bc a8 2c d1 a7 b7 d6 0a b2 e2 ca d4 2c 39 30 2c 32'.replace(/\s/g,''), 'hex');
  assert.equal(importGrades('成绩.csv', encoded).grades[0]?.name, '测试');
  assert.equal(importGrades('示例.csv', readFileSync(new URL('../../../../tests/fixtures/grades_demo.csv', import.meta.url))).grades.length > 0, true);
});

test('CSV 字段经双引号转义后可无损读回', () => {
  fc.assert(fc.property(fc.array(fc.string(), { minLength: 1, maxLength: 10 }), values => {
    const line = values.map(value => '"' + value.replace(/"/g, '""') + '"').join(';');
    assert.deepEqual(parseCsv(line, ';'), [values]);
  }));
});

test('畸形 ZIP 与 CFB/BIFF 不会越界或卡死', () => {
  fc.assert(fc.property(fc.uint8Array({ maxLength: 1024 }), bytes => fuzzSpreadsheet(bytes)), { numRuns: 400 });
  assert.throws(() => importGrades('成绩.xlsx', new Uint8Array(5 * 1024 * 1024 + 1)), /5 MB/);
});

test('XLSX 错标 dimension 和 XLS BIFF8 共享字符串、数字及公式缓存与 v1 一致', () => {
  const results = ['sample.xlsx', 'sample.xls'].map(name => {
    const data = readFileSync(new URL(name, import.meta.url));
    return importGrades(name, data).grades.map(grade => [grade.key, grade.scoreText, grade.credit, grade.reportedPoint]);
  });
  const expected = [
    ['["2025-2026 / 1","线性代数","必修",1]', '91.5', 3, 3.85],
    ['["2025-2026 / 1","数据库,基础","选修",1]', '88', 2, 3.8],
    ['["2025-2026 / 1","实验","必修",1]', '优秀', 1.5, 4],
  ];
  for (const grades of results) assert.deepEqual(grades, expected);
});

test('模糊输入保留容器标识，覆盖 ZIP/CFB 内部结构', () => {
  const sources = ['sample.xlsx', 'sample.xls'].map(name => readFileSync(new URL(name, import.meta.url)));
  for (const source of sources) {
    fc.assert(fc.property(fc.array(fc.tuple(fc.integer({ min: 8, max: source.length - 1 }), fc.integer({ min: 0, max: 255 })), { minLength: 1, maxLength: 15 }), changes => {
      const data = Uint8Array.from(source);
      for (const [byte, value] of changes) data[byte] = value;
      fuzzSpreadsheet(data);
    }), { numRuns: 180 });
  }
});

test('REV3-15：导入优先采用总评列，同级最终成绩歧义有明确提示', () => {
  const load = (heading: string) => importGrades('成绩.csv', Buffer.from(`课程名称,${heading},学分\n数学,60,95,2`));
  assert.equal(load('考试成绩,总评成绩').grades[0]?.score, 95);
  assert.throws(() => load('总成绩,总评成绩'), /多个.*总成绩/);
});

test('REV3-16：宽表推断只访问实际单元格', () => {
  const header = ['课程名称', '学分', '自定义分数', ...Array.from({ length: 2000 }, (_, i) => '备注' + i)];
  let emptyLookups = 0;
  const data = Array.from({ length: 80 }, (_, i) => new Proxy(['课程' + i, 2, 75], {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key) && Number(key) >= 3) emptyLookups++;
      return Reflect.get(target, key, receiver);
    },
  }));
  assert.equal(importRows([header, ...data]).grades.length, 80);
  assert.equal(emptyLookups, 0);
});

test('REV3-16：解压大小合规的密集 XLSX 仍受解析预算约束', () => {
  const payload = execFileSync('python3', ['-B', '-c', `
import io, sys, zipfile
out = io.BytesIO()
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
    z.writestr('xl/workbook.xml', '<workbook><sheet name="成绩" r:id="r1"/></workbook>')
    z.writestr('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="r1" Type="/worksheet" Target="sheet.xml"/></Relationships>')
    data = '<row>' + '<c/>' * 1000 + '</row>'
    header = '<row>' + ''.join('<c t="inlineStr"><is><t>' + title + '</t></is></c>' for title in ['课程', '成绩', '学分']) + '</row>'
    z.writestr('xl/sheet.xml', '<worksheet><sheetData>' + header + data * 1000 + '</sheetData></worksheet>')
sys.stdout.buffer.write(out.getvalue())
`]);
  assert.throws(() => importGrades('成绩.xlsx', payload), /XLSX 解析内容过大/);
});

test('REV3-16：逐行读取保留 XLS 稀疏行中的表头和课程', () => {
  const rows: unknown[][] = [];
  rows[4] = ['课程', '成绩', '学分'];
  rows[7] = ['数学', '85', '2'];
  assert.equal(importRows(rows).grades[0]?.score, 85);
});

test('REV3-6：内部 UTF-8 解码与原生解码一致，含截断和畸形字节', () => {
  fc.assert(fc.property(fc.uint8Array({ maxLength: 64 }), fc.boolean(), (bytes, ignoreBOM) => {
    assert.equal(decodeUtf8(bytes, false, ignoreBOM), new TextDecoder('utf-8', { ignoreBOM }).decode(bytes));
  }));
});
