import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import fc from 'fast-check';
import { readFileSync } from 'node:fs';
import { parseCsv } from '../../src/import/csv.ts';
import { importGrades } from '../../src/import/index.ts';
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
