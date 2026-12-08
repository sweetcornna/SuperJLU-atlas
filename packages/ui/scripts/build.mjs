#!/usr/bin/env node
// 构建：esbuild（ESM + 代码分割）→ dist/index.html + main.js/main.css + chunks/*；输出 brotli 体积报告并按预算校验。
// 用法：node scripts/build.mjs [--quiet] [--core=fake|real] [--dev] [--no-budget]
//   --core=fake（默认）：#core 指向 src/fake（FakeApp，内存实现）；--core=real：指向 packages/core/src/index.ts（createSuperJLU(host)）。
import { build, context } from 'esbuild';
import { brotliCompressSync, constants } from 'node:zlib';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { genIcons, ROOT as DESIGN } from '../../design/scripts/gen.mjs';

export const UI = join(dirname(fileURLToPath(import.meta.url)), '..');
export const DIST = join(UI, 'dist');
export const BUDGET = { initial: 45 * 1024, total: 120 * 1024 };

const args = process.argv.slice(2);
const flag = n => args.includes('--' + n);
const opt = (n, d) => (args.find(a => a.startsWith('--' + n + '='))?.split('=')[1] ?? d);

export function coreEntry(kind) {
  if (kind === 'real') {
    const p = join(UI, '../core/src/index.ts');
    if (!existsSync(p)) throw new Error('packages/core/src/index.ts 不存在：真实核心尚未合入，先用 --core=fake');
    return p;
  }
  return join(UI, 'src/fake/index.ts');
}

/**
 * 按页懒加载的样式：src/pages/<名>/<名>.css（课表除外——它在首屏 main.css 里；_ 开头的共享目录除外）
 * 各自作为独立 CSS 入口输出到 dist/pages/<名>.css，不进 main.css；运行时由 app/tabs.tsx 的 loadPageCss 插 <link>。
 * 页面 JS 里不要 import 这个 CSS（import 了就会被打进首屏）。返回有样式的页面名（排序后）。
 * 例外（UI4-P3-9）：页面自己以文本导入并 adoptCss 注入的（notices / rooms / more / login，FE3 为共享 shared.css 选的方案），
 * 不再同时作为 <link> 入口——否则同一份 CSS 下载两遍、两份规则重复生效；login 不是 tab，它的 link 入口从来没人用。
 */
export function pageCss() {
  const dir = join(UI, 'src/pages');
  const selfAdopted = n => existsSync(join(dir, n, 'index.tsx')) && readFileSync(join(dir, n, 'index.tsx'), 'utf8').includes(`from './${n}.css' with { type: 'text' }`);
  return readdirSync(dir, { withFileTypes: true })
    .filter(d => d.isDirectory() && d.name !== 'schedule' && !d.name.startsWith('_') && existsSync(join(dir, d.name, d.name + '.css')) && !selfAdopted(d.name))
    .map(d => d.name).sort();
}

/** #core 别名：构建期在 FakeApp 与真实核心之间切换（页面代码不感知）。 */
const corePlugin = kind => ({
  name: 'sj-core',
  setup(b) { b.onResolve({ filter: /^#core$/ }, () => ({ path: coreEntry(kind) })); },
});

/**
 * mock：是否保留 main.tsx 里只给浏览器 mock 宿主用的 ?seed/now/latency 与 hash 同步分支（__SJ_MOCK__）。
 * 默认 false——平台脚本（scripts/build-*）直接调 options() 得到的发布构建会剔除这段；packages/ui 自己的 CLI 构建传 true。
 */
export function options({ dev = false, core = 'fake', mock = false } = {}) {
  const pkg = JSON.parse(readFileSync(join(UI, 'package.json'), 'utf8'));
  const pages = pageCss();
  return {
    entryPoints: { main: join(UI, 'src/main.tsx'), ...Object.fromEntries(pages.map(n => ['pages/' + n, join(UI, 'src/pages', n, n + '.css')])) },
    outdir: DIST, bundle: true, format: 'esm', splitting: true, platform: 'browser',
    target: ['es2022', 'safari16', 'chrome111', 'edge111'],
    entryNames: '[dir]/[name]', chunkNames: 'chunks/[name]-[hash]', assetNames: 'assets/[name]-[hash]',
    jsx: 'automatic', jsxImportSource: 'preact', minify: !dev, sourcemap: dev ? 'linked' : false,
    legalComments: 'none', charset: 'utf8', metafile: true, logLevel: 'silent',
    define: { __SJ_DEV__: String(dev), __SJ_MOCK__: String(mock), __SJ_VERSION__: JSON.stringify(pkg.version), __SJ_PAGE_CSS__: JSON.stringify(pages) },
    plugins: [corePlugin(core)],
  };
}

export function writeHtml() {
  const tpl = readFileSync(join(UI, 'src/index.html'), 'utf8');
  const { compact } = genIcons(join(DESIGN, 'icons'));
  const html = tpl.replace('<!--SPRITE-->', compact);
  mkdirSync(DIST, { recursive: true });
  writeFileSync(join(DIST, 'index.html'), html);
  return html;
}

const br = buf => brotliCompressSync(buf, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length;

/** 体积：initial = index.html + main.js/css + main 的静态依赖闭包；core = #core 动态块；其余为懒加载页面与 mock 宿主。 */
export function sizeReport(meta) {
  const outs = meta.outputs, rel = p => relative(DIST, join(process.cwd(), p)).split('\\').join('/');
  const files = { 'index.html': readFileSync(join(DIST, 'index.html')) };
  for (const p of Object.keys(outs)) if (!p.endsWith('.map')) files[rel(p)] = readFileSync(join(process.cwd(), p));
  const closure = (start, stopAt = new Set()) => {
    const seen = new Set(), q = [start];
    while (q.length) {
      const k = q.pop();
      if (seen.has(k) || stopAt.has(k)) continue;
      seen.add(k);
      for (const im of outs[k]?.imports ?? []) if (im.kind === 'import-statement' && !im.external) q.push(im.path);
      if (outs[k]?.cssBundle) seen.add(outs[k].cssBundle);
    }
    return seen;
  };
  const mainKey = Object.keys(outs).find(k => outs[k].entryPoint && k.endsWith('main.js'));
  const initial = closure(mainKey);
  const tag = {};
  for (const k of Object.keys(outs)) {
    if (k.endsWith('.map')) continue;
    const ins = Object.keys(outs[k].inputs ?? {});
    tag[rel(k)] = initial.has(k) ? 'initial' : ins.some(i => /(^|\/)(src\/fake|core\/src)\//.test(i)) ? 'core' : ins.some(i => /(^|\/)bridge\/mock\.ts$/.test(i)) ? 'mock-host' : 'lazy';
  }
  tag['index.html'] = 'initial';
  const rows = Object.entries(files).map(([f, buf]) => ({ file: f, kind: tag[f] ?? 'lazy', raw: buf.length, br: br(buf) })).sort((a, b) => a.kind.localeCompare(b.kind) || b.br - a.br);
  const sum = k => rows.filter(r => !k || r.kind === k).reduce((s, r) => s + r.br, 0);
  return { rows, initial: sum('initial'), core: sum('core'), mock: sum('mock-host'), lazy: sum('lazy'), total: sum() };
}

const kb = n => (n / 1024).toFixed(1) + ' KB';
export function printReport(r) {
  const lines = ['文件'.padEnd(44) + '类型'.padEnd(11) + '原始'.padStart(10) + 'brotli'.padStart(10)];
  for (const x of r.rows) lines.push(x.file.padEnd(44) + x.kind.padEnd(11) + kb(x.raw).padStart(10) + kb(x.br).padStart(10));
  lines.push('', `首屏（外壳+课表）: ${kb(r.initial)} / 预算 ${kb(BUDGET.initial)}`, `核心块（#core）: ${kb(r.core)}   mock 宿主: ${kb(r.mock)}   懒加载页面: ${kb(r.lazy)}`, `总计: ${kb(r.total)} / 预算 ${kb(BUDGET.total)}`);
  return lines.join('\n');
}

export async function buildAll({ dev = false, core = 'fake', quiet = false, budget = true } = {}) {
  const t0 = performance.now();
  rmSync(DIST, { recursive: true, force: true });
  writeHtml();
  const res = await build(options({ dev, core, mock: true })); // 本包的 dist 只在浏览器里配 mock 宿主用
  const ms = performance.now() - t0;
  const report = sizeReport(res.metafile);
  writeFileSync(join(DIST, 'size.json'), JSON.stringify({ ...report, buildMs: Math.round(ms), coreKind: core }, null, 2));
  if (!quiet) console.log(printReport(report) + `\n构建耗时 ${ms.toFixed(0)} ms（core=${core}）`);
  const over = [];
  if (report.initial > BUDGET.initial) over.push(`首屏 ${kb(report.initial)} 超过 ${kb(BUDGET.initial)}`);
  if (report.total > BUDGET.total) over.push(`总计 ${kb(report.total)} 超过 ${kb(BUDGET.total)}`);
  if (budget && over.length) { console.error('体积预算超标：' + over.join('；')); process.exitCode = 1; }
  return { report, ms };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    await buildAll({ dev: flag('dev'), core: opt('core', process.env.SJ_CORE ?? 'fake'), quiet: flag('quiet'), budget: !flag('no-budget') });
  } catch (e) {
    console.error('构建失败：' + (e?.errors?.length ? e.errors.map(x => x.text).join('\n') : e?.message ?? e));
    process.exitCode = 1;
  }
}
export { context };
