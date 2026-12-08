import { build } from 'esbuild';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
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
for (const [format, target] of [['esm', 'es2020'], ['iife', 'es2020'], ['cjs', 'es2017']]) {
  const name = `core.${format}.js`;
  const result = await build({
    absWorkingDir: root, ...(format === 'cjs' ? { stdin: cjs } : { entryPoints: ['src/index.ts'] }),
    outfile: `dist/${name}`, bundle: true, format, target, platform: 'neutral', minify: true, legalComments: 'inline',
    globalName: format === 'iife' ? 'SuperJLUCore' : undefined, metafile: true,
  });
  const file = await readFile(new URL(`../dist/${name}`, import.meta.url));
  const gzip = gzipSync(file, { level: 9 }).length;
  const brotli = brotliCompressSync(file, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length;
  const output = Object.values(result.metafile.outputs)[0];
  const importer = Object.entries(output.inputs).reduce((bytes, [path, input]) => path.startsWith('src/import/') ? bytes + input.bytesInOutput : bytes, 0);
  console.log(`${name}  ${file.length} B  gzip ${gzip} B  brotli ${brotli} B  成绩导入模块 ${importer} B`);
}
