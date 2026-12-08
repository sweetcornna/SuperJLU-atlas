import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { coreDefine } from '../build-common/version.mjs';

const core = fileURLToPath(new URL('../../packages/core/', import.meta.url));
await build({
  absWorkingDir: core,
  stdin: {
    contents: "export * from './src/index.ts'; export { importGrades } from './src/import/index.ts';",
    resolveDir: core,
    sourcefile: 'headless-entry.js',
  },
  outfile: process.argv[2],
  bundle: true,
  inject: ['./src/net/globals.ts'],
  format: 'iife',
  target: 'es2020',
  platform: 'neutral',
  minify: true,
  legalComments: 'inline',
  globalName: 'SuperJLUCore',
  define: coreDefine(),
});
