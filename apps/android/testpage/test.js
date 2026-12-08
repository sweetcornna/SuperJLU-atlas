'use strict';
const output = document.querySelector('#results');
const status = document.querySelector('#status');
const tests = [];
const portReady = new Promise(resolve => addEventListener('message', event => {
  if (event.data === 'superjlu:port' && event.ports.length === 1 && event.source === null) resolve(event.ports[0]);
}));
const pending = new Map(), listeners = [];
let id = 0;
let call;
const frameMessages = [];
addEventListener('message', event => {
  if (event.data?.probe === 'frame') frameMessages.push({origin: event.origin, state: event.data.state});
});
for (const opaque of [false, true]) {
  const frame = document.createElement('iframe');
  if (opaque) frame.sandbox = 'allow-scripts';
  frame.src = 'frame-probe.html';
  frame.hidden = true;
  document.body.append(frame);
}
const externalFrame = 'http://127.0.0.1:18766/foreign-frame';
const blockedFrame = new Promise(resolve => {
  document.addEventListener('securitypolicyviolation', event => {
    if (event.violatedDirective === 'frame-src' && event.blockedURI.startsWith('http://127.0.0.1:18766')) resolve(true);
  });
});
const foreign = document.createElement('iframe');
foreign.src = externalFrame;
foreign.hidden = true;
document.body.append(foreign);
function log(text) {
  output.append(text + '\n');
  console.log('SJLU_TEST ' + text);
}
function expect(value, message = 'Unexpected result') {
  if (!value) throw new Error(message);
}
async function denied(operation, code, ...args) {
  try {
    await call(operation, ...args);
  } catch (error) {
    expect(error.code === code, JSON.stringify(error));
    return;
  }
  throw new Error('Expected ' + code);
}
function test(name, run) {
  tests.push([name, run]);
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const endpoint = 'http://127.0.0.1:18766';
function request(path, extra = {}) {
  return call('http.request', {method: 'GET', url: endpoint + path, headers: [], timeoutMs: 3000, ...extra});
}
const expires = () => new Date(Date.now() + 24 * 3600000).toISOString();
function snapshot() {
  const now = Date.now();
  const session = (start, end, title, place) => ({
    start: new Date(start).toISOString(), end: new Date(end).toISOString(),
    title, place, color: '#AD583C', week: 15, periods: [1, 2],
  });
  return {
    v: 2, timezone: 'Asia/Shanghai', generatedAt: new Date(now).toISOString(), termStart: null,
    sessions: [
      session(now + 240_000, now + 480_000, '高等数学（测试）', 'A101'),
      session(now + 480_000, now + 720_000, '大学英语（测试）', 'B202'),
    ],
    exams: [], strings: {}, theme: {light: {}, dark: {}},
  };
}
let sample;
test('info + secure context', async () => {
  const info = await call('info');
  expect(isSecureContext && info.platform === 'android' && info.debug && navigator.userAgent.includes('SuperJLU-Android'));
  expect(['widgets','notifications','schedule-notifications','file-save','file-pick','share','haptics']
    .every(c => info.capabilities.includes(c)));
  expect(info.safeArea.top >= 0 && ['light', 'dark'].includes(info.colorScheme));
});
test('sandboxed HTML stays on the local page', async () => {
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-same-origin');
  const loaded = new Promise(resolve => frame.addEventListener('load', resolve, {once: true}));
  frame.srcdoc = '<p>本地通知示例</p>';
  frame.hidden = true;
  document.body.append(frame);
  await loaded;
  try {
    expect(frame.contentDocument.body.textContent === '本地通知示例');
  } finally {
    frame.remove();
  }
});
test('R3A-12 only the entry main frame receives the host port', async () => {
  expect(await call('info').then(info => info.platform) === 'android');
  await pause(100);
  expect(frameMessages.some(event => event.origin === location.origin && event.state === 'armed'),
    JSON.stringify(frameMessages));
  expect(frameMessages.some(event => event.origin === 'null' && event.state === 'armed'),
    JSON.stringify(frameMessages));
  expect(await Promise.race([blockedFrame, pause(500).then(() => false)]), 'Foreign document was not blocked');
  expect(!frameMessages.some(event => event.state === 'port'), JSON.stringify(frameMessages));
  const frame = document.createElement('iframe');
  const blob = URL.createObjectURL(new Blob(['<p data-blob-probe>Blob</p>'], {type: 'text/html'}));
  const loaded = new Promise(resolve => frame.addEventListener('load', resolve, {once: true}));
  frame.src = blob;
  frame.hidden = true;
  document.body.append(frame);
  try {
    await Promise.race([loaded, pause(500)]);
    expect(!frame.contentDocument?.querySelector('[data-blob-probe]'), 'Blob document was not blocked');
  } finally {
    frame.remove();
    URL.revokeObjectURL(blob);
  }
});
test('ui.ready + ui.setChrome + ui.haptic', async () => {
  expect(listeners.length === 0, 'Host events arrived before ui.ready');
  await call('ui.ready');
  await call('ui.setChrome', {colorScheme: 'light', background: '#FAF9F5', statusBar: 'dark'});
  await call('ui.haptic', 'selection');
});
test('store.get/set/list/delete', async () => {
  const disk = {hello: '高等数学', nested: [false, null, 3]};
  await call('store.set', 'bridge-test', disk);
  expect(JSON.stringify(await call('store.get', 'bridge-test')) === JSON.stringify(disk));
  expect((await call('store.list')).includes('bridge-test'));
  await call('store.delete', 'bridge-test');
  expect(await call('store.get', 'bridge-test') === null);
  await denied('store.get', 'denied', '../outside');
});
test('prefs.get/set', async () => {
  await call('prefs.set', 'bridge-test', ['system', true]);
  expect(JSON.stringify(await call('prefs.get', 'bridge-test')) === '["system",true]');
});
test('image.decodeGray', async () => {
  // One pixel, opaque red.
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ff0000';
  ctx.fillRect(0, 0, 1, 1);
  const value = await call('image.decodeGray', canvas.toDataURL().split(',')[1]);
  expect(value.width === 1 && value.height === 1 && atob(value.pixels).charCodeAt(0) === 76);
});
test('image.decodeGray rgb-lt-50 at each channel boundary', async () => {
  const canvas = document.createElement('canvas');
  canvas.width = 5;
  canvas.height = 1;
  const ctx = canvas.getContext('2d');
  ['#313131', '#323131', '#313231', '#313132', '#0000ff'].forEach((color, x) => {
    ctx.fillStyle = color;
    ctx.fillRect(x, 0, 1, 1);
  });
  const value = await call('image.decodeGray', canvas.toDataURL().split(',')[1], {mask: 'rgb-lt-50'});
  expect(value.width === 5 && value.height === 1 && [...atob(value.pixels)].map(c => c.charCodeAt(0)).join() === '0,255,255,255,255');
});
test('clipboard.write/read/clear and expiry', async () => {
  await call('clipboard.write', '仅测试', {sensitive: true, expireSeconds: 0.25});
  expect(await call('clipboard.read') === '仅测试');
  await pause(500);
  expect(await call('clipboard.read') === '');
  await call('clipboard.write', '测试');
  await call('clipboard.clear');
  expect(await call('clipboard.read') === '');
});
test('http.request repeat-order, cookie, redirect, POST, HEAD and allowlist', async () => {
  const first = await request('/redirect');
  expect(first.status === 302 && first.url === endpoint + '/redirect');
  const checked = first.headers.filter(([key]) => key === 'x-order' || key === 'set-cookie');
  expect(JSON.stringify(checked) === JSON.stringify([
    ['x-order', '1'], ['set-cookie', 'a=1; Path=/'], ['x-order','2'], ['set-cookie','b=2; Path=/'],
  ]), JSON.stringify(first.headers));
  expect(atob((await request('/cookie')).body) === '');
  expect(atob((await request('/cookie', {headers: [['Cookie', 'a=forwarded']]})).body) === 'a=forwarded');
  const echoed = await request('/echo', {method: 'POST', body: btoa('local')});
  expect(echoed.status === 200 && atob(echoed.body) === 'local');
  expect((await request('/head', {method: 'HEAD'})).body === '');
  await denied('http.request', 'denied', {method: 'GET', url: 'https://blocked.invalid/', headers: [], timeoutMs: 500});
  await denied('http.request', 'denied', {method: 'GET', url: 'http://127.0.0.1:18765/', headers: [], timeoutMs: 500});
});
test('http.request concurrent + overall timeout', async () => {
  const slow = request('/slow', {timeoutMs: 300}).then(() => 'unexpected', e => e.code);
  const fast = await request('/echo');
  expect(fast.status === 200);
  expect(await slow === 'timeout');
});
test('R3A-8 overall timeout closes a stalled response body', async () => {
  const token = Date.now();
  await denied('http.request', 'timeout', {method: 'GET', url: endpoint + '/stall/' + token,
    headers: [], timeoutMs: 400});
  let close;
  for (let i = 0; i < 20; i++) {
    close = atob((await request('/closure/' + token)).body);
    if (close !== 'waiting' && close !== 'body') break;
    await pause(5);
  }
  expect(Number(close) < 500, 'server socket closed at ' + close + ' ms');
  log('R3A-8 server socket closed at ' + close + ' ms');
});
test('http.request rejects oversized decoded bodies and accepts the boundary', async () => {
  for (const path of ['/limit', '/gzip-limit']) {
    await denied('http.request', 'io', {method: 'GET', url: endpoint + path, headers: [], timeoutMs: 3000, maxBytes: 4095});
    expect(atob((await request(path, {maxBytes: 4096})).body) === 'a'.repeat(4096));
  }
  await denied('http.request', 'io', {method: 'GET', url: endpoint + '/default-limit', headers: [], timeoutMs: 3000});
});
test('on network/resume/deepLink + unsupported methods', async () => {
  expect(listeners.some(e => e.type === 'network') && listeners.some(e => e.type === 'resume'));
  expect(listeners.some(e => e.type === 'deepLink' && e.url === 'superjlu://tab/schedule'));
  await denied('legacy.list', 'unsupported');
  await denied('legacy.read', 'unsupported', 'session.enc');
  await denied('ui.setBadge', 'unsupported', 1);
});
test('widget.publish + rejects unknown version', async () => {
  sample = snapshot();
  await call('widget.publish', sample);
  await denied('widget.publish', 'denied', {...sample, v: 3, sessions: []});
});
test('notify.permission + notify.schedule + notify.show', async () => {
  status.textContent = '系统弹出通知时请选择允许';
  log('ACTION notification');
  expect(await call('notify.permission', true) === 'granted');
  expect(await call('notify.permission') === 'granted');
  await call('notify.schedule', [{id: 'test-later', at: expires(), title: '测试提醒', body: '本机测试', deepLink: 'superjlu://tab/schedule'}]);
  await call('notify.schedule', []);
  await call('notify.show', {id: 'test-now', title: 'SuperJLU 自测', body: '这条通知来自本机测试'});
});
test('file.save', async () => {
  status.textContent = '在系统文件选择器中保存 sjlu-bridge-proof.txt';
  log('ACTION save');
  expect(await call('file.save', {name: 'sjlu-bridge-proof.txt', mime: 'text/plain', data: btoa('SuperJLU fake fixture\n')}) === 'saved');
});
test('file.pick', async () => {
  status.textContent = '在系统文件选择器中选择刚保存的文件';
  log('ACTION pick');
  const file = await call('file.pick', {accept: ['.txt'], maxBytes: 64});
  expect(file && file.name.startsWith('sjlu-bridge-proof') && atob(file.data) === 'SuperJLU fake fixture\n');
});
test('open.url', async () => {
  status.textContent = '浏览器打开本机页面后，请返回应用';
  log('ACTION external');
  await denied('open.url', 'denied', 'file:///sdcard/');
  await call('open.url', endpoint + '/external', {preferInApp: true});
  const count = listeners.filter(e => e.type === 'resume').length;
  while (listeners.filter(e => e.type === 'resume').length <= count) await pause(100);
});
test('back.handled', async () => {
  status.textContent = '请按系统返回键';
  log('ACTION back');
  while (!listeners.some(e => e.type === 'back')) await pause(100);
  await call('back.handled', true);
});

portReady.then(async port => {
  port.onmessage = ({data}) => {
    const envelope = JSON.parse(data);
    if (envelope.event) {
      listeners.push(envelope.event);
      return;
    }
    const reply = pending.get(envelope.id);
    pending.delete(envelope.id);
    if (envelope.ok) reply.resolve(envelope.result);
    else reply.reject(envelope.error);
  };
  call = (op, ...args) => new Promise((resolve, reject) => {
    const requestId = id++;
    pending.set(requestId, {resolve, reject});
    port.postMessage(JSON.stringify({id: requestId, op, args}));
  });
  let failures = 0;
  for (const [name, run] of tests) {
    try {
      await run();
      log('PASS ' + name);
    } catch (error) {
      failures++;
      log('FAIL ' + name + ' ' + (error.message || JSON.stringify(error)));
    }
  }
  status.textContent = failures ? '自测失败 ' + failures + ' 项' : '全部通过';
  log('DONE ' + (tests.length - failures) + '/' + tests.length);
});
