import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { resolve, join, basename } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { createSim } from '../../../packages/sim/src/server.ts';

const executable = resolve(process.argv[2]);
const output = resolve(process.argv[3]);
const root = join(output, 'SuperJLU.Atlas.Simulator');
const report = {};
await mkdir(root, { recursive: true });
const sim = await createSim({ httpsPort: null, rttMs: 30, vpnRttMs: 80 });
const listener = createServer();
await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
const port = listener.address().port;
await new Promise(resolve => listener.close(resolve));
const child = spawn(executable, ['--simulator', root, String(sim.httpPort)], {
  env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}` },
  stdio: 'ignore',
});
let browser;

try {
  const endpoint = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 30_000;
  while (true) {
    assert(child.exitCode === null, 'Windows App quit during startup');
    if (await fetch(endpoint + '/json/version').then(r => r.ok, () => false)) break;
    assert(Date.now() < deadline, 'WebView2 CDP did not start');
    await delay(100);
  }
  browser = await chromium.connectOverCDP(endpoint);
  const context = browser.contexts()[0];
  const page = context.pages()[0] ?? await context.waitForEvent('page');
  const errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  await page.locator('html[data-ready]').waitFor();
  assert.equal(await page.locator('html').getAttribute('data-platform'), 'windows');
  assert.equal(await page.evaluate(() => typeof window.__mockHost), 'undefined');
  report.startup = (await readFile(join(root, 'startup.log'), 'utf8')).trim();
  assert.equal(sim.stats.requests, 0, 'startup contacted the simulator');

  // The world has a fixed term. Keep the browser's calendar in that term on repeat CI runs.
  await page.clock.setFixedTime(new Date('2026-12-08T02:20:00Z'));
  await page.reload();
  await page.locator('html[data-ready]').waitFor();

  const started = performance.now();
  const login = await page.evaluate(() => window.__atlasSimulatorApp.auth.start('simstu', 'Sim-Passw0rd!', false));
  assert.equal(login.step, 'need-second-factor', JSON.stringify(login));
  const sent = await page.evaluate(() => window.__atlasSimulatorApp.auth.sendCode());
  assert.equal(sent.step, 'code-sent', JSON.stringify(sent));
  const code = sim.wechatCode('simstu');
  assert(code, 'simulator did not issue a WeChat code');
  const verified = await page.evaluate(code => window.__atlasSimulatorApp.auth.verify(code), code);
  assert.equal(verified.step, 'success', JSON.stringify(verified));
  report.loginMs = Math.round(performance.now() - started);

  const syncing = performance.now();
  const synced = await page.evaluate(async () => {
    const app = window.__atlasSimulatorApp;
    await app.settings.set('classReminderMinutes', 10);
    const status = await app.sync.all();
    await app.widgets.publish();
    const { account, slots, grades, exams } = app.state.get();
    return { status: Object.fromEntries(Object.entries(status).map(([k, v]) => [k, v.status])),
      account: account?.username, slots: slots.length, grades: grades.length, exams: exams.length };
  });
  report.syncMs = Math.round(performance.now() - syncing);
  report.totalMs = Math.round(performance.now() - started);
  report.synced = synced;
  assert.equal(synced.account, 'simstu');
  assert(synced.slots > 0 && synced.grades > 0 && synced.exams > 0, JSON.stringify(synced));

  await page.locator('.course').first().waitFor();
  report.visibleCourses = await page.locator('.course').count();
  await page.screenshot({ path: join(output, 'real-schedule.png') });
  for (const name of ['snapshot', 'reminders']) {
    const file = join(root, 'tray/store', 'v-' + name + '.enc');
    const bytes = await readFile(file);
    assert.equal(bytes.subarray(0, 5).toString(), 'JLUT1');
    report[name + 'Bytes'] = bytes.length;
    assert(bytes.length > 35, name + ' did not contain any registered data');
  }
  assert.deepEqual(errors, []);
  report.simulator = sim.stats;
  console.log(JSON.stringify({ ...report, simulator: { requests: report.simulator.requests } }));
  await writeFile(join(output, 'simulator.json'), JSON.stringify(report, null, 2));
} finally {
  if (browser) await browser.close();
  child.kill();
  await sim.close();
  // Per-run synthetic Windows credential. The legacy or normal app key is never used.
  spawn('cmdkey.exe', ['/delete:' + basename(root)], { stdio: 'ignore' });
}
