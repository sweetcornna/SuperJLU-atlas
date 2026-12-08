import { build } from 'esbuild';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

const root = fileURLToPath(new URL('../', import.meta.url));
await mkdir(new URL('../dist/', import.meta.url), { recursive: true });
for (const [format, target] of [['esm', 'es2020'], ['iife', 'es2020'], ['cjs', 'es2017']]) {
  const name = `core.${format}.js`;
  const result = await build({
    absWorkingDir: root, entryPoints: ['src/index.ts'], outfile: `dist/${name}`,
    bundle: true, format, target, platform: 'neutral', minify: true, legalComments: 'inline',
    globalName: format === 'iife' ? 'SuperJLUCore' : undefined, metafile: true,
  });
  const file = await import('node:fs/promises').then(fs => fs.readFile(new URL(`../dist/${name}`, import.meta.url)));
  const gzip = gzipSync(file, { level: 9 }).length;
  const brotli = brotliCompressSync(file, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length;
  const output = Object.values(result.metafile.outputs)[0];
  const importer = Object.entries(output.inputs).reduce((bytes, [path, input]) => path.startsWith('src/import/') ? bytes + input.bytesInOutput : bytes, 0);
  console.log(`${name}  ${file.length} B  gzip ${gzip} B  brotli ${brotli} B  成绩导入模块 ${importer} B`);
}
