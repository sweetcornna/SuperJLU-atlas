// SafeHtml 纯函数部分：srcdoc 模板自带严格 CSP；链接只放行 http(s)（模糊测试）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FRAME_CSP, FRAME_SANDBOX, DROP_TAGS, safeLink, srcdocFor } from '../../src/components/safehtml.ts';
import { rng } from './prng.ts';

test('iframe 沙箱不含 allow-scripts / allow-forms / allow-popups / allow-top-navigation', () => {
  for (const bad of ['allow-scripts', 'allow-forms', 'allow-popups', 'allow-top-navigation', 'allow-modals']) assert.ok(!FRAME_SANDBOX.includes(bad), bad);
});

test('srcdoc 自带 CSP：不允许脚本与外链，图片只允许 blob:/data:', () => {
  const doc = srcdocFor('<p>hi</p>');
  assert.ok(doc.startsWith('<!doctype html>'));
  assert.ok(doc.includes('http-equiv="Content-Security-Policy"'));
  assert.match(FRAME_CSP, /default-src 'none'/);
  assert.match(FRAME_CSP, /img-src blob: data:/);
  assert.doesNotMatch(FRAME_CSP, /script-src/);
  assert.ok(doc.indexOf('Content-Security-Policy') < doc.indexOf('<body>'), 'CSP 在正文之前生效');
  assert.ok(doc.includes('<meta name="referrer" content="no-referrer">'));
});

test('safeLink：只放行 http/https，其余协议一律拒绝', () => {
  assert.equal(safeLink('https://example.invalid/a?b=1'), 'https://example.invalid/a?b=1');
  assert.equal(safeLink('http://example.invalid'), 'http://example.invalid/');
  for (const bad of ['javascript:alert(1)', ' JavaScript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'vbscript:x', 'blob:https://x/1', '//evil', '/relative', '', null, undefined, 'superjlu://schedule']) assert.equal(safeLink(bad), null, String(bad));
});

test('safeLink 模糊测试：任意输入只返回 null 或 http(s) 绝对地址', () => {
  const r = rng(7), alphabet = 'abcjJavsript:/\\ \t\nhtpsHTPS.%0aéx<>"\'()=&#;';
  for (let i = 0; i < 4000; i++) {
    let s = '';
    const n = Math.floor(r() * 30);
    for (let j = 0; j < n; j++) s += alphabet[Math.floor(r() * alphabet.length)];
    if (r() < 0.3) s = (r() < 0.5 ? 'https://' : 'javascript:') + s;
    const out = safeLink(s);
    if (out !== null) assert.match(out, /^https?:\/\//, JSON.stringify(s));
  }
});

test('清洗名单覆盖脚本、样式、嵌入、表单与 SVG/MathML', () => {
  for (const t of ['script', 'style', 'iframe', 'object', 'embed', 'form', 'svg', 'math', 'base', 'meta', 'link', 'area', 'map']) assert.ok(DROP_TAGS.includes(t), t);
});
