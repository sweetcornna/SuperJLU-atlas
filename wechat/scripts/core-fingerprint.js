const { createHash } = require('node:crypto');
const { existsSync, readFileSync, readdirSync } = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const core = path.join(root, 'packages/core');
const vendor = path.join(root, 'wechat/miniprogram/vendor');
const fingerprintPath = path.join(__dirname, 'core-fingerprint.json');
const vendorFiles = ['core.js', 'offline.js'];

function sha256(file) {
  // Git can convert JS and JSON line endings on Windows.
  return createHash('sha256').update(readFileSync(file, 'utf8').replace(/\r\n/g, '\n')).digest('hex');
}

function sourceFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(directory, entry.name);
    return entry.isDirectory() ? sourceFiles(file) : [file];
  });
}

function fingerprint() {
  const output = Object.fromEntries(vendorFiles.map(name => [name, sha256(path.join(vendor, name))]));
  if (!existsSync(core)) return { output };
  const files = [...sourceFiles(path.join(core, 'src')), path.join(core, 'scripts/build.mjs'), path.join(__dirname, 'sync-core.js')];
  const lock = JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  const inputs = files.map(file => path.relative(root, file).split(path.sep).join('/') + ' ' + sha256(file)).sort();
  inputs.push(lock.packages['node_modules/esbuild'].integrity);
  return { output, source: createHash('sha256').update(inputs.join('\n')).digest('hex') };
}

module.exports = { fingerprint, fingerprintPath };
