import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { parseCollegeDetail, parseCollegeList } from '../../src/notices/college.ts';
import { oaAttachmentUrl, parseOaDetail, parseOaList, parseOaTime } from '../../src/notices/oa.ts';
import { parseHtml } from '../../src/html/index.ts';
import { parseRoom, parseRoomProtocol, roomForm } from '../../src/rooms/index.ts';
import { compareVersions } from '../../src/update/index.ts';

const fc = createRequire(import.meta.url)('fast-check') as typeof import('fast-check');

test('fast-check：各正文解析器接受畸形输入，清洗结果只输出白名单内元素', () => {
  const pieces = fc.array(fc.oneof(fc.constantFrom('<script>', '</script>', '<iframe>', '<div>', '</div>', '<img alt="',
    '<p onclick="bad">', '<a href="javascript:bad">', '<img src="//stranger.example/x.png">', '<p>', '&gt;', '">', '</p>'),
  fc.string({ unit: 'grapheme', maxLength: 15 })), { maxLength: 70 });
  const safe = /^(?:a|img|br|p|strong|em|u|ul|ol|li|table|thead|tbody|tr|td|th|h[34]|blockquote|sub|sup)$/;
  const base = 'https://csw.jlu.edu.cn/info/1/2.htm';
  fc.assert(fc.property(pieces, chunk => {
    const html = chunk.join('');
    const oa = parseOaDetail('<div class=content_font>' + html + '</div>');
    const college = parseCollegeDetail('<div class=v_news_content>' + html + '</div>', base);
    for (const { html: body } of [oa, college]) for (const el of parseHtml(body).elements) {
      assert.match(el.tag, safe);
      assert.ok(Object.keys(el.attrs).every(k => /^(?:href|target|rel|src|alt|loading|colspan|rowspan)$/.test(k)));
      if (el.attrs.href) assert.match(el.attrs.href, /^https?:/);
      if (el.attrs.src) assert.match(new URL(el.attrs.src).hostname, /(?:^|\.)jlu\.edu\.cn$/);
    }
    parseOaList(html, new Date(0));
    for (const source of ['college:csw-xytz', 'college:jdey-xwdt', 'college:jdyy-kx', 'college:zrlyyy-tzgg'] as const) {
      parseCollegeList(html, source);
    }
  }), { numRuns: 400 });
});

test('fast-check：附件编码保留多层折行，解码后恢复原 UTF-8 字节', () => {
  fc.assert(fc.property(fc.string({ unit: 'grapheme', maxLength: 200 }), fc.string({ unit: 'grapheme', maxLength: 200 }),
    (file, title) => {
      const id = '71736581';
      const url = new URL(oaAttachmentUrl(file, title, id));
      const outer = Buffer.from(url.searchParams.get('res')!, 'base64').toString('ascii');
      assert.ok(outer.split('\n').slice(0, -1).every(line => line.length === 76));
      const mid = Buffer.from(outer, 'base64').toString('ascii');
      assert.ok(mid.endsWith('whir') && mid.slice(0, -4).split('\n').slice(0, -1).every(line => line.length === 76));
      assert.deepEqual(Buffer.from(mid.slice(0, -4), 'base64'), Buffer.from(`${file}@${title}@${id}`));
    }), { numRuns: 300 });
});

test('fast-check：教室行和元数据容忍异常字段，日期表单保持节次端点', () => {
  fc.assert(fc.property(fc.jsonValue(), fc.dictionary(fc.string(), fc.jsonValue()),
    fc.integer({ min: 1, max: 14 }), fc.integer({ min: 1, max: 14 }), (data, row, a, b) => {
      const protocol = parseRoomProtocol(data);
      const start = Math.min(a, b), end = Math.max(a, b);
      const form = roomForm({ date: '2026-10-20', campusId: '01', periods: [start, end] }, protocol, 'B1', null);
      const room = parseRoom(row, '01');
      if (room) assert.ok(room.name && (room.seats === null || Number.isInteger(room.seats)));
      assert.deepEqual([form.KXRQ, form.KSJC, form.JSJC], ['2026-10-20', String(start), String(end)]);
    }), { numRuns: 200 });
});

test('fast-check：语义化版本的比较次序反对称', () => {
  const version = fc.tuple(fc.array(fc.nat(), { minLength: 1, maxLength: 3 }), fc.option(fc.nat(), { nil: undefined }))
    .map(([digits, pre]) => digits.join('.') + (pre === undefined ? '' : '-rc.' + pre));
  fc.assert(fc.property(version, version, (a, b) => {
    const order = compareVersions(a, b);
    assert.ok(order !== null);
    assert.equal(order + compareVersions(b, a)!, 0);
    assert.equal(compareVersions(a + '+build', a), 0);
  }), { numRuns: 250 });
});

test('fast-check：OA 日期保留合法时分，拒绝越界小时和分钟', () => {
  const dates = fc.date({ min: new Date('2000-01-01'), max: new Date('2099-12-31'), noInvalidDate: true });
  fc.assert(fc.property(dates, fc.integer({ min: 24, max: 99 }), fc.integer({ min: 60, max: 99 }), (date, hour, minute) => {
    const day = date.toISOString().slice(0, 10);
    const stamp = date.toISOString().slice(0, 16);
    assert.equal(parseOaTime(stamp, date), stamp);
    assert.equal(parseOaTime(`${day} ${hour}:00`, date), null);
    assert.equal(parseOaTime(`${day} 23:${minute}`, date), null);
  }));
});
