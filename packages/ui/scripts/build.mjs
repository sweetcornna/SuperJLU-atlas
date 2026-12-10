#!/usr/bin/env node
// 构建：esbuild（ESM + 代码分割）→ dist/index.html + main.js/main.css + chunks/*；输出 brotli 体积报告并按预算校验。
// 用法：node scripts/build.mjs [--quiet] [--core=fake|real] [--dev] [--no-budget]
//   --core=fake（默认）：#core 指向 src/fake（FakeApp，内存实现）；--core=real：指向 packages/core/src/index.ts（createSuperJLU(host)）。
import { build, context, transformSync } from 'esbuild';
import { brotliCompressSync, constants } from 'node:zlib';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { genIcons, ROOT as DESIGN } from '../../design/scripts/gen.mjs';

export const UI = join(dirname(fileURLToPath(import.meta.url)), '..');
export const DIST = join(UI, 'dist');
// initial / total 按 FakeApp 构建校准（npm run build / test）；startup（启动必需字节）只对真实核心有意义，由 smoke:real 校验（见 sizeReport）
// startupCeiling：在核心把通知 / 教室 / 登录流程改成按需加载之前（FE-R4 回复里的核心请求，估计再省约 17.7 KB），100 KB 的目标达不到；
// 先用 105 KB 作回归上限（超过就失败），目标值照常报告。
// total 120 → 122 KB（FE-R4）：课程详情 / 启动失败页拆成按需块，首屏与启动必需各省约 1.3–2.6 KB，代价是每块约 0.3 KB 的压缩开销；
// 外加 FE-R4 的新功能（错误边界、写盘失败说明、文件名清洗、空教室跨午夜等）。真实核心的总计从 237.8 KB 降到约 211 KB（去掉 CLI / MCP / 实体全表；含 UI4-P2-5，HEAD 实测 211.1）。
// 122 → 123 KB（UI4-P2-5）：字号设置 + 宿主倍率（fontScale / textScale，进首屏）、字号行高改 rem、7 个页面的大字号重排规则，合计约 +1.3 KB。
// 123 → 125 KB（R8 前端修复，实测 122.6 → 124.2）：同步结果按模块判定（app/syncResult.ts，首屏与登录共用，+0.6）；成绩页复用核心的课程性质归类，
// 核心 grades/index.ts 从 FakeApp 块拆成共用块（+0.5，真实核心下本来就在核心里）；「更多」与考试页共用考试纯逻辑（+0.3）。
// 125 → 126 KB（core-B6 导出日历时说明哪些课缺上课时间未写入，app/files.ts + 两处导出入口，约 +0.25 KB）：总计含 15.3 KB 的 FakeApp 测试核心，产品口径看 smoke:real 的启动必需（85 KB / 目标 100 KB）。
// 2026-12 重设计（路线仍是共享 Web UI，见 docs/rewrite/redesign/03-route-decision.md）：首屏 45.0 → 47.5 KB、总计 126 → 132 KB。
// 实测首屏 45.0 → 47.3 KB（+2.3）、总计 126.0 → 131.4 KB（+5.4）；真实核心的启动必需 85.7 → 88.0 KB（smoke:real，目标 100 KB）。新增的是弹簧动效引擎（app/motion.ts：解析解弹簧、
// 速度跟踪、橡皮筋、惯性投影，+2.6 KB 原始）、跟手翻周（WeekPager，+2.3）、iOS 可交互返回与推入转场（Shell，+1.3）、
// 导航栏大标题收起（PageHeader，+0.7）。sheet / 对话框 / 菜单的实现拆成懒加载块（components/OverlayLayer.tsx，空闲时预取），
// 首屏少 1 KB、总计多约 1 KB（拆块的重复导入）。各页改版（范围按钮 ScopeButton、学业 / 考试主数字、「账号」子页、教室条件摘要）在懒加载块里约 +1 KB；
// 同时删掉了不再使用的 --hero / --rise 与筛选胶囊样式。首帧与交互耗时用 npm run perf 新旧交替各跑两轮，在噪声内相同（见 docs/rewrite/redesign/05-result.md）；
// 启动必需字节（真实核心）目标 100 KB 不变。体积“不比现在差”这条底线没达到，在 05 文档里列为未达标。
// 各端原生皮肤（2026-12，在重设计之上）：首屏 47.5 → 48.5 KB、总计 132 → 133 KB。每端多带一份自己平台的样式层（src/skins；Apple 一个包带 iOS + macOS 两份），
// 五份皮肤在 mock 构建里各是一个按需文件，报告里单列「皮肤」；首屏 / 启动必需 / 总计都按「带得最多的那一端」（skinMax）计，不是五份相加。
// 实测：原来写在共用样式里的 Android / iOS / macOS 专属规则搬进各自的皮肤后，共用部分首屏 47.5 → 47.2 KB；皮肤 Android 1.0、Windows 0.7、Linux 0.6、Apple 0.5 KB，
// 所以带得最多的 Android 端首屏 48.2 KB（+0.7）、总计 132.4 KB（+0.7），其余各端更小。skin：任何一端带的皮肤合计不超过 2 KB。
export const BUDGET = { initial: 48.5 * 1024, total: 133 * 1024, startup: 100 * 1024, startupCeiling: 105 * 1024, skin: 2 * 1024 };
/** 每个发布端带哪几份皮肤（与 scripts/build-* 传的 skin 一致）。 */
const SKIN_SETS = { android: ['android'], apple: ['ios', 'macos'], linux: ['linux'], windows: ['windows'] };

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

const CORE_SRC = join(UI, '../core/src');
const ENTITIES = join(CORE_SRC, 'html/entities.ts');
const HTML_INDEX = join(CORE_SRC, 'html/index.ts');
/**
 * 真实核心里 WebView 永远用不到的按需模块（UI4-P2-4）：CLI 与 MCP 只在命令行 / MCP 宿主里跑，那里加载的是单独构建的
 * core.iife.js（scripts/build-linux/ui.mjs、build-apple/core.mjs、Windows headless），不经过这里的 ESM 产物。
 * 用 external 而不是插件：平台脚本有的会整体替换 plugins（Windows），external 会随 ...options() 一起保留。
 * 产物里留下一个永远不会执行的 import("…/cli/index.ts")；万一被调用只会得到一个 rejected promise。
 */
export const WEBVIEW_EXTERNAL = [join(CORE_SRC, 'cli/index.ts'), join(CORE_SRC, 'mcp/index.ts')];

/** 核心原表里不带分号的（legacy）实体名，构建期抽出给 entities-dom.ts。 */
export function legacyEntityNames(src = readFileSync(ENTITIES, 'utf8')) {
  return [...src.matchAll(/^\s*"([A-Za-z][A-Za-z0-9]*)":/gm)].map(m => m[1]).sort();
}
/** 校验核心对实体表的用法只有 hasOwnProperty.call(named, …) 与 named[…]（替身只实现了这两种），否则构建失败。 */
export function checkEntityUsage(src = readFileSync(HTML_INDEX, 'utf8')) {
  const body = src.replace(/^import \{ named \} from '\.\/entities\.ts';[ \t]*$/m, '');
  if (body === src) throw new Error('entitiesPlugin：packages/core/src/html/index.ts 不再以 import { named } from \'./entities.ts\' 引入实体表，请复核 src/app/entities-dom.ts 是否仍然等价');
  const all = (body.match(/\bnamed\b/g) ?? []).length;
  const ok = (body.match(/Object\.prototype\.hasOwnProperty\.call\(named, /g) ?? []).length + (body.match(/\bnamed\[/g) ?? []).length;
  if (!all || all !== ok) throw new Error(`entitiesPlugin：html/index.ts 对 named 的用法变了（共 ${all} 处，其中 hasOwnProperty.call / 下标 ${ok} 处），DOM 替身只支持这两种`);
}
/**
 * WebView 构建把核心的 HTML 实体全表换成 DOM 解析的替身（UI4-P2-4，启动闭包省约 10 KB br）。
 * 只影响 options() 产出的 WebView ESM 构建；命令行 / MCP 的 core.iife.js 不经过这里。等价性见 test/e2e/entities.test.mjs。
 */
export function entitiesPlugin() {
  return {
    name: 'sj-dom-entities',
    setup(b) {
      b.onResolve({ filter: /(^|[\\/])entities\.ts$/ }, args => {
        if (resolve(args.resolveDir, args.path) === ENTITIES && args.importer !== HTML_INDEX) throw new Error('entitiesPlugin：' + args.importer + ' 也引入了实体表，DOM 替身未覆盖这种用法');
        return undefined;
      });
      b.onLoad({ filter: /[\\/]html[\\/]entities\.ts$/ }, args => {
        if (args.path !== ENTITIES) return undefined;
        checkEntityUsage();
        const dom = join(UI, 'src/app/entities-dom.ts').split(sep).join('/');
        return { contents: `import { createNamed } from ${JSON.stringify(dom)};\nexport const named = createNamed(${JSON.stringify(legacyEntityNames().join(' '))});\n`, loader: 'ts', resolveDir: UI };
      });
    },
  };
}

/** #core 别名：构建期在 FakeApp 与真实核心之间切换（页面代码不感知）。 */
const corePlugin = kind => ({
  name: 'sj-core',
  setup(b) { b.onResolve({ filter: /^#core$/ }, () => ({ path: coreEntry(kind) })); },
});

/** 以 `with { type: 'text' }` 注入的按页 CSS 在非 dev 构建期顺手压缩，去掉注释和多余空白。 */
const textCssPlugin = dev => ({
  name: 'sj-text-css',
  setup(b) {
    if (dev) return;
    b.onLoad({ filter: /\.css$/ }, args => {
      if (args.with?.type !== 'text') return undefined;
      return { contents: transformSync(readFileSync(args.path, 'utf8'), { loader: 'css', minify: true }).code, loader: 'text' };
    });
  },
});

/**
 * 各端原生皮肤：src/skins/<端>.css，只写 html[data-platform=<端>] 下的规则，叠在共用样式之后。
 * 发布构建（scripts/build-*）传 skin，只把本端的一份并进 main.css（Apple 传 'apple' = iOS + macOS）；不传时五份都并进去（'all'）。
 * packages/ui 自己的 mock 构建不并进首屏，各自输出 dist/skins/<端>.css，由 main.tsx 按 ?platform 在首帧前加载（__SJ_SKINS__）。
 */
export const SKINS = ['android', 'ios', 'linux', 'macos', 'windows'];

/**
 * mock：是否保留 main.tsx 里只给浏览器 mock 宿主用的 ?seed/now/latency 与 hash 同步分支（__SJ_MOCK__）。
 * 默认 false——平台脚本（scripts/build-*）直接调 options() 得到的发布构建会剔除这段；packages/ui 自己的 CLI 构建传 true。
 */
export function options({ dev = false, core = 'fake', mock = false, skin } = {}) {
  const pkg = JSON.parse(readFileSync(join(UI, 'package.json'), 'utf8'));
  const pages = pageCss();
  // 没指定皮肤的 mock 构建：五份皮肤各自成块，按 ?platform 运行时加载；其余构建把 #skin 指到要打进 main.css 的那一份
  const lazySkins = mock && !skin, skinFile = n => join(UI, 'src/skins', n + '.css');
  if (skin && !existsSync(skinFile(skin))) throw new Error('没有这个皮肤：' + skin + '（可选 ' + [...SKINS, 'apple', 'all'].join(' / ') + '）');
  return {
    entryPoints: { main: join(UI, 'src/main.tsx'), ...Object.fromEntries(pages.map(n => ['pages/' + n, join(UI, 'src/pages', n, n + '.css')])), ...(lazySkins ? Object.fromEntries(SKINS.map(n => ['skins/' + n, skinFile(n)])) : {}) },
    alias: { '#skin': skinFile(lazySkins ? 'none' : skin ?? 'all') },
    outdir: DIST, bundle: true, format: 'esm', splitting: true, platform: 'browser',
    target: ['es2022', 'safari16', 'chrome111', 'edge111'],
    entryNames: '[dir]/[name]', chunkNames: 'chunks/[name]-[hash]', assetNames: 'assets/[name]-[hash]',
    jsx: 'automatic', jsxImportSource: 'preact', minify: !dev, sourcemap: dev ? 'linked' : false,
    legalComments: 'none', charset: 'utf8', metafile: true, logLevel: 'silent',
    define: { __SJ_DEV__: String(dev), __SJ_MOCK__: String(mock), __SJ_VERSION__: JSON.stringify(pkg.version), __SJ_PAGE_CSS__: JSON.stringify(pages), __SJ_SKINS__: String(lazySkins) },
    external: [...WEBVIEW_EXTERNAL],
    plugins: [corePlugin(core), entitiesPlugin(), textCssPlugin(dev)],
  };
}

/**
 * 启动关键路径（UI4-P2-4）：initial = main 的静态依赖闭包（含 css）；coreBoot = main.tsx 里 import('#core') 指向的块
 * 及其静态闭包（启动时一定会下载，数据首帧要等它）减去 initial。metafile 的 imports[].original 记着原始说明符 '#core'，
 * 平台脚本替换 #core（Linux / Windows 包一层）时同样找得到。
 */
export function startupGraph(meta) {
  const outs = meta.outputs;
  const closure = start => {
    const seen = new Set(), q = start ? [start] : [];
    while (q.length) {
      const k = q.pop();
      if (seen.has(k)) continue;
      seen.add(k);
      for (const im of outs[k]?.imports ?? []) if (im.kind === 'import-statement' && !im.external) q.push(im.path);
      if (outs[k]?.cssBundle) seen.add(outs[k].cssBundle);
    }
    return seen;
  };
  const mainKey = Object.keys(outs).find(k => outs[k].entryPoint && /(^|\/)main\.js$/.test(k));
  const initial = closure(mainKey);
  let coreInput;
  for (const inp of Object.values(meta.inputs ?? {})) for (const im of inp.imports ?? []) if (im.original === '#core' && im.kind === 'dynamic-import') coreInput = im.path;
  const coreKey = coreInput && Object.keys(outs).find(k => outs[k].entryPoint === coreInput);
  const coreBoot = new Set([...closure(coreKey)].filter(k => !initial.has(k)));
  return { mainKey, coreKey, initial, coreBoot };
}

/**
 * <link rel="modulepreload">：核心入口块及其静态依赖在解析 HTML 时就并行下载，消掉 main → src → chunk 的两跳瀑布（UI4-P2-4）。
 * outdir / absWorkingDir 与传给 esbuild 的一致；平台脚本写自己的 index.html 时也用它（见 injectPreload）。
 */
export function preloadHrefs(meta, { outdir = DIST, absWorkingDir = process.cwd() } = {}) {
  const { coreBoot } = startupGraph(meta);
  return [...coreBoot].filter(k => k.endsWith('.js')).sort().map(k => './' + relative(outdir, resolve(absWorkingDir, k)).split(sep).join('/'));
}
export function injectPreload(html, meta, opts) {
  const tags = preloadHrefs(meta, opts).map(h => `<link rel="modulepreload" href="${h}">`).join('\n');
  if (!tags) return html;
  const at = html.indexOf('<script type="module"');
  if (at < 0) throw new Error('index.html 里找不到 <script type="module">，无法注入 modulepreload');
  return html.slice(0, at) + tags + '\n' + html.slice(at);
}

/** 写 dist/index.html：SVG 图标内联；给了 metafile 就同时注入核心启动块的 modulepreload。 */
export function writeHtml(meta, opts) {
  const tpl = readFileSync(join(UI, 'src/index.html'), 'utf8');
  const { compact } = genIcons(join(DESIGN, 'icons'));
  let html = tpl.replace('<!--SPRITE-->', compact);
  if (meta) html = injectPreload(html, meta, opts);
  mkdirSync(DIST, { recursive: true });
  writeFileSync(join(DIST, 'index.html'), html);
  return html;
}

const br = buf => brotliCompressSync(buf, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length;

/**
 * 体积（brotli q11）。分类：
 *   initial   = index.html + main.js/css + main 的静态依赖闭包（首屏外壳 + 课表）
 *   core-boot = #core 入口块及其静态闭包（启动时一定下载，首帧数据要等它）
 *   core      = 其余含核心代码的块（按需：同步、导入、演示、验证码…）
 *   mock-host / lazy = 浏览器 mock 宿主 / 懒加载页面
 *   skin      = 各端原生皮肤（mock 构建里五份各一个文件；一个发布端只带自己的，按最大的一端 skinMax 计入首屏 / 启动必需 / 总计）
 * startup（启动必需字节）= initial + core-boot，另报不含 index.html 的值。真实核心下的预算 BUDGET.startup 由 smoke:real 校验。
 */
export function sizeReport(meta) {
  const outs = meta.outputs, rel = p => relative(DIST, join(process.cwd(), p)).split('\\').join('/');
  const files = { 'index.html': readFileSync(join(DIST, 'index.html')) };
  for (const p of Object.keys(outs)) if (!p.endsWith('.map')) files[rel(p)] = readFileSync(join(process.cwd(), p));
  const { initial, coreBoot } = startupGraph(meta);
  const tag = {};
  for (const k of Object.keys(outs)) {
    if (k.endsWith('.map')) continue;
    const ins = Object.keys(outs[k].inputs ?? {});
    tag[rel(k)] = /(^|\/)skins\/[^/]+\.css$/.test(k) ? 'skin' : initial.has(k) ? 'initial' : coreBoot.has(k) ? 'core-boot' : ins.some(i => /(^|\/)(src\/fake|core\/src)\//.test(i)) ? 'core' : ins.some(i => /(^|\/)bridge\/mock\.ts$/.test(i)) ? 'mock-host' : 'lazy';
  }
  tag['index.html'] = 'initial';
  const rows = Object.entries(files).map(([f, buf]) => ({ file: f, kind: tag[f] ?? 'lazy', raw: buf.length, br: br(buf) })).sort((a, b) => a.kind.localeCompare(b.kind) || b.br - a.br);
  const sum = k => rows.filter(r => !k || r.kind === k).reduce((s, r) => s + r.br, 0);
  const html = rows.find(r => r.file === 'index.html')?.br ?? 0;
  const skinBr = n => rows.find(r => r.file === 'skins/' + n + '.css')?.br ?? 0;
  const skins = Object.fromEntries(Object.entries(SKIN_SETS).map(([k, v]) => [k, v.reduce((s, n) => s + skinBr(n), 0)])), skinMax = Math.max(0, ...Object.values(skins));
  const initialSum = sum('initial') + skinMax, coreBootSum = sum('core-boot');
  return { rows, initial: initialSum, coreBoot: coreBootSum, core: coreBootSum + sum('core'), coreLazy: sum('core'), mock: sum('mock-host'), lazy: sum('lazy'), skins, skinMax, total: sum() - sum('skin') + skinMax,
    startup: initialSum + coreBootSum, startupNoHtml: initialSum + coreBootSum - html, html };
}

const kb = n => (n / 1024).toFixed(1) + ' KB';
export function printReport(r) {
  const lines = ['文件'.padEnd(44) + '类型'.padEnd(11) + '原始'.padStart(10) + 'brotli'.padStart(10)];
  for (const x of r.rows) lines.push(x.file.padEnd(44) + x.kind.padEnd(11) + kb(x.raw).padStart(10) + kb(x.br).padStart(10));
  lines.push('', `皮肤（每端只带自己的）: ${Object.entries(r.skins).map(([k, v]) => k + ' ' + kb(v)).join('   ')} / 每端预算 ${kb(BUDGET.skin)}`,
    `首屏（外壳+课表+最大的一端皮肤）: ${kb(r.initial)} / 预算 ${kb(BUDGET.initial)}`,
    `启动必需（首屏 + 核心启动闭包）: ${kb(r.startup)}（不含 index.html ${kb(r.startupNoHtml)}）/ 目标 ${kb(BUDGET.startup)}（真实核心下校验）`,
    `核心·启动: ${kb(r.coreBoot)}   核心·按需: ${kb(r.coreLazy)}   mock 宿主: ${kb(r.mock)}   懒加载页面: ${kb(r.lazy)}`, `总计: ${kb(r.total)} / 预算 ${kb(BUDGET.total)}`);
  return lines.join('\n');
}

export async function buildAll({ dev = false, core = 'fake', quiet = false, budget = true } = {}) {
  const t0 = performance.now();
  rmSync(DIST, { recursive: true, force: true });
  const res = await build(options({ dev, core, mock: true })); // 本包的 dist 只在浏览器里配 mock 宿主用
  writeHtml(res.metafile); // 带核心启动块的 modulepreload
  const ms = performance.now() - t0;
  const report = sizeReport(res.metafile);
  writeFileSync(join(DIST, 'size.json'), JSON.stringify({ ...report, buildMs: Math.round(ms), coreKind: core }, null, 2));
  if (!quiet) console.log(printReport(report) + `\n构建耗时 ${ms.toFixed(0)} ms（core=${core}）`);
  const over = [];
  if (report.initial > BUDGET.initial) over.push(`首屏 ${kb(report.initial)} 超过 ${kb(BUDGET.initial)}`);
  if (report.skinMax > BUDGET.skin) over.push(`皮肤 ${kb(report.skinMax)} 超过 ${kb(BUDGET.skin)}`);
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
