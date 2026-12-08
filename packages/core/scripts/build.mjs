import { build } from 'esbuild';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { checkWechat } from './check-wechat.mjs';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { packStartup } from './pack-startup.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const releaseVersion = JSON.stringify(process.env.RELEASE_VERSION || version);
await mkdir(new URL('../dist/', import.meta.url), { recursive: true });
const cjs = {
  // The mini program can use offline features before it installs browser globals for the network assembly.
  contents: `
    export { createGradeRules, computeGrades, makeGrades, builtinSchemes } from './src/grades/index.ts';
    export { importGrades } from './src/import/index.ts';
    export { examStatus } from './src/jwxt/exam-status.ts';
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
    define: { __SUPERJLU_RELEASE_VERSION__: releaseVersion, ...(format === 'cjs' ? { globalThis: '__superjluGlobal' } : {}) },
    ...(format === 'cjs' ? {
      banner: { js: 'var __superjluGlobal = typeof self === "object" ? self : typeof global === "object" ? global : {};' },
    } : {}),
    ...(format === 'esm' ? {} : { outfile: `dist/${name}` }), bundle: true, inject: ['./src/net/globals.ts'], format, target, platform: 'neutral', minify: true, legalComments: 'inline',
    // Production headless hosts load globalThis.SuperJLUCore.createSuperJLU.
    globalName: format === 'iife' ? 'SuperJLUCore' : undefined, metafile: true, write: false,
  });
  const { files, eager } = format === 'esm' ? await packStartup(result, root, target) : {
    files: new Map([[`dist/${name}`, result.outputFiles[0].contents]]),
  };
  if (eager) await mkdir(new URL('../dist/chunks/', import.meta.url), { recursive: true });
  const compressed = new Map();
  for (const [path, contents] of files) {
    const file = Buffer.from(contents);
    await writeFile(new URL('../' + path, import.meta.url), file);
    if (format === 'cjs') checkWechat(file.toString(), path);
    const gzip = gzipSync(file, { level: 9 }).length;
    const brotli = brotliCompressSync(file, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length;
    compressed.set(path, brotli);
    const importer = Object.entries(result.metafile.outputs[path]?.inputs ?? {}).reduce((bytes, [inputPath, input]) =>
      inputPath.startsWith('src/import/') && !inputPath.includes('/iife-') ? bytes + input.bytesInOutput : bytes, 0);
    console.log(`${path.slice(5)}  ${file.length} B  gzip ${gzip} B  brotli ${brotli} B  成绩导入模块 ${importer} B`);
  }
  if (eager) {
    const bytes = eager.reduce((total, path) => total + compressed.get(path), 0);
    const total = [...compressed.values()].reduce((sum, bytes) => sum + bytes, 0);
    console.log(`ESM 静态依赖合计 ${bytes} B brotli（${eager.length} 份），全部 ${total} B brotli（${files.size} 份）`);
  }
}
