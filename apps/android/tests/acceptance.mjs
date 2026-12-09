// UI and performance acceptance on the real Android debug shell.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const output = process.argv[2];
assert.ok(output, '用法：node apps/android/tests/acceptance.mjs <验收目录>');
const simPort = 18779;
const devtools = 18780;
const pkg = 'io.github.sweetcornna.superjlu';
const adbPath = join(process.env.ANDROID_HOME, 'platform-tools', 'adb');
const adb = (...args) => execFileSync(adbPath, ['-s', 'emulator-5554', ...args], { encoding: 'utf8' });
const shots = join(output, 'shots');
mkdirSync(shots, { recursive: true });

const pages = {
  schedule: '课表', grades: '成绩', exams: '考试', academic: '学业',
  rooms: '教室', notices: '通知', more: '更多',
};
const modules = ['schedule', 'grades', 'exams', 'calendar', 'periods', 'officialGpa', 'completion', 'plan', 'adjustments', 'notices'];
const button = (label, scope = 'document') => `[...${scope}.querySelectorAll('button')].find(
  b => b.getClientRects().length && (b.textContent.trim() === ${JSON.stringify(label)} ||
  b.querySelector('.row-title')?.textContent.trim() === ${JSON.stringify(label)}))`;
const selected = id => `document.querySelector('section.tabview[data-tab="${id}"]:not([hidden]):not([aria-busy]) .stack-page[data-depth="0"]:not([hidden])')`;
const nav = id => `document.querySelector('nav[aria-label="主导航"] button[data-tab="${id}"]')`;

async function control(path, init) {
  const result = await fetch(`http://127.0.0.1:${simPort}/__sim/${path}`, init);
  assert.ok(result.ok, `${path}: ${result.status}`);
  return result.json();
}

async function openPage() {
  const attempts = performance.now() + 12000;
  while (performance.now() < attempts) {
    const response = await fetch(`http://127.0.0.1:${devtools}/json/list`).catch(() => null);
    const target = response?.ok && (await response.json()).find(({ url }) =>
      url === `https://appassets.superjlu.invalid/?androidSimulatorPort=${simPort}`);
    if (target) return target;
    await new Promise(resolve => setTimeout(resolve, 80));
  }
  throw new Error('未找到 Android WebView');
}

async function attach(target) {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  const pending = new Map();
  const errors = [], resources = new Set();
  let sequence = 0;
  socket.addEventListener('message', ({ data }) => {
    const { id, error, method, params, result } = JSON.parse(data);
    if (id) {
      const { resolve, reject } = pending.get(id);
      pending.delete(id);
      if (error) reject(new Error(JSON.stringify(error)));
      else resolve(result);
    } else if (method === 'Runtime.exceptionThrown') {
      errors.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
    } else if (method === 'Runtime.consoleAPICalled' && ['error', 'assert'].includes(params.type)) {
      errors.push(params.args.map(a => a.value ?? a.description).join(' '));
    } else if (method === 'Log.entryAdded' && params.entry.level === 'error') {
      errors.push(params.entry.text);
    } else if (method === 'Network.requestWillBeSent') {
      resources.add(params.request.url);
    }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  async function evaluate(expression) {
    const { result, exceptionDetails } = await send('Runtime.evaluate', {
      expression, awaitPromise: true, returnByValue: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }
  const wait = expression => evaluate(`new Promise((resolve, reject) => {
    const deadline = performance.now() + 15000;
    function poll() {
      const value = (${expression});
      if (value) return resolve(true);
      if (performance.now() > deadline) return reject(Error(${JSON.stringify(expression)} + '\\n' +
        (document.querySelector('form.login')?.innerText ?? document.querySelector('main')?.innerText?.slice(0, 300))));
      requestAnimationFrame(poll);
    }
    poll();
  })`);
  const click = async expression => {
    await wait(expression);
    await evaluate(`(() => { const b = (${expression}); if (b.disabled) throw Error('按钮已禁用'); b.click(); })()`);
  };
  const fill = (selector, value) => evaluate(`(() => {
    const field = document.querySelector(${JSON.stringify(selector)});
    field.value = ${JSON.stringify(value)};
    field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const frame = () => evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))');
  async function page(id) {
    if (id === 'academic' || id === 'exams') {
      await click(nav('more'));
      await wait(selected('more'));
      await click(button(pages[id], selected('more')));
    } else await click(nav(id));
    await wait(selected(id));
    await frame();
    const text = await evaluate(`${selected(id)}.innerText.slice(0, 280)`);
    assert.ok(text && !text.includes('页面加载失败'), `${id}: ${text}`);
    if (id !== 'schedule') assert.ok(text.includes(pages[id]), `${id}: ${text}`);
  }
  const screenshot = filename => writeFileSync(join(shots, filename),
    execFileSync(adbPath, ['-s', 'emulator-5554', 'exec-out', 'screencap', '-p']));
  await Promise.all(['Runtime', 'Log', 'Network'].map(domain => send(`${domain}.enable`)));
  return { evaluate, wait, click, fill, page, screenshot, errors, resources, close: () => socket.close() };
}

adb('reverse', `tcp:${simPort}`, `tcp:${simPort}`);
const samples = [];
for (let run = 1; run <= 5; run++) {
  adb('shell', 'am', 'force-stop', pkg);
  adb('shell', 'am', 'start', '-W', '-n', `${pkg}/.MainActivity`, '--ei', 'superjlu.simulatorPort', String(simPort));
  const pid = adb('shell', 'pidof', pkg).trim();
  adb('forward', `tcp:${devtools}`, `localabstract:webview_devtools_remote_${pid}`);
  const browser = await attach(await openPage());
  const { evaluate, wait, click, fill, page, screenshot } = browser;
  const state = '__androidE2E.app.state.get()';
  const submit = "document.querySelector('form.login button[type=submit]')";
  try {
    await wait("document.documentElement.hasAttribute('data-ready')");
    assert.equal(await evaluate("document.documentElement.dataset.platform + ':' + ('__mockHost' in window)"), 'android:false');
    const startup = adb('logcat', '-d', `--pid=${pid}`, '-s', 'SuperJLUStartup');
    const coldMs = Number(startup.match(/ui.ready process_ms=(\d+)/)?.[1]);
    assert.ok(coldMs > 0, startup);
    const account = await evaluate(`${state}.account?.username ?? null`);
    if (account) {
      assert.equal(account, 'simstu');
      await page('more');
      // 退出登录在“账号”子页里：先点更多页顶部的账号行
      await click(`${selected('more')}?.querySelector('.account-card .account-row')`);
      const accountPage = "document.querySelector('section.tabview[data-tab=\"more\"] .stack-page.pushed:not([hidden]):not([inert])')";
      await wait(accountPage);
      await click(button('退出登录', accountPage));
      await click(button('退出登录', "document.querySelector('[role=dialog]')"));
      await wait(`!${state}.account && !document.querySelector('[role=dialog]')`);
    }
    await page('schedule');
    await control('reset?state=1', { method: 'POST' });
    await click(button('登录并同步', selected('schedule')));
    await wait("document.querySelector('#login-user') && !document.querySelector('#login-user').disabled");
    await fill('#login-user', 'simstu');
    await fill('#login-pw', 'Sim-Passw0rd!');
    const loginBegin = await evaluate('performance.now()');
    await click(submit);
    await wait("document.querySelector('#login-code:not(:disabled)')");
    const { code } = await control('wechat-code?username=simstu');
    assert.match(code, /^\d{6}$/);
    await fill('#login-code', code);
    // Observe the UI and state produced by its handlers. Start and finish time use the WebView clock.
    await evaluate(`(() => {
      const times = window.acceptanceTimes = {};
      const read = () => {
        const st = ${state};
        if (!times.login && st.session.jwxt === 'ok' && !document.querySelector('form.login')) times.login = performance.now();
        if (!times.syncStart && Object.values(st.sync).some(s => s.status === 'running')) times.syncStart = performance.now();
        if (times.syncStart && ${JSON.stringify(modules)}.every(m => st.sync[m]?.status === 'ok')) times.syncEnd = performance.now();
        else requestAnimationFrame(read);
      };
      requestAnimationFrame(read);
    })()`);
    await click(submit);
    await wait('window.acceptanceTimes.login && window.acceptanceTimes.syncEnd');
    const times = await evaluate('window.acceptanceTimes');
    const sync = await evaluate(`Object.fromEntries(Object.entries(${state}.sync).map(([m,s])=>[m,s.status]))`);
    assert.deepEqual(sync, Object.fromEntries(modules.map(m => [m, 'ok'])));
    const stats = await control('stats');
    assert.ok(stats.byPath['GET cas.jlu.edu.cn/tpass/code'] >= 1, '未请求图形码');
    assert.ok(stats.byPath['GET cas.jlu.edu.cn/tpass/recheckcode'] >= 1, '未校验图形码');
    const data = await evaluate(`(() => { const s = ${state}; return {
      schedule: s.slots.length, grades: s.grades.length, exams: s.exams.length, notices: s.notices.length,
    }; })()`);
    assert.ok(Object.values(data).every(n => n > 0), JSON.stringify(data));

    await page('more');
    const theme = label => button(label, "document.querySelector('[role=radiogroup][aria-label=外观]')");
    await click(theme('浅色'));
    await wait("document.documentElement.dataset.theme === 'light'");
    await page('schedule');
    const tourBegin = await evaluate('performance.now()');
    const keys = Object.keys(pages);
    for (const id of [...keys.slice(1), ...keys.slice(0, -1).reverse()]) await page(id);
    const tourMs = Math.round(await evaluate('performance.now()') - tourBegin);
    if (run === 1) {
      await wait("!document.querySelector('.toast')");
      for (const [scheme, label] of [['light', '浅色'], ['dark', '深色']]) {
        await page('more');
        await click(theme(label));
        await wait(`document.documentElement.dataset.theme === '${scheme}'`);
        for (const id of keys) {
          await page(id);
          await evaluate(`${selected(id)}.closest('.tabview').scrollTop = 0`);
          await evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))');
          screenshot(`${scheme}-${id}.png`);
        }
      }
    }
    const recorded = await evaluate("performance.getEntriesByType('resource').map(entry => entry.name)");
    const resources = new Set([...browser.resources, ...recorded]);
    const external = [...resources].filter(url =>
      !/^(https:\/\/appassets\.superjlu\.invalid\/|data:|blob:|about:)/.test(url));
    assert.deepEqual(external, [], 'WebView 请求了外部地址');
    assert.deepEqual(browser.errors, [], 'WebView 控制台错误');
    const sample = {
      coldMs, loginMs: Math.round(times.login - loginBegin), syncMs: Math.round(times.syncEnd - times.syncStart),
      tourMs, data, requests: stats.requests, browserResources: resources.size,
      consoleErrors: browser.errors.length, externalRequests: external.length,
    };
    samples.push(sample);
    console.log(JSON.stringify({ run, ...sample }));
    writeFileSync(join(output, 'ui-metrics.json'), JSON.stringify(samples, null, 2) + '\n');
  } finally {
    browser.close();
  }
}
