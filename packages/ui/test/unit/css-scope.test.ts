// 页面样式载入后一直留在文档里：两个页面给同一个类各写一套，后打开的那个会改掉前一个（教室的 .pcell 曾把课表的节次列染灰）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

test('不同页面的样式表不重复定义同一个裸类名', () => {
  const pages = join(import.meta.dirname, '../../src/pages'), owner = new Map<string, string>(), clash: string[] = [];
  for (const dir of readdirSync(pages, { withFileTypes: true }).filter(d => d.isDirectory()))
    for (const f of readdirSync(join(pages, dir.name)).filter(f => f.endsWith('.css'))) {
      const css = readFileSync(join(pages, dir.name, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      for (const [, sel] of css.matchAll(/(?:^|[{};])\s*([^{};@]+)\{/g))
        for (const one of sel!.split(',')) {
          const m = /^\.([\w-]+)$/.exec(one.trim());
          if (!m) continue;
          const was = owner.get(m[1]!);
          if (was && was !== dir.name) clash.push(`.${m[1]}：${was} 与 ${dir.name}`);
          owner.set(m[1]!, dir.name);
        }
    }
  assert.ok(owner.size > 100);
  assert.deepEqual([...new Set(clash)], []);
});
