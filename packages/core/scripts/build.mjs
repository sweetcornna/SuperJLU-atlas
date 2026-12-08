import { build } from 'esbuild';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { checkWechat } from './check-wechat.mjs';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

const root = fileURLToPath(new URL('../', import.meta.url));
await mkdir(new URL('../dist/', import.meta.url), { recursive: true });
const cjs = {
  // The mini program can use offline features before it installs browser globals for the network assembly.
  contents: `
    export { createGradeRules, computeGrades, makeGrades, builtinSchemes } from './src/grades/index.ts';
    export { importGrades } from './src/import/index.ts';
    export { examStatus } from './src/jwxt/rows.ts';
    export { weekOf, currentWeek, sessionsForWeek, sessionsForDay } from './src/timetable/index.ts';
    export function createSuperJLU(host, options) {
      return require('./src/app.ts').createSuperJLU(host, options);
    }
  `,
  resolveDir: root,
  sourcefile: 'wechat-entry.js',
};
const iife = {
  contents: `export * from './src/index.ts'; export { importGrades } from './src/import/index.ts';`,
  resolveDir: root,
  sourcefile: 'headless-entry.js',
};
for (const [format, target] of [['esm', 'es2020'], ['iife', 'es2020'], ['cjs', 'es2017']]) {
  const name = `core.${format}.js`;
  const result = await build({
    absWorkingDir: root,
    ...(format === 'cjs' ? { stdin: cjs } : format === 'iife' ? { stdin: iife } :
      { entryPoints: { 'core.esm': 'src/index.ts' }, splitting: true, chunkNames: 'chunks/[name]-[hash]', outdir: 'dist' }),
    ...(format === 'cjs' ? {
      define: { globalThis: '__superjluGlobal' },
      banner: { js: 'var __superjluGlobal = typeof self === "object" ? self : typeof global === "object" ? global : {};' },
    } : {}),
    ...(format === 'esm' ? {} : { outfile: `dist/${name}` }), bundle: true, inject: ['./src/net/globals.ts'], format, target, platform: 'neutral', minify: true, legalComments: 'inline',
    // Production headless hosts load globalThis.SuperJLUCore.createSuperJLU.
    globalName: format === 'iife' ? 'SuperJLUCore' : undefined, metafile: true,
  });
  const compressed = new Map();
  for (const [path, output] of Object.entries(result.metafile.outputs)) {
    const file = await readFile(new URL('../' + path, import.meta.url));
    if (format === 'cjs') checkWechat(file.toString(), path);
    const gzip = gzipSync(file, { level: 9 }).length;
    const brotli = brotliCompressSync(file, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length;
    compressed.set(path, brotli);
    const importer = Object.entries(output.inputs).reduce((bytes, [inputPath, input]) =>
      inputPath.startsWith('src/import/') && !inputPath.includes('/iife-') ? bytes + input.bytesInOutput : bytes, 0);
    console.log(`${path.slice(5)}  ${file.length} B  gzip ${gzip} B  brotli ${brotli} B  成绩导入模块 ${importer} B`);
  }
  if (format === 'esm') {
    const files = new Set(['dist/core.esm.js']);
    for (const path of files) for (const dependency of result.metafile.outputs[path].imports) {
      if (dependency.kind === 'import-statement' && !dependency.external) files.add(dependency.path);
    }
    const bytes = [...files].reduce((total, path) => total + compressed.get(path), 0);
    console.log(`ESM 静态依赖合计 ${bytes} B brotli（${files.size} 份）`);
  }
}
