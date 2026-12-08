import assert from 'node:assert/strict';
import test from 'node:test';
import { createMcpHandler } from '../../src/mcp/index.ts';
import { fakeSuperJLU } from './fake.ts';
import { request } from './protocol-fixture.ts';

function matches(schema, value) {
  if ('anyOf' in schema) return schema.anyOf.some(candidate => matches(candidate, value));
  if ('const' in schema) return schema.const === value;
  if (schema.type === 'object') {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      && schema.required.every(key => Object.hasOwn(value, key))
      && Object.keys(value).every(key => schema.properties[key] && matches(schema.properties[key], value[key]));
  }
  if (schema.type === 'array') return Array.isArray(value) && value.length <= (schema.maxItems ?? Infinity) && value.every(item => matches(schema.items, item));
  if (schema.type === 'null') return value === null;
  if (schema.type === 'integer') return Number.isInteger(value);
  return typeof value === schema.type;
}

test('每个 MCP 工具都有双语说明、有效的结构化结果和文本回退', async () => {
  const { app } = fakeSuperJLU();
  const handle = createMcpHandler(app);
  const examples = {
    courses_today: {},
    courses_on_day: { week: 2, weekday: 3 },
    courses_in_week: { week: 2 },
    next_class: {},
    list_grades: { term: '2026-1' },
    gpa_schemes: {},
    compute_gpa: { rule: 'auto' },
    compute_gpa_with_scheme: { scheme: 'comprehensive', rule: 'jlu-2016' },
    official_gpa: {},
    exams: {},
    academic_progress: {},
    plan_courses: { status: '在修', group: '选修' },
    timetable_adjustments: {},
    list_campuses: {},
    list_buildings: { campus: '01' },
    list_room_types: {},
    free_rooms: { campus: '01', date: '2026-09-09', periods: '1-2', room_type: 't1' },
    search_notices: { keyword: '图书馆' },
    notice_channels: {},
    notice_detail: { id: 'oa-1' },
    oa_notices: {},
    college_notices: { college: '计算机' },
    oa_new_matches: { since: '2026-09-01T00:00:00' },
    campus_links: {},
    sessions_status: {},
    session_status: {},
  };
  const manifest = [];
  let cursor;
  do {
    const { result } = await handle(request('tools/list', { cursor }));
    manifest.push(...result.tools);
    cursor = result.nextCursor;
  } while (cursor);
  assert.deepEqual(manifest.map(tool => tool.name).sort(), Object.keys(examples).sort());
  for (const tool of manifest) {
    assert.match(tool.description, /[\u4e00-\u9fff].*[A-Za-z]/u);
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.equal(tool.outputSchema.type, 'object', tool.name);
    for (const property of Object.values(tool.inputSchema.properties)) assert.ok(property.examples.length);
    const { result } = await handle(request('tools/call', { name: tool.name, arguments: examples[tool.name] }));
    assert.equal(result.isError, undefined, tool.name + ': ' + result.content[0].text);
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent, tool.name);
    assert.equal(matches(tool.outputSchema, result.structuredContent), true, tool.name);
  }
});

test('大成绩表和通知正文分页后可以继续读取，通知只返回文本与链接', async () => {
  const { app, state } = fakeSuperJLU();
  const grade = state.grades[0]!;
  state.grades = Array.from({ length: 80 }, (_, i) => ({ ...grade, key: String(i), name: '长'.repeat(2_000) }));
  const normal = app.notices.detail;
  app.notices.detail = async id => ({ ...(await normal(id)), text: 'a'.repeat(3999) + '🧪' + 'b'.repeat(5000) });
  const handle = createMcpHandler(app);
  const grades = async offset => (await handle(request('tools/call', { name: 'list_grades', arguments: { offset, limit: 50 } }))).result.structuredContent;
  const first = await grades(0);
  assert.equal(first.total, 80);
  assert.ok(first.items.length > 0 && first.items.length < 50);
  assert.equal(first.items[0].name.length, 1024);
  assert.equal((await grades(first.nextOffset)).items[0].key, String(first.nextOffset));

  const detail = async text_offset => (await handle(request('tools/call', { name: 'notice_detail', arguments: { id: 'oa-1', text_offset } }))).result.structuredContent;
  const part = await detail(0);
  assert.equal(part.text.length, 3999);
  assert.equal(part.nextTextOffset, 3999);
  assert.equal(part.html, undefined);
  assert.equal(part.attachments.items[0].url, 'https://example.test/attachment');
  assert.ok((await detail(part.nextTextOffset)).text.startsWith('🧪'));
});

test('auto 按入学年级选择规则，省略 rule 保留 App 偏好', async () => {
  const { app, calls, state } = fakeSuperJLU();
  state.prefs.gpaRule = 'reported';
  app.grades.rules = () => [{ id: 'jlu-new', label: '新版', summary: '示例', verified: true, cohorts: { from: 2026 } }];
  const handle = createMcpHandler(app);
  await handle(request('tools/call', { name: 'compute_gpa', arguments: {} }));
  await handle(request('tools/call', { name: 'compute_gpa', arguments: { rule: 'auto' } }));
  assert.deepEqual(calls.map(call => call.args[0].rule), [undefined, 'jlu-new']);
});

test('向同一服务短时发送过多工具调用，返回工具错误并保留 ping', async () => {
  const { app } = fakeSuperJLU();
  const handle = createMcpHandler(app);
  const call = () => handle(request('tools/call', { name: 'session_status' }));
  for (let i = 0; i < 120; i++) assert.equal((await call()).result.isError, undefined);
  assert.equal((await call()).result.isError, true);
  assert.equal((await handle(request('ping'))).result.resultType, 'complete');
});
