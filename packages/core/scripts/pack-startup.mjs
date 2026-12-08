import { createHash } from 'node:crypto';
import { dirname, posix, resolve } from 'node:path';
import { build } from 'esbuild';

// Join esbuild's startup chunks without copying shared modules into lazy chunks.
// Lazy chunks keep their original imports, which resolve to re-exports of the same bindings.
export async function packStartup(result, root, target) {
  const outputs = result.metafile.outputs;
  const entry = 'dist/core.esm.js';
  const eager = new Set([entry]);
  for (const file of eager) {
    for (const dependency of outputs[file].imports) {
      if (dependency.kind === 'import-statement' && !dependency.external) eager.add(dependency.path);
    }
  }
  const lazy = Object.keys(outputs).filter(file => !eager.has(file));
  const shared = new Set(lazy.flatMap(file => outputs[file].imports.map(dependency => dependency.path))
    .filter(file => file !== entry && eager.has(file)));
  const bindings = new Map([...shared].map((file, index) => [
    file, outputs[file].exports.map((name, position) => [name, `shared${index}_${position}`]),
  ]));
  const reexport = (names, path) => names.length
    ? `export{${names.map(([name, alias]) => name === alias ? name : `${name} as ${alias}`).join(',')}}from${JSON.stringify(path)};`
    : `import${JSON.stringify(path)};`;
  const publicNames = outputs[entry].exports.map(name => [name, name]);
  const startupSource = [
    reexport(publicNames, './core.esm.js'),
    ...[...bindings].map(([file, names]) => reexport(names, './' + posix.relative('dist', file))),
  ].join('\n');
  const virtual = new Map(result.outputFiles.map(file => [file.path, file.text]));
  const chunkDir = resolve(root, 'dist/chunks');
  const packed = await build({
    absWorkingDir: root, stdin: { contents: startupSource, resolveDir: resolve(root, 'dist') },
    format: 'esm', target, platform: 'neutral', bundle: true, minify: true, legalComments: 'inline', write: false,
    plugins: [{
      name: 'pack-startup',
      setup(context) {
        context.onResolve({ filter: /^\./ }, args => {
          const path = resolve(args.resolveDir, args.path);
          if (args.kind === 'dynamic-import') {
            return { path: './' + posix.relative(chunkDir, path).replace(/^\.\//, ''), external: true };
          }
          return { path, namespace: 'split-chunk' };
        });
        context.onLoad({ filter: /.*/, namespace: 'split-chunk' }, args => ({
          contents: virtual.get(args.path), resolveDir: dirname(args.path),
        }));
      },
    }],
  });
  const startup = packed.outputFiles[0].contents;
  const hash = createHash('sha256').update(startup).digest('hex').slice(0, 12);
  const startupPath = `dist/chunks/startup-${hash}.js`;
  const files = new Map([
    [entry, reexport(publicNames, './' + posix.relative('dist', startupPath))],
    [startupPath, startup],
    ...[...bindings].map(([file, names]) => [file, reexport(names.map(([name, alias]) => [alias, name]),
      './' + posix.relative(posix.dirname(file), startupPath))]),
    ...lazy.map(file => [file, virtual.get(resolve(root, file))]),
  ]);
  return { files, eager: [entry, startupPath] };
}
