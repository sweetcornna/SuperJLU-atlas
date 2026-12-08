import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import fc from 'fast-check';
import { readFileSync } from 'node:fs';
import { crc32, deflateRawSync } from 'node:zlib';
import { decodeUtf8 } from '../../src/import/bytes.ts';
import { parseCsv } from '../../src/import/csv.ts';
import { importGrades, importRows } from '../../src/import/index.ts';
import { fuzzSpreadsheet } from './fuzz.ts';
import { budget } from '../budget.ts';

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
  const row = '<row>' + '<c/>'.repeat(1000) + '</row>';
  const payload = xlsx(headingRow + row.repeat(1000));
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

const headingRow = '<row>' + ['课程', '学分', '成绩'].map(title => '<c t="inlineStr"><t>' + title + '</t></c>').join('') + '</row>';

function xlsx(sheet: string, shared = '', sheetAttrs = ''): Buffer {
  const files = {
    'xl/workbook.xml': '<workbook><sheet name="成绩" ' + sheetAttrs + ' r:id="r1"/></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="r1" Type="/worksheet" Target="sheet.xml"/></Relationships>',
    'xl/sheet.xml': sheet,
    'xl/sharedStrings.xml': '<sst>' + shared + '</sst>',
  };
  const locals: Buffer[] = [], central: Buffer[] = [];
  let offset = 0;
  for (const [path, xml] of Object.entries(files)) {
    const name = Buffer.from(path), input = Buffer.from(xml), packed = deflateRawSync(input);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(input), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(input.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, packed);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    local.copy(entry, 6, 4, 30);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, name);
    offset += local.length + name.length + packed.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

test('F-1：XLSX 未闭合的行和单元格标签在 50 ms 内结束', () => {
  const check = (prefix: string, tag: 'row' | 'c') => {
    const tokens = prefix.repeat(10_000);
    const data = xlsx(tag === 'row' ? '<sheetData>' + tokens : '<row>' + tokens + '</row>');
    const at = performance.now();
    assert.throws(() => importGrades('测试.xlsx', data), /未找到成绩单表头/);
    assert.ok(performance.now() - at < budget(50));
  };
  check('<row ', 'row');
  check('<c ', 'c');
  const name = fc.stringMatching(/^[a-z][a-z0-9_-]{0,8}$/);
  const prefix = fc.constantFrom(' ', ' a="', " a='");
  fc.assert(fc.property(fc.constantFrom('row', 'c'), fc.option(name), name, prefix, (tag, ns, other, tail) => {
    check('<' + (ns ? ns + ':' : '') + tag + tail + '<' + other + ' ', tag);
  }), { seed: 9395, numRuns: 10 });
});

test('F-2：未闭合的 XLSX 注音标签在 50 ms 内结束，完整注音不写入成绩', () => {
  const check = (prefix: string) => {
    const row = '<row><c t="s"><v>0</v></c><c><v>2</v></c><c><v>90</v></c></row>';
    const data = xlsx(headingRow + row, '<si><t>数学</t><s:rPh><t>读音</t></s:rPh><t>课</t>' + prefix.repeat(10_000) + '</si>');
    const at = performance.now();
    assert.equal(importGrades('测试.xlsx', data).grades[0]?.name, '数学课');
    assert.ok(performance.now() - at < budget(50));
  };
  check('<rPh>');
  fc.assert(fc.property(fc.stringMatching(/^[a-z]{0,6}$/), fc.constantFrom('>', ' sb="1">'), (ns, tail) =>
    check('<' + (ns ? ns + ':' : '') + 'rPh' + tail)), { seed: 9396, numRuns: 10 });
});

test('F-8：5 MB 超宽 CSV 在 200 ms 内给出列数提示', () => {
  const bytes = Buffer.alloc(5_000_000, ',');
  const at = performance.now();
  assert.throws(() => importGrades('测试.csv', bytes), /CSV.*16384 列/);
  assert.ok(performance.now() - at < budget(200));
  assert.equal(importGrades('测试.csv', Buffer.from('课程;学分;成绩\n"' + ','.repeat(16_385) + '";2;90')).grades.length, 1);
});

test('F-1/F-8：重复的表头括号与名称空间属性前缀在线性时间内处理', () => {
  const noisy = '('.repeat(20_000) + '['.repeat(20_000) + '未闭合';
  const attributes = 'a:other="x" '.repeat(10_000);
  const data = xlsx(headingRow + '<row><c><v>数学</v></c><c><v>2</v></c><c><v>90</v></c></row>', '', attributes);
  const at = performance.now();
  assert.equal(importGrades('测试.csv', Buffer.from(`课程（名称）,学分[选填],成绩,${noisy}\n数学,2,90,备注`)).grades[0]?.name, '数学');
  assert.equal(importGrades('测试.xlsx', data).grades[0]?.name, '数学');
  assert.ok(performance.now() - at < budget(50));
});

test('F-1 正则排查：无原生 URL 时解析长路径和 Unicode 片段', async () => {
  const native = globalThis.URL;
  let URL: typeof globalThis.URL;
  try {
    Object.defineProperty(globalThis, 'URL', { value: undefined });
    ({ URL } = await import('../../src/net/globals.ts'));
  } finally {
    Object.defineProperty(globalThis, 'URL', { value: native });
  }
  const segment = 'a'.repeat(10_000);
  const base = 'https://example.test/' + segment + '/';
  const at = performance.now();
  assert.equal(new URL('child', base).href, base + 'child');
  assert.equal(new URL(base + '#\u2028页').href, base + '#%E2%80%A8%E9%A1%B5');
  assert.ok(performance.now() - at < budget(50));
});
