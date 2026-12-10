import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync, mkdirSync, copyFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const output = resolve(process.argv[2]);
const debug = process.argv[3] === 'ON';
const windows = join(root, 'apps/windows');
function npm(args) {
  const options = { cwd: root, stdio: 'inherit' };
  if (process.platform === 'win32') execFileSync('cmd.exe', ['/d', '/c', 'npm ' + args.join(' ')], options);
  else execFileSync('npm', args, options);
}
npm(['ci']);
npm(['run', 'build', '-w', '@superjlu/core']);

const { build } = await import('esbuild');
const { options, injectPreload, UI } = await import('../../packages/ui/scripts/build.mjs');
const { guard } = await import('../build-common/guard.mjs');
const { genIcons, ROOT } = await import('../../packages/design/scripts/gen.mjs');
const uiOutput = join(output, 'ui');
mkdirSync(uiOutput, { recursive: true });
const ui = options({ core: 'real', skin: 'windows' });
const result = await build({
  ...ui,
  outdir: uiOutput,
  absWorkingDir: root,
  define: { ...ui.define, __ATLAS_DEBUG__: String(debug) },
  plugins: [guard({
    name: 'windows-host',
    setup(builder) {
      builder.onResolve({ filter: /^#core$/ }, () => ({ path: join(root, 'scripts/build-windows/core.ts') }));
      builder.onResolve({ filter: /^\.\/webview2\.ts$/ }, () => ({ path: join(root, 'scripts/build-windows/webview2.ts') }));
      builder.onResolve({ filter: /^\.\/mock\.ts$/ }, () => ({ path: 'mock', namespace: 'windows-host' }));
      builder.onLoad({ filter: /.*/, namespace: 'windows-host' }, () => ({
        contents: 'export function createMockHost() { throw new Error("WebView2 host required"); }',
      }));
    },
  }), ...ui.plugins],
});
const html = readFileSync(join(UI, 'src/index.html'), 'utf8')
  .replace('<!--SPRITE-->', genIcons(join(ROOT, 'icons')).compact);
writeFileSync(join(uiOutput, 'index.html'),
  injectPreload(html, result.metafile, { outdir: uiOutput, absWorkingDir: root }));

const slash = value => value.replaceAll('\\', '/');
let rc = `1 24 "${slash(join(windows, 'res/superjlu.manifest'))}"\n`;
let routes = '';
let id = 100;
const assets = [];
function embed(path, route) {
  assets.push({ route, id: ++id, source: path, destination: join(output, `${id}.lzms`) });
}

const logo = join(output, 'atlas.ico');
copyFileSync(join(root, 'assets/brand/superjlu.ico'), logo);
rc += `1 ICON "${slash(logo)}"\n`;
embed(join(uiOutput, 'index.html'), '/index.html');
for (const path of Object.keys(result.metafile.outputs)) {
  const absolute = resolve(root, path);
  embed(absolute, '/' + slash(absolute.slice(uiOutput.length + 1)));
}
for (const name of readdirSync(join(windows, 'headless'))) {
  embed(join(windows, 'headless', name), '/__atlas/headless/' + name);
}
embed(join(root, 'packages/core/dist/core.iife.js'), '/__atlas/headless/core.iife.js');
const widgetStyle = join(output, 'widget-style.js');
const theme = readFileSync(join(ROOT, 'generated/widget-theme.json'), 'utf8');
const widgetStrings = readFileSync(join(ROOT, 'generated/widget-strings.json'), 'utf8');
writeFileSync(widgetStyle, `globalThis.atlasWidgetStyle = { theme: ${theme}, strings: ${widgetStrings} };\n`);
embed(widgetStyle, '/__atlas/headless/widget-style.js');
if (debug) {
  for (const name of readdirSync(join(windows, 'testpage'))) {
    embed(join(windows, 'testpage', name), '/__atlas/test/' + name);
  }
}
const compression = join(output, 'compression.json');
writeFileSync(compression, JSON.stringify(assets));
execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
  join(root, 'scripts/build-windows/compress.ps1'), compression], { stdio: 'inherit' });
for (const asset of assets) {
  const size = statSync(asset.source).size;
  const packed = statSync(asset.destination).size < size;
  rc += `${asset.id} RCDATA "${slash(packed ? asset.destination : asset.source)}"\n`;
  routes += `    {L"${asset.route}", ${asset.id}, ${packed ? size : 0}},\n`;
}
const mode = join(output, 'build-kind.txt');
writeFileSync(mode, `SuperJLU.Atlas.Windows.${debug ? 'Debug' : 'Release'}/1`);
rc += `2 RCDATA "${slash(mode)}"\n`;
const strings = JSON.parse(readFileSync(join(ROOT, 'generated/widget-strings.json'), 'utf8'));
const labels = ['now', 'next', 'today', 'noClassToday', 'doneToday', 'empty'];
const tokens = JSON.parse(readFileSync(join(ROOT, 'tokens.json'), 'utf8'));
const [fontSize, lineHeight, fontWeight] = tokens.type.desktop.callout;
const values = { fontSize, lineHeight, fontWeight, paddingX: tokens.space[3],
  paddingY: tokens.space[2], radius: tokens.radius.xs };
const header = [
  ...labels.map(name => `inline constexpr auto ${name} = L${JSON.stringify(strings[name])};`),
  ...Object.entries(values).map(([key, value]) => `inline constexpr int ${key} = ${value};`),
].join('\n');
writeFileSync(join(output, 'widget-strings.generated.h'), `#pragma once\nnamespace atlas::labels {\n${header}\n}\n`);
writeFileSync(join(output, 'assets.generated.h'), `inline constexpr Asset assets[] = {\n${routes}};\n`);
writeFileSync(join(output, 'resources.rc'), rc);
