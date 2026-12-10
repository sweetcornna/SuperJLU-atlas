// 应用内登录验收：在模拟器/真机的 debug 包上，对着本机 packages/sim 走完整登录，
// 全程盯着前台窗口，确认从未登录到进入首页没有离开过 App；再验证冷启动后登录态还在、
// 登录失败与会话过期都在应用内处理。CI：.github/workflows/android-emulator.yml。
// 用法：node apps/android/tests/inapp_login.mjs <输出目录>（需要 adb 能看到一台设备，debug APK 已安装）
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const output = process.argv[2];
assert.ok(output, '用法：node apps/android/tests/inapp_login.mjs <输出目录>');
const REPO = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const simPort = 18779, devtools = 18780;
const pkg = 'io.github.sweetcornna.superjlu';
const adbPath = process.env.ANDROID_HOME ? join(process.env.ANDROID_HOME, 'platform-tools', 'adb') : 'adb';
const serial = process.env.ANDROID_SERIAL ? ['-s', process.env.ANDROID_SERIAL] : [];
const adb = (...args) => execFileSync(adbPath, [...serial, ...args], { encoding: 'utf8', maxBuffer: 64 << 20 });
const shots = join(output, 'shots');
mkdirSync(shots, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const pass = (name, detail = '') => { results.push({ name, ok: true }); console.log(`PASS ${name}${detail ? ' — ' + detail : ''}`); };
const fail = (name, error) => { results.push({ name, ok: false }); console.log(`FAIL ${name} — ${String(error?.message ?? error).split('\n')[0]}`); process.exitCode = 1; };
async function check(name, run) { try { pass(name, (await run()) ?? ''); } catch (e) { fail(name, e); console.error(e); } }

// —— 前台窗口监视：每 200 ms 记一次当前获得焦点的窗口属于哪个包 ——
const focus = { seen: new Map(), timer: null, busy: false };
function sampleFocus() {
  if (focus.busy) return;
  focus.busy = true;
  execFile(adbPath, [...serial, 'shell', 'dumpsys', 'window', 'displays'], { encoding: 'utf8', maxBuffer: 16 << 20 }, (error, text) => {
    focus.busy = false;
    if (error) return;
    const line = text.split('\n').find(l => l.includes('mCurrentFocus=')) ?? '';
    const owner = line.match(/\su\d+\s+([\w.]+)(?:\/[\w.$]+)?[}\s]/)?.[1] ?? line.match(/mCurrentFocus=(\S+)/)?.[1] ?? '?';
    focus.seen.set(owner, (focus.seen.get(owner) ?? 0) + 1);
  });
}
const watchFocus = () => { focus.seen.clear(); focus.timer = setInterval(sampleFocus, 200); };
function stopFocus() {
  clearInterval(focus.timer);
  return Object.fromEntries(focus.seen);
}
/** 这段时间里系统启动过的、不属于本应用的 Activity（含 ACTION_VIEW 交给浏览器的情况）。 */
function foreignStarts() {
  const log = adb('logcat', '-d', '-b', 'system', '-b', 'main', '-s', 'ActivityTaskManager:I', 'ActivityManager:I');
  return log.split('\n').filter(l => /START u\d+ \{/.test(l) && !l.includes(`cmp=${pkg}/`));
}

async function control(path, init) {
  const result = await fetch(`http://127.0.0.1:${simPort}/__sim/${path}`, init);
  assert.ok(result.ok, `${path}: ${result.status}`);
  return result.json();
}

async function attach() {
  const pid = adb('shell', 'pidof', pkg).trim();
  adb('forward', `tcp:${devtools}`, `localabstract:webview_devtools_remote_${pid}`);
  let target;
  for (const deadline = performance.now() + 30000; !target && performance.now() < deadline; await sleep(150)) {
    const response = await fetch(`http://127.0.0.1:${devtools}/json/list`).catch(() => null);
    target = response?.ok && (await response.json()).find(({ url }) => url.startsWith('https://appassets.superjlu.invalid/'));
  }
  assert.ok(target, '未找到 Android WebView（debug 包才开远程调试）');
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  const pending = new Map(), errors = [];
  let sequence = 0;
  socket.addEventListener('message', ({ data }) => {
    const { id, error, method, params, result } = JSON.parse(data);
    if (id) {
      const { resolve, reject } = pending.get(id);
      pending.delete(id);
      if (error) reject(new Error(JSON.stringify(error))); else resolve(result);
    } else if (method === 'Runtime.exceptionThrown') errors.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  async function evaluate(expression) {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }
  const wait = (expression, ms = 20000) => evaluate(`new Promise((resolve, reject) => {
    const deadline = performance.now() + ${ms};
    (function poll() {
      let value; try { value = (${expression}); } catch { value = false; }
      if (value) return resolve(true);
      if (performance.now() > deadline) return reject(Error('等待超时：' + ${JSON.stringify(expression)} + ' | ' +
        (document.querySelector('form.login')?.innerText ?? document.querySelector('main')?.innerText ?? '').slice(0, 300).replace(/\\n/g, ' / ')));
      setTimeout(poll, 50);
    })();
  })`);
  const click = async expression => {
    await wait(`(${expression}) && !(${expression}).disabled`);
    await evaluate(`(${expression}).click()`);
  };
  const fill = (selector, value) => evaluate(`(() => {
    const field = document.querySelector(${JSON.stringify(selector)});
    field.value = ${JSON.stringify(value)};
    field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const frame = () => evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))');
  await send('Runtime.enable');
  return { evaluate, wait, click, fill, frame, errors, close: () => socket.close() };
}

const screenshot = async name => {
  await sleep(350);
  writeFileSync(join(shots, name + '.png'), execFileSync(adbPath, [...serial, 'exec-out', 'screencap', '-p'], { maxBuffer: 64 << 20 }));
};
const launch = () => adb('shell', 'am', 'start', '-W', '-n', `${pkg}/.MainActivity`, '--ei', 'superjlu.simulatorPort', String(simPort));
const state = '__androidE2E.app.state.get()';
const submit = "document.querySelector('form.login button[type=submit]')";
const visibleButton = (text, scope = 'document') => `[...${scope}.querySelectorAll('button')].find(b => b.getClientRects().length && b.textContent.includes(${JSON.stringify(text)}))`;
const exactButton = (label, scope = 'document') => `[...${scope}.querySelectorAll('button')].find(
  b => b.getClientRects().length && (b.textContent.trim() === ${JSON.stringify(label)} ||
  b.querySelector('.row-title')?.textContent.trim() === ${JSON.stringify(label)}))`;
const tabPage = id => `document.querySelector('section.tabview[data-tab="${id}"]:not([hidden]):not([aria-busy]) .stack-page[data-depth="0"]:not([hidden])')`;
const nav = id => `document.querySelector('nav[aria-label="主导航"] button[data-tab="${id}"]')`;
const modules = ['schedule', 'grades', 'exams', 'calendar', 'periods', 'officialGpa', 'completion', 'plan', 'adjustments', 'notices'];
const synced = `${JSON.stringify(modules)}.every(m => ${state}.sync[m]?.status === 'ok')`;
const banner = "document.querySelector('form.login .banner')?.innerText";

// —— 学校模拟器 ——
const sim = spawn(process.execPath, [join(REPO, 'packages/sim/src/cli.ts'), '--no-https', '--http-port', String(simPort), '--rtt', '30', '--vpn-rtt', '80'], { stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((resolve, reject) => { sim.stdout.once('data', resolve); sim.once('exit', code => reject(new Error('模拟器退出 ' + code))); });

let browser;
try {
  adb('reverse', `tcp:${simPort}`, `tcp:${simPort}`);
  adb('shell', 'am', 'force-stop', pkg);
  adb('shell', 'pm', 'clear', pkg);
  try { adb('shell', 'pm', 'grant', pkg, 'android.permission.POST_NOTIFICATIONS'); } catch { /* API < 33 */ }
  adb('shell', 'cmd', 'uimode', 'night', 'no');
  adb('logcat', '-c');
  await control('reset?state=1', { method: 'POST' });

  // 1. 未登录 → 首页：全程不离开 App
  launch();
  watchFocus();
  browser = await attach();
  let { evaluate, wait, click, fill, frame } = browser;
  await wait("document.documentElement.hasAttribute('data-ready')");
  assert.equal(await evaluate("document.documentElement.dataset.platform + ':' + ('__mockHost' in window)"), 'android:false');
  assert.equal(await evaluate(`${state}.account?.username ?? null`), null, '清数据后应是未登录');
  await screenshot('login-0-logged-out');
  await click(visibleButton('登录', tabPage('schedule')));
  await wait("document.querySelector('#login-user') && !document.querySelector('#login-user').disabled");
  await fill('#login-user', 'simstu');
  await fill('#login-pw', 'Sim-Passw0rd!');
  await frame();
  await screenshot('login-1-form');
  await click(submit);
  await wait("document.querySelector('#login-code:not(:disabled)')");
  await screenshot('login-2-wechat-code');
  const first = await control('wechat-code?username=simstu');
  assert.match(first.code, /^\d{6}$/);
  await fill('#login-code', first.code);
  await click(submit);
  await wait(`${state}.session.jwxt === 'ok' && !document.querySelector('form.login')`);
  await wait(synced, 60000);
  await wait("!document.querySelector('.toast')", 15000).catch(() => {});
  await screenshot('login-3-home');
  const seen = stopFocus();
  const starts = foreignStarts();
  await check('登录全程前台窗口都属于本应用', () => {
    const others = Object.keys(seen).filter(owner => owner !== pkg);
    assert.deepEqual(others, [], '出现过别的前台窗口：' + JSON.stringify(seen));
    assert.ok((seen[pkg] ?? 0) >= 10, '采样太少：' + JSON.stringify(seen));
    return JSON.stringify(seen);
  });
  await check('登录全程没有启动任何外部 Activity（没有交给浏览器）', () => { assert.deepEqual(starts, []); });
  await check('登录后十个模块同步完成、课表有数据', async () => {
    const data = await evaluate(`(() => { const s = ${state}; return { account: s.account?.username, slots: s.slots.length, grades: s.grades.length, exams: s.exams.length, notices: s.notices.length }; })()`);
    assert.equal(data.account, 'simstu');
    assert.ok(data.slots > 0 && data.grades > 0 && data.exams > 0 && data.notices > 0, JSON.stringify(data));
    return JSON.stringify(data);
  });
  await check('图形验证码由应用内自动识别（模拟器收到取图与校验请求）', async () => {
    const stats = await control('stats');
    assert.ok(stats.byPath['GET cas.jlu.edu.cn/tpass/code'] >= 1 && stats.byPath['GET cas.jlu.edu.cn/tpass/recheckcode'] >= 1, JSON.stringify(stats.byPath));
  });
  await check('WebView 能显示 data: 与 blob: 图片（手动图形验证码用 data: 图片）', async () => {
    const sizes = await evaluate(`(async () => {
      const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
      const load = src => new Promise(resolve => { const img = new Image(); img.onload = () => resolve(img.naturalWidth); img.onerror = () => resolve(0); img.src = src; });
      const blob = new Blob([Uint8Array.from(atob(png), c => c.charCodeAt(0))], { type: 'image/png' });
      return { data: await load('data:image/png;base64,' + png), blob: await load(URL.createObjectURL(blob)) };
    })()`);
    assert.deepEqual(sizes, { data: 1, blob: 1 });
  });

  // 2. 冷启动：登录态和数据还在
  browser.close();
  adb('shell', 'am', 'force-stop', pkg);
  launch();
  browser = await attach();
  ({ evaluate, wait, click, fill, frame } = browser);
  await wait("document.documentElement.hasAttribute('data-ready')");
  await check('强停后冷启动仍是已登录，课表数据还在，不弹登录', async () => {
    const data = await evaluate(`(() => { const s = ${state}; return { account: s.account?.username ?? null, slots: s.slots.length, login: !!document.querySelector('form.login') }; })()`);
    assert.equal(data.account, 'simstu');
    assert.ok(data.slots > 0 && !data.login, JSON.stringify(data));
    return JSON.stringify(data);
  });
  await screenshot('cold-start');

  // 3. 会话过期：应用内提示并重新登录（密码已保存，只需要新的微信验证码）
  await control('expire?site=all', { method: 'POST' });
  adb('logcat', '-c');
  watchFocus();
  await evaluate(`__androidE2E.app.sync.all({ force: true }).catch(() => {})`);
  await check('会话过期后界面状态变为需要重新登录', async () => {
    await wait(`${state}.session.jwxt !== 'ok'`, 30000);
    return await evaluate(`${state}.session.jwxt`);
  });
  await check('会话过期后在应用内重新登录成功', async () => {
    await click(nav('more'));
    await wait(tabPage('more'));
    const relogin = visibleButton('重新登录');
    await wait(relogin, 15000);
    await screenshot('expired-0-more');
    await click(relogin);
    await wait("document.querySelector('#login-user') && !document.querySelector('#login-user').disabled");
    await screenshot('expired-1-login');
    if (!(await evaluate("document.querySelector('#login-user').value"))) await fill('#login-user', 'simstu');
    if (!(await evaluate(`${state}.savedAccounts.includes('simstu')`))) await fill('#login-pw', 'Sim-Passw0rd!');
    await click(submit);
    await wait(`document.querySelector('#login-code:not(:disabled)') || (${state}.session.jwxt === 'ok' && !document.querySelector('form.login'))`);
    if (await evaluate("!!document.querySelector('#login-code')")) {
      const { code } = await control('wechat-code?username=simstu');
      await fill('#login-code', code);
      await click(submit);
    }
    await wait(`${state}.session.jwxt === 'ok' && !document.querySelector('form.login')`);
    await wait(synced, 60000);
  });

  // 4. 登录失败：错密码、错微信验证码，都留在应用内并给出提示
  await evaluate(`__androidE2E.app.auth.logout()`);
  await wait(`!${state}.account`);
  await control('reset?state=1', { method: 'POST' });
  await click(nav('schedule'));
  await click(visibleButton('登录', tabPage('schedule')));
  await wait("document.querySelector('#login-user') && !document.querySelector('#login-user').disabled");
  await check('错密码：应用内提示，停在表单', async () => {
    await fill('#login-user', 'simstu');
    await fill('#login-pw', 'wrong-password');
    await click(submit);
    await wait(banner);
    const text = await evaluate(banner);
    assert.match(text, /密码|账号/);
    await screenshot('fail-0-wrong-password');
    return text.replace(/\s+/g, ' ');
  });
  await check('错微信验证码：应用内提示，改对后登录成功', async () => {
    await fill('#login-pw', 'Sim-Passw0rd!');
    await click(submit);
    await wait("document.querySelector('#login-code:not(:disabled)')");
    await fill('#login-code', '000000');
    await click(submit);
    await wait(banner);
    const text = await evaluate(banner);
    await screenshot('fail-1-wrong-code');
    const { code } = await control('wechat-code?username=simstu');
    await wait("document.querySelector('#login-code:not(:disabled)')");
    await fill('#login-code', code);
    await click(submit);
    await wait(`${state}.session.jwxt === 'ok' && !document.querySelector('form.login')`);
    await wait(synced, 60000);
    return text.replace(/\s+/g, ' ');
  });
  const seenLater = stopFocus();
  const startsLater = foreignStarts();
  await check('会话过期、重新登录、登录失败全程也没有离开应用', () => {
    assert.deepEqual(Object.keys(seenLater).filter(owner => owner !== pkg), [], JSON.stringify(seenLater));
    assert.deepEqual(startsLater, []);
    return JSON.stringify(seenLater);
  });

  // 5. 主要页面截图：浅色、深色各一组（跟随系统外观）
  await wait("!document.querySelector('.toast')", 15000).catch(() => {});
  for (const scheme of ['light', 'dark']) {
    adb('shell', 'cmd', 'uimode', 'night', scheme === 'dark' ? 'yes' : 'no');
    await check(`界面跟随系统${scheme === 'dark' ? '深色' : '浅色'}外观`, () => wait(`document.documentElement.dataset.theme === '${scheme}'`, 8000));
    await sleep(600);
    for (const id of ['schedule', 'grades', 'exams', 'academic', 'rooms', 'notices', 'more']) {
      if (id === 'exams' || id === 'academic') {
        await click(nav('more'));
        await wait(tabPage('more'));
        await click(exactButton(id === 'exams' ? '考试' : '学业', tabPage('more')));
      } else await click(nav(id));
      await wait(tabPage(id));
      await evaluate(`${tabPage(id)}.closest('.tabview').scrollTop = 0`);
      await frame();
      await screenshot(`${scheme}-${id}`);
    }
  }
  adb('shell', 'cmd', 'uimode', 'night', 'no');
  await check('WebView 里没有未捕获的脚本异常', () => { assert.deepEqual(browser.errors, []); });
} catch (error) {
  fail('验收脚本中断', error);
  console.error(error);
  try { await screenshot('aborted'); } catch { /* 设备不可用 */ }
} finally {
  clearInterval(focus.timer);
  browser?.close();
  sim.kill();
}
writeFileSync(join(output, 'inapp-login.json'), JSON.stringify(results, null, 2) + '\n');
console.log(`${results.filter(r => r.ok).length}/${results.length} 项通过`);
