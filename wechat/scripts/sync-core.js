const assert = require('node:assert/strict');
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { buildSync } = require('esbuild');
const { fingerprint, fingerprintPath } = require('./core-fingerprint');

const coreDir = path.resolve(__dirname, '../../packages/core');
const vendorDir = path.resolve(__dirname, '../miniprogram/vendor');
execFileSync(process.execPath, [path.join(coreDir, 'scripts/build.mjs')], { stdio: 'inherit' });
const shared = buildSync({
  absWorkingDir: coreDir,
  stdin: {
    contents: [
      "export { parseScore } from './src/grades/index.ts';",
      "export { addDays, localISO, validDay, weekdayOf } from './src/timetable/time.ts';",
      "export { mergePeriods } from './src/timetable/index.ts';",
      "export { parseExam, parseGrades } from './src/jwxt/rows.ts';",
      "export { normalizePlan, planNodes } from './src/jwxt/plan.ts';",
      "export { resolvePlanCourses } from './src/jwxt/plan-matching.ts';",
      "export { mergePlanNodes, renderPlanGroups } from './src/jwxt/plan-view.ts';",
      "export { inExamTermBoundary, precedingTerm } from './src/jwxt/exam-boundary.ts';",
      "export { examStatus, pendingExam } from './src/jwxt/exam-status.ts';"
    ].join('\n'),
    resolveDir: coreDir
  },
  bundle: true, format: 'cjs', target: 'es2017', platform: 'neutral', minify: true, write: false
});
const files = {
  'core.js': readFileSync(path.join(coreDir, 'dist/core.cjs.js')),
  'offline.js': Buffer.from(shared.outputFiles[0].contents)
};
const check = process.argv.includes('--check');
if (!check) mkdirSync(vendorDir, { recursive: true });
for (const [name, bytes] of Object.entries(files)) {
  const file = path.join(vendorDir, name);
  if (check) {
    assert.ok(readFileSync(file).equals(bytes), name + ' 已过期，请运行 node wechat/scripts/sync-core.js');
  } else {
    writeFileSync(file, bytes);
  }
  console.log(name + '  ' + bytes.length + ' B  ' + (check ? '一致' : '已同步'));
}
if (check) assert.deepEqual(fingerprint(), JSON.parse(readFileSync(fingerprintPath, 'utf8')));
else writeFileSync(fingerprintPath, JSON.stringify(fingerprint(), null, 2) + '\n');
