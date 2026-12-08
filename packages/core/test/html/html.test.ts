import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { performance } from 'node:perf_hooks';
import { decodeEntities, elements, MAX_DEPTH, parseHtml, textContent, tokenize } from '../../src/html/index.ts';

const fc = createRequire(import.meta.url)('fast-check') as typeof import('fast-check');

test('实体、属性、注释、原文标签和省略结束标签', () => {
  const html = "<ul><li>甲<li data-x='a > b &amp; c'>乙 &NotEqualTilde; &#x1F601;</ul>"
    + '<!-- <p>ignored</p> --><script>if (x < y) "</div>"</script>';
  const doc = parseHtml(html);
  const li = doc.elements.filter(e => e.tag === 'li');
  assert.deepEqual(li.map(e => textContent(e)), ['甲', '乙 ≂̸ 😁']);
  assert.deepEqual(li.map(e => e.attrs['data-x']), [undefined, 'a > b & c']);
  assert.equal(doc.elements.at(-1)?.tag, 'script');
  assert.equal(decodeEntities('&ampx &amp;x &#128; &#0;'), '&x &x € �');
  assert.equal(decodeEntities('&ampx &amp;x', true), '&ampx &x');
});

test('fast-check：任意 Unicode 和交错标记只向前扫描，树深度受限', () => {
  const pieces = fc.constantFrom('<a', '</div>', '<DIV "', '<p>', '</p>', '<li>', '<!--', '-->',
    '<script>', '</script>', "x='", '>', '&amp;', '/>', '&#123;');
  const input = fc.oneof(fc.string({ unit: 'binary', maxLength: 4096 }),
    fc.array(fc.oneof(pieces, fc.string({ unit: 'grapheme', maxLength: 16 })), { maxLength: 120 }).map(p => p.join('')));
  fc.assert(fc.property(input, html => {
    let end = 0;
    for (const token of tokenize(html)) {
      assert.equal(token.start, end);
      assert.ok(token.end > end && token.end <= html.length);
      end = token.end;
    }
    assert.equal(end, html.length);
    const doc = parseHtml(html);
    for (const e of elements(doc.root)) {
      assert.ok(e.depth <= MAX_DEPTH);
      assert.ok(e.innerStart <= e.innerEnd && e.innerEnd <= html.length);
    }
  }), { numRuns: 500 });
});

test('深层标签和缺失分隔符随输入长度线性增长', () => {
  const measure = (n: number) => {
    const html = '<div>'.repeat(n) + '</unknown>'.repeat(n) + '</div>'.repeat(n)
      + ('<x a='.repeat(n)) + ('&bogus'.repeat(n));
    const t = performance.now();
    const doc = parseHtml(html);
    assert.equal(Math.max(...doc.elements.map(e => e.depth)), MAX_DEPTH);
    return performance.now() - t;
  };
  measure(4000);
  const small = Math.min(...Array.from({ length: 3 }, () => measure(8000)));
  const large = Math.min(...Array.from({ length: 3 }, () => measure(32000)));
  assert.ok(large < 8 * small + 30, `四倍输入：${small} ms → ${large} ms`);
});
