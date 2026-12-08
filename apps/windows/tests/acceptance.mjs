import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import { resolve, join, basename } from 'node:path';
import { createSim } from '../../../packages/sim/src/server.ts';

const executable = resolve(process.argv[2]);
const output = resolve(process.argv[3]);
const root = join(output, 'SuperJLU.Atlas.Simulator');
await mkdir(root, { recursive: true });
const sim = await createSim({ httpsPort: null, rttMs: 30, vpnRttMs: 80 });
const child = spawn(executable, ['--simulator-test', root, String(sim.httpPort)], { stdio: 'ignore' });
const timer = setTimeout(() => child.kill(), 60_000);

try {
  const [exitCode] = await once(child, 'exit');
  const result = JSON.parse(await readFile(join(root, 'self-test.json'), 'utf8'));
  assert.equal(exitCode, 0, JSON.stringify(result));
  assert.equal(result.ok, true, JSON.stringify(result));
  const report = { ...result.results, requests: sim.stats.requests };
  report.startup = (await readFile(join(root, 'startup.log'), 'utf8')).trim();
  assert.equal(sim.stats.byPath['cas.jlu.edu.cn/tpass/code'], 1, 'Image captcha was not fetched');
  for (const name of ['snapshot', 'reminders']) {
    const bytes = await readFile(join(root, 'tray/store', 'v-' + name + '.enc'));
    assert.equal(bytes.subarray(0, 5).toString(), 'JLUT1');
    report[name + 'Bytes'] = bytes.length;
    assert(bytes.length > 35, name + ' was empty');
  }
  await copyFile(join(root, 'testpage.png'), join(output, 'real-schedule.png'));
  await writeFile(join(output, 'simulator.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} finally {
  clearTimeout(timer);
  await sim.close();
  execFileSync('cmdkey.exe', ['/delete:' + basename(root)], { stdio: 'ignore' });
}
