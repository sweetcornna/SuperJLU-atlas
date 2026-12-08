// 构建脚本：按页 CSS 入口（UI4-P3-9）；WebView 发布构建的体积措施（UI4-P2-4：实体表替身、去掉 CLI/MCP、modulepreload、启动关键路径）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { build, type BuildOptions, type Plugin } from 'esbuild';
import { pageCss, UI, options, checkEntityUsage, legacyEntityNames, startupGraph, preloadHrefs, injectPreload } from '../../scripts/build.mjs';

const CORE_SRC = join(UI, '../core/src');

test('UI4-P3-9 自己注入样式（import … with { type: "text" } + adoptCss）的页面不再作为 <link> 样式入口，避免同一份 CSS 下载两遍；没人用的 login.css 不再产出', () => {
  const pages: string[] = pageCss();
  for (const n of ['notices', 'rooms', 'more', 'login']) assert.ok(!pages.includes(n), n);
  for (const n of ['grades', 'exams', 'academic']) assert.ok(pages.includes(n), n);
  for (const n of pages) {
    const src = readFileSync(join(UI, 'src/pages', n, 'index.tsx'), 'utf8');
    assert.doesNotMatch(src, new RegExp("from '\\./" + n + "\\.css' with"), n + ' 既做 link 入口又自己注入');
  }
});

test('UI4-P2-4 实体表替身的构建期守卫：核心只能用 hasOwnProperty.call(named, …) 与 named[…]，用法一变就让构建失败', () => {
  const src = readFileSync(join(CORE_SRC, 'html/index.ts'), 'utf8');
  checkEntityUsage(src);
  assert.throws(() => checkEntityUsage(src + '\nexport const all = Object.keys(named);'), /用法变了/);
  assert.throws(() => checkEntityUsage(src + '\nexport const has = (k: string) => k in named;'), /用法变了/);
  assert.throws(() => checkEntityUsage(src.replace("import { named } from './entities.ts';", "import * as E from './entities.ts';")), /不再以/);
  const legacy: string[] = legacyEntityNames();
  assert.equal(legacy.length, 106, 'HTML 规定的 legacy（可省分号）实体名是 106 个');
  assert.ok(legacy.includes('amp') && legacy.includes('nbsp') && legacy.includes('not') && !legacy.some(n => n.endsWith(';')));
});

// 平台脚本组合 options() 的三种方式（scripts/build-*）：Linux 往 plugins 前面插、Apple / Android 前置 guard 再展开、Windows 整体替换 plugins
const dummy: Plugin = { name: 'platform', setup() {} };
const compose: Record<string, (o: BuildOptions) => BuildOptions> = {
  linux: o => { o.plugins!.unshift(dummy); return o; },
  'apple/android': o => ({ ...o, plugins: [dummy, ...o.plugins!] }),
  windows: o => ({ ...o, plugins: [{ name: 'windows-host', setup(b) { b.onResolve({ filter: /^#core$/ }, () => ({ path: join(CORE_SRC, 'index.ts') })); } }] }),
};
for (const [name, f] of Object.entries(compose)) {
  test(`UI4-P2-4 发布构建（${name} 组合 options() 的方式）：WebView 产物不含 CLI / MCP；保留插件的组合里实体全表被 DOM 替身取代`, async () => {
    const r = await build({ ...f(options({ core: 'real' })), write: false });
    const inputs = Object.values(r.metafile!.outputs).flatMap(o => Object.keys(o.inputs));
    assert.ok(!inputs.some(i => /core\/src\/(cli|mcp)\//.test(i)), 'cli / mcp 进了 WebView 产物');
    const text = r.outputFiles!.map(x => x.text).join('\n');
    assert.equal(text.includes('AElig;'), name === 'windows', name === 'windows' ? 'Windows 替换了 plugins：实体表仍是原表（见契约变更请求）' : '实体全表应被替身取代');
  });
}

test('UI4-P2-4 启动关键路径与 modulepreload：#core 入口块及其静态依赖全部预加载，不重复首屏块，href 都指向产物', async () => {
  const o = options({ core: 'real' }) as BuildOptions & { outdir: string };
  const r = await build({ ...o, write: false });
  const g = startupGraph(r.metafile);
  assert.ok(g.coreKey && /src-[A-Z0-9]+\.js$/.test(g.coreKey), String(g.coreKey));
  for (const k of g.coreBoot) assert.ok(!g.initial.has(k));
  const hrefs: string[] = preloadHrefs(r.metafile, { outdir: o.outdir });
  assert.ok(hrefs.length >= 2 && hrefs.some(h => /\/src-/.test(h)), hrefs.join());
  const outs = new Set(r.outputFiles!.map(x => './' + relative(o.outdir, x.path).split(sep).join('/')));
  for (const h of hrefs) assert.ok(outs.has(h), h);
  const html: string = injectPreload('<head>\n<script type="module" src="./main.js"></script>\n</head>', r.metafile, { outdir: o.outdir });
  assert.equal(html.match(/rel="modulepreload"/g)?.length, hrefs.length);
  assert.ok(html.lastIndexOf('modulepreload') < html.indexOf('<script type="module"'));
});
