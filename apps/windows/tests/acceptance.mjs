import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { resolve, join, basename } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { createSim } from '../../../packages/sim/src/server.ts';

const executable = resolve(process.argv[2]);
const browserExecutable = join(resolve(executable, '..'), 'superjlu-ui-acceptance.exe');
const output = resolve(process.argv[3]);
const shots = join(output, 'shots');
const evidence = fileURLToPath(new URL('./desktop-evidence.py', import.meta.url));
const exec = promisify(execFile);
const origin = 'https://app.superjlu.invalid/';
const tabs = ['schedule', 'grades', 'exams', 'academic', 'rooms', 'notices', 'more'];
const rendered = {
  schedule: '.course', grades: '.gr-row .gr-main .gr-name', exams: '.exam-next .ex-name, .exam-title',
  academic: '.ac-sum .ac-num', rooms: '.rooms-form', notices: '.nrow-title', more: '.page-title',
};
const rows = [];
await mkdir(shots, { recursive: true });
await copyFile(executable, browserExecutable);
const sim = await createSim({ httpsPort: null, rttMs: 30, vpnRttMs: 80 });

function frame(page) {
  return page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function poll(read, label) {
  const deadline = performance.now() + 30_000;
  while (performance.now() < deadline) {
    const value = await read();
    if (value) return value;
    await delay(50);
  }
  throw new Error(label);
}

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function openTab(page, id) {
  await page.locator(`.sidebar button[data-tab="${id}"]`).click();
  const current = page.locator(`.tabview[data-tab="${id}"]:not([hidden])`);
  await current.locator('.page-title').waitFor();
  return current;
}

async function checkContent(panel, id) {
  await panel.locator(rendered[id]).first().waitFor();
  assert.equal(await panel.getByText('页面加载失败', { exact: true }).count(), 0, id);
}

async function quit(child) {
  if (child.exitCode !== null) return;
  await exec('python', [evidence, 'quit', String(child.pid)]);
}

async function resetFromFailure(root, endpoint) {
  const archive = join(root, 'store', 'v-core_state.enc');
  const quarantine = join(root, 'storage-quarantine', 'fixture');
  await mkdir(quarantine, { recursive: true });
  await copyFile(archive, join(quarantine, 'v-core_state.enc'));
  await writeFile(archive, 'SJW1');
  const child = spawn(browserExecutable, ['--simulator-test', root, String(sim.httpPort)], { stdio: 'ignore' });
  let browser;
  try {
    await poll(async () => (await fetch(endpoint + '/json/version').catch(() => null))?.ok,
      'S14: WebView2 did not start with truncated ciphertext');
    browser = await chromium.connectOverCDP(endpoint);
    const [context] = browser.contexts();
    const page = await poll(() => context.pages().find(item => item.url().startsWith(origin)), 'S14: no Atlas page');
    await page.getByRole('heading', { name: 'SuperJLU 没能启动' }).waitFor();
    await page.getByRole('button', { name: '重置本地数据…' }).click();
    await page.getByRole('button', { name: '确认重置' }).click();
    await page.locator('html[data-ready="1"][data-platform="windows"]').waitFor({ state: 'attached' });
    await page.getByRole('button', { name: '登录并同步' }).waitFor();
    await assert.rejects(stat(quarantine), { code: 'ENOENT' });
    console.log('PASS S14: the production reset button cleared a truncated archive and reloaded the app');
    const replies = await page.evaluate(async () => {
      const channel = chrome.webview;
      let next = 0;
      const call = (op, ...args) => new Promise(resolve => {
        const id = `r7-${++next}`;
        const receive = ({ data }) => {
          if (data.id !== id) return;
          channel.removeEventListener('message', receive);
          resolve(data);
        };
        channel.addEventListener('message', receive);
        channel.postMessage({ id, op, args });
      });
      const info = await call('info');
      const head = (await call('store.getVersioned', 'core_state')).result;
      const snapshot = { v: 2, timezone: 'Asia/Shanghai', generatedAt: new Date().toISOString(), sessions: [] };
      const published = await call('widget.publish', snapshot, head.rev);
      const stale = await call('widget.publish', snapshot, 0);
      const reminders = await call('notify.schedule', [], 0);
      const balloon = await call('test.balloonAfterReset');
      return { info, published, stale, reminders, balloon };
    });
    assert(replies.info.result.textScale >= 1, 'Windows host did not provide the system text scale');
    assert.equal(replies.published.ok, true, JSON.stringify(replies.published));
    assert.equal(replies.stale.error?.code, 'conflict');
    assert.equal(replies.reminders.error?.code, 'conflict');
    assert.equal(replies.balloon.result, false, 'R7W-6: a timeout callback delivered a queued balloon after reset');
    console.log('PASS R7W-6: the timeout callback dropped a queued balloon after reset');
  } finally {
    if (child.exitCode === null) await quit(child).catch(() => child.kill());
    if (browser?.isConnected()) await browser.close();
  }
}

async function trial(index) {
  sim.reset();
  const root = join(output, `SuperJLU.Atlas.Sim.${randomUUID()}`);
  await mkdir(root);
  const port = await freePort();
  const endpoint = `http://127.0.0.1:${port}`;
  const browserArgs = `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1 --disable-background-networking --host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1"`;
  await exec('python', [evidence, 'browser-policy', browserExecutable, browserArgs]);
  const child = spawn(browserExecutable, ['--simulator-test', root, String(sim.httpPort)], { stdio: 'ignore' });
  let browser, page, renewal;
  const consoleErrors = [], external = [];
  try {
    await poll(async () => {
      if (child.exitCode !== null) throw new Error(await readFile(join(root, 'error.txt'), 'utf8'));
      const response = await fetch(endpoint + '/json/version').catch(() => null);
      return response?.ok;
    }, 'WebView2 CDP endpoint was not available');
    browser = await chromium.connectOverCDP(endpoint);
    const [context] = browser.contexts();
    page = await poll(() => context.pages().find(item => item.url().startsWith(origin)), 'No Atlas WebView2 page');
    page.setDefaultTimeout(20_000);
    page.on('pageerror', error => consoleErrors.push(error.message));
    page.on('console', message => {
      if (message.type() === 'error' || message.type() === 'assert') consoleErrors.push(message.text());
    });
    page.on('request', request => {
      if (/^https?:/.test(request.url()) && !request.url().startsWith(origin)) external.push(request.url());
    });
    await page.locator('html[data-ready="1"][data-platform="windows"]').waitFor({ state: 'attached' });
    assert.equal(await page.evaluate(() => '__mockHost' in window), false);
    assert(await page.locator('link[rel="modulepreload"][href*="chunks/"]').count() > 0,
      'Windows index.html did not preload the initial module graph');
    const startup = await poll(() => readFile(join(root, 'startup.log'), 'utf8').catch(() => ''), 'Missing ui.ready');

    await page.getByRole('button', { name: '登录并同步' }).click();
    await page.locator('#login-user').fill('simstu');
    await page.locator('#login-pw').fill('Sim-Passw0rd!');
    const loginStarted = performance.now();
    await page.locator('.login button[type=submit]').click();
    const wechat = page.locator('#login-code:enabled');
    const manual = page.getByRole('button', { name: '手动输入图形验证码' });
    await wechat.or(manual).first().waitFor();

    if (await manual.isVisible()) {
      await manual.click();
      const graph = page.locator('#login-captcha:enabled');
      await graph.waitFor();
      const session = [...sim.state.cas.values()].find(item => item.user === 'simstu' && item.captcha);
      assert.match(session?.captcha?.label ?? '', /^\d{4}$/);
      await graph.fill(session.captcha.label);
      await page.getByRole('button', { name: '提交并发送微信验证码' }).click();
    }
    await wechat.waitFor();
    const code = sim.wechatCode('simstu');
    assert.match(code ?? '', /^\d{6}$/);
    await wechat.fill(code);
    await page.getByRole('button', { name: '完成登录' }).click();
    await page.getByText('登录成功，正在同步…', { exact: true }).waitFor();
    const syncedAt = performance.now();
    await page.getByText('同步完成', { exact: true }).waitFor();
    await page.locator('.side-sync-btn').getByText(/^已同步 /).waitFor();
    const syncMs = performance.now() - syncedAt;
    const syncStatus = JSON.parse(await page.locator('html').getAttribute('data-atlas-sync'));
    assert(Object.keys(syncStatus).length === 10 && Object.values(syncStatus).every(status => status === 'ok'),
      JSON.stringify(syncStatus));
    const syncRequests = { ...sim.stats.byPath };
    assert((syncRequests['GET cas.jlu.edu.cn/tpass/code'] ?? 0) >= 1, syncRequests);
    if (index === 1) await page.getByText('同步完成', { exact: true }).waitFor({ state: 'hidden' });

    for (const [theme, title] of [['light', '浅色'], ['dark', '深色']]) {
      await page.getByRole('button', { name: /^外观：/ }).click();
      await page.getByRole('menuitem', { name: title, exact: true }).click();
      await page.locator(`html[data-theme="${theme}"]`).waitFor({ state: 'attached' });
      for (const id of tabs) {
        const panel = await openTab(page, id);
        await checkContent(panel, id);
        if (id === 'rooms' && theme === 'light') {
          const campus = panel.getByRole('radiogroup', { name: '校区' });
          await campus.getByRole('radio').first().click();
          await panel.getByRole('button', { name: '查询空教室' }).click();
          await panel.getByRole('heading', { name: /^找到 \d+ 间空教室$/ }).waitFor();
        }
        await frame(page);
        if (index === 1) {
          const image = await page.screenshot({ path: join(shots, `${theme}-${id}.png`) });
          assert(image.length > 1000, id);
        }
      }
    }
    await openTab(page, 'schedule');
    await frame(page);
    const navigationStarted = performance.now();
    for (const id of [...tabs.slice(1), ...tabs.slice(0, -1).reverse()]) {
      await checkContent(await openTab(page, id), id);
      await frame(page);
    }
    const switchMs = performance.now() - navigationStarted;

    const { stdout } = await exec('python', [evidence, 'memory', String(child.pid)]);
    const snapshot = await readFile(join(root, 'tray', 'store', 'v-snapshot.enc'));
    assert.equal(snapshot.subarray(0, 5).toString(), 'JLUT1');
    assert(snapshot.length > 35);
    const nativeNavigation = await page.evaluate(() => new Promise((resolve, reject) => {
      const channel = chrome.webview;
      const id = 'acceptance-navigation';
      const listen = ({ data }) => {
        if (data.id !== id) return;
        channel.removeEventListener('message', listen);
        if (data.ok) resolve(data.result.external);
        else reject(new Error(data.error.message));
      };
      channel.addEventListener('message', listen);
      channel.postMessage({ id, op: 'test.navigation', args: [] });
    }));
    const report = {
      startupMs: Number(startup.match(/process_start_to_ui_ready_ms=(\d+)/)?.[1]),
      loginMs: Math.round(syncedAt - loginStarted),
      syncMs: Math.round(syncMs),
      switchMs: Math.round(switchMs),
      memory: JSON.parse(stdout), requests: sim.stats.requests, snapshotBytes: snapshot.length, browser: browser.version(),
      consoleErrors, external, externalNavigations: nativeNavigation, syncStatus,
    };
    assert(Number.isFinite(report.startupMs), startup);
    assert.deepEqual(consoleErrors, [], 'WebView2 console errors');
    assert.deepEqual(external, [], 'External requests attempted by WebView2');
    assert.deepEqual(nativeNavigation, [], 'External navigation attempted by WebView2');
    await quit(child);

    renewal = spawn(executable, ['--local-test', root, 'tray-measure'], { stdio: 'ignore' });
    const [exitCode] = await once(renewal, 'exit', { signal: AbortSignal.timeout(30_000) });
    assert.equal(exitCode, 0);
    const tray = JSON.parse(await readFile(join(root, 'tray-test-complete.json'), 'utf8'));
    assert.equal(tray.ok, true, JSON.stringify(tray));
    assert(Number.isFinite(tray.elapsedMs), JSON.stringify(tray));
    if (index === 1) await resetFromFailure(root, endpoint);
    return { ...report, trayMs: tray.elapsedMs };
  } catch (error) {
    await writeFile(join(output, `failure-${index}.json`), JSON.stringify({
      error: String(error), consoleErrors, external, requests: sim.stats.byPath,
      root, body: page && !page.isClosed() ? await page.locator('body').innerText({ timeout: 2000 }).catch(() => '') : '',
      browserArgs: child.exitCode === null
        ? (await exec('python', [evidence, 'browser-args', String(child.pid)]).catch(() => ({}))).stdout : '',
    }, null, 2));
    throw error;
  } finally {
    if (child.exitCode === null) await quit(child).catch(() => child.kill());
    if (renewal?.exitCode === null) renewal.kill();
    if (browser?.isConnected()) await browser.close();
    await exec('python', [evidence, 'browser-policy', browserExecutable]);
    spawnSync('cmdkey.exe', ['/delete:' + basename(root)], { stdio: 'ignore' });
  }
}

try {
  for (let index = 1; index <= 5; ++index) {
    const result = await trial(index);
    rows.push(result);
    console.log(JSON.stringify({ index, ...result }));
    await writeFile(join(output, 'simulator-samples.json'), JSON.stringify(rows, null, 2));
  }
  const median = values => values.toSorted((a, b) => a - b)[2];
  const result = Object.fromEntries(['startupMs', 'loginMs', 'syncMs', 'switchMs', 'trayMs', 'requests', 'snapshotBytes']
    .map(key => [key, median(rows.map(row => row[key]))]));
  result.memory = Object.fromEntries(Object.keys(rows[0].memory).map(key => [key, median(rows.map(row => row.memory[key]))]));
  result.runs = rows.length;
  await writeFile(join(output, 'simulator.json'), JSON.stringify(result, null, 2));
  console.log('PASS five real Windows WebView2 UI runs; medians ' + JSON.stringify(result));
} finally {
  await sim.close();
}
