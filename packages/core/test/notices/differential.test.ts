import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { collegeChannels, parseCollegeDetail, parseCollegeList } from '../../src/notices/college.ts';
import { oaAttachmentUrl, parseOaDetail, parseOaList } from '../../src/notices/oa.ts';
import { parseRoom, parseRoomProtocol, roomForm } from '../../src/rooms/index.ts';

interface LegacyItem {
  id: string; title: string; dept: string; time: string; top: boolean; url: string; channel: string;
}
interface LegacyBody { html: string; text: string; attachments: { name: string; url: string }[] }
type LegacyArticle = LegacyBody & { title: string; time_dept: string };
type LegacyList = { items: LegacyItem[]; channels: Record<string, string>; total_pages: number | null };

const python = spawnSync(process.env.BC3_PYTHON ?? 'python3',
  ['-B', '-m', 'packages.core.test.notices.legacy_vectors'], {
    cwd: fileURLToPath(new URL('../../../../', import.meta.url)), encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
  });
if (python.status !== 0) throw new Error(python.stderr || String(python.error));
const vectors = JSON.parse(python.stdout) as {
  oa_lists: [string, string, LegacyList][];
  oa_details: [string, string, LegacyArticle][];
  college_lists: [string, string, LegacyItem[]][];
  college_details: [string, string, string, LegacyBody][];
  deep_details: [string, string, string, string][];
  catalog: Record<string, string>;
  room: [unknown, { fields: string[]; dicts: Record<string, string>; actions: string[] },
    Record<string, string>, Record<string, unknown>[], { name: string; building: string; seats: string; kind: string }[]];
};
const ref = new Date('2026-11-03T02:00:00Z');

function item({ id, title, dept, time, top, url }: LegacyItem) {
  return { id, title, dept, publishedAt: time ? time.replace(' ', 'T') : null, pinned: top, url };
}

for (const [name, html, legacy] of vectors.oa_lists) test(`OA 列表差分 ${name}`, () => {
  assert.deepEqual(parseOaList(html, ref), { totalPages: legacy.total_pages, channels: legacy.channels,
    items: legacy.items.map(i => ({ ...item(i), channel: i.channel })) });
});

function sameOutput<T>(actual: T, expected: T, label: string) {
  if (typeof actual === 'string' && typeof expected === 'string' && actual !== expected) {
    let i = 0;
    while (actual[i] === expected[i]) i++;
    assert.equal(actual.slice(Math.max(0, i - 30), i + 140), expected.slice(Math.max(0, i - 30), i + 140), `${label}，首处差异 ${i}`);
  }
  assert.deepEqual(actual, expected, label);
}

for (const [name, html, legacy] of vectors.oa_details) test(`OA 详情差分 ${name}`, () => {
  const { images, timeDept, ...actual } = parseOaDetail(html);
  assert.equal(actual.title, legacy.title);
  assert.equal(timeDept, legacy.time_dept);
  sameOutput(actual.text, legacy.text, '纯文本');
  sameOutput(actual.html, legacy.html, 'HTML');
  assert.deepEqual(actual.attachments, legacy.attachments);
  assert.equal(images.length, new Set(legacy.html.match(/<img src="[^"]+"/g)).size);
});

for (const [ch, html, legacy] of vectors.college_lists) test(`学院列表差分 ${ch}`, () => {
  const actual = parseCollegeList(html, `college:${ch}`);
  assert.deepEqual(actual, legacy.map(i => ({ ...item(i), source: `college:${ch}`, read: false, matched: [] })));
});

for (const [name, url, html, legacy] of vectors.college_details) test(`学院详情差分 ${name}`, () => {
  const actual = parseCollegeDetail(html, url);
  sameOutput(actual.text, legacy.text, '纯文本');
  sameOutput(actual.html, legacy.html, 'HTML');
  assert.deepEqual(actual.attachments, legacy.attachments);
});

for (const [name, url, html, text] of vectors.deep_details) test(`F-4：HTML 限深正文与 v1 差分 ${name}`, () => {
  assert.ok(text.includes('正文'));
  assert.equal(parseCollegeDetail(html, url).text, text);
  assert.equal(parseOaDetail(html.replace('v_news_content', 'content_font')).text, text);
});

test('全部学院目录与 v1 一致', () => {
  assert.deepEqual(Object.fromEntries([...collegeChannels].map(([id, c]) => [id.slice(8), c.name])), vectors.catalog);
});

test('空教室元数据、请求、回放行与 v1 差分', () => {
  const [meta, parsed, form, rows, legacy] = vectors.room;
  const protocol = parseRoomProtocol(meta);
  assert.deepEqual([...protocol.fields].sort(), parsed.fields);
  assert.deepEqual(protocol.dicts, parsed.dicts);
  assert.equal('/jwapp/sys/kxjas/' + protocol.action, parsed.actions[0]);
  const current = roomForm({ campusId: '01', date: '2026-10-15', periods: [1, 2] }, protocol, '', '2026-2027-1');
  assert.deepEqual(Object.fromEntries(Object.entries(current).map(([k, v]) => [k, String(v)])), form);
  assert.deepEqual(rows.map(row => {
    const r = parseRoom(row, '01')!;
    return { name: r.name, building: r.building, type: r.type, seats: r.seats };
  }), legacy.map(r => ({ name: r.name, building: r.building, type: r.kind, seats: r.seats ? Number(r.seats) : null })));
});

test('core-B40：OA 三层编码与服务端向量逐字节相同', () => {
  const url = oaAttachmentUrl('2026110309101223920408755.pdf', '附件1：吉林大学“2+3”辅导员专项考核工作实施办法.pdf', '71736581');
  assert.equal(new URL(url).searchParams.get('res'),
    'VFdwQmVVNXFSWGhOUkUxM1QxUkZkMDFVU1hsTmVtdDVUVVJSZDA5RVl6Rk9VelYzV2tkYVFUWmFi'
    + 'VVUxVEhVeVRXVXJPRzExVjFGcApaV0ZsYkN0WGEzQXJWM1J3ZFV0QmJrUkpjZ3BOSzB0QmJtVnBL'
    + 'MmhsVjNaMlQxZFNiVTlUTkdzcmJXaDFaV2xCWnl0aFozVlBWek53ClpWTTViazlYZFc1MVlWZDJa'
    + 'VmRMYm5WaGVteFROWGRhUjFwQlRucEZNMDE2V1RGUFJFVTlkMmhwY2c9PQ==');
});
