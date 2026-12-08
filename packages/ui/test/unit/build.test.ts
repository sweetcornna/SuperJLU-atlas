// 构建脚本的纯逻辑：按页 CSS 入口（UI4-P3-9）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pageCss, UI } from '../../scripts/build.mjs';

test('UI4-P3-9 自己注入样式（import … with { type: "text" } + adoptCss）的页面不再作为 <link> 样式入口，避免同一份 CSS 下载两遍；没人用的 login.css 不再产出', () => {
  const pages: string[] = pageCss();
  for (const n of ['notices', 'rooms', 'more', 'login']) assert.ok(!pages.includes(n), n);
  for (const n of ['grades', 'exams', 'academic']) assert.ok(pages.includes(n), n);
  for (const n of pages) {
    const src = readFileSync(join(UI, 'src/pages', n, 'index.tsx'), 'utf8');
    assert.doesNotMatch(src, new RegExp("from '\\./" + n + "\\.css' with"), n + ' 既做 link 入口又自己注入');
  }
});
