// Run against the debug WebView forwarded with adb, with packages/sim running on the host.
import assert from 'node:assert/strict';

const [devtools = 'http://127.0.0.1:18768', simulator = 'http://127.0.0.1:18767'] = process.argv.slice(2);
const targets = await (await fetch(`${devtools}/json/list`)).json();
const page = targets.find(target => target.url.startsWith('https://appassets.superjlu.invalid/?androidSimulatorPort='));
assert.ok(page, '启动 debug App 并显式传入 superjlu.simulatorPort');
const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve, { once: true });
  socket.addEventListener('error', reject, { once: true });
});

let nextId = 0;
function evaluate(source) {
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    const receive = ({ data }) => {
      const message = JSON.parse(data);
      if (message.id !== id) return;
      socket.removeEventListener('message', receive);
      const error = message.error ?? message.result.exceptionDetails;
      if (error) reject(new Error(error.exception?.description ?? JSON.stringify(error)));
      else resolve(message.result.result.value);
    };
    socket.addEventListener('message', receive);
    socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: source, awaitPromise: true, returnByValue: true } }));
  });
}

const step = (method, ...args) => evaluate(`__androidE2E.app.auth.${method}(...${JSON.stringify(args)})`);
const control = async (path, init) => {
  const response = await fetch(`${simulator}/__sim/${path}`, init);
  assert.ok(response.ok, `${path}: ${response.status}`);
  return response.json();
};

try {
  assert.equal(await evaluate(`document.documentElement.dataset.platform`), 'android');
  assert.equal(await evaluate(`document.documentElement.hasAttribute('data-ready') && !('__mockHost' in window)`), true);
  await step('logout');
  await control('reset?state=1', { method: 'POST' });

  const begin = performance.now();
  const password = await step('start', 'simstu', 'Sim-Passw0rd!', false);
  assert.equal(password.step, 'need-second-factor', JSON.stringify(password));
  const sent = await step('sendCode');
  assert.equal(sent.step, 'code-sent', JSON.stringify(sent));
  const { code } = await control('wechat-code?username=simstu');
  const authenticated = await step('verify', code);
  assert.equal(authenticated.step, 'success', JSON.stringify(authenticated));
  const loginMs = performance.now() - begin;

  const startedSync = performance.now();
  const sync = await evaluate(`__androidE2E.app.sync.all({force:true})`);
  const syncMs = performance.now() - startedSync;
  assert.deepEqual(Object.fromEntries(Object.entries(sync).map(([name, item]) => [name, item.status])), {
    schedule: 'ok', grades: 'ok', exams: 'ok', calendar: 'ok', periods: 'ok',
    officialGpa: 'ok', completion: 'ok', plan: 'ok', adjustments: 'ok', notices: 'ok',
  }, JSON.stringify(sync));

  const observed = await evaluate(`(async () => {
    const {app, host} = __androidE2E;
    const permission = await host.notify.permission();
    if (permission !== 'granted') throw Error('请先在模拟器上允许通知');
    await app.settings.set('classReminderMinutes', 10);
    await app.widgets.publish();
    await new Promise(requestAnimationFrame);
    const {slots, grades, exams} = app.state.get();
    const shown = slots.find(slot => document.querySelector('#main').innerText.includes(slot.name));
    return {slots: slots.length, grades: grades.length, exams: exams.length, course: shown?.name};
  })()`);
  assert.ok(observed.course, JSON.stringify(observed));
  const stats = await control('stats');
  assert.ok(stats.byPath['GET cas.jlu.edu.cn/tpass/code'] >= 1, '未请求图形码');
  assert.ok(stats.byPath['GET cas.jlu.edu.cn/tpass/recheckcode'] >= 1, '未校验图形码');

  const frameLink = await evaluate(`(async () => {
    const {host} = __androidE2E;
    const frame = document.createElement('iframe');
    frame.sandbox = 'allow-same-origin';
    frame.srcdoc = '<a href="https://outside.invalid/">外链</a>';
    const loaded = new Promise(resolve => frame.addEventListener('load', resolve, {once: true}));
    const original = host.open.url;
    let opened;
    host.open.url = async url => { opened = url; };
    try {
      document.body.append(frame);
      await loaded;
      frame.contentDocument.querySelector('a').click();
      return {opened, frame: frame.contentDocument.URL};
    } finally {
      host.open.url = original;
      frame.remove();
    }
  })()`);
  assert.deepEqual(frameLink, { opened: 'https://outside.invalid/', frame: 'about:srcdoc' });
  console.log(JSON.stringify({ loginMs: Math.round(loginMs), syncMs: Math.round(syncMs), ...observed,
    modules: Object.keys(sync).length, requests: stats.total ?? stats.requests, frameLink: 'ok' }, null, 2));
} finally {
  socket.close();
}
