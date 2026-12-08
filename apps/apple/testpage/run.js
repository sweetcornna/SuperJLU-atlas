import {png, snapshot} from './fixture.js';

let id = 0;
let total = 0;
let passed = 0;
let info;
let permission;
const results = document.querySelector('#results');
const summary = document.querySelector('#summary');
const events = [];
const subscribe = listener => {
  const proxy = event => listener(event.detail);
  window.addEventListener('superjlu:host-event', proxy);
  return () => window.removeEventListener('superjlu:host-event', proxy);
};
const unsubscribe = subscribe(event => events.push(event));

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function call(op, ...args) {
  const request = {id: ++id, op, args};
  const reply = await window.webkit.messageHandlers.superjlu.postMessage(request);
  assert(reply.id === request.id && typeof reply.ok === 'boolean', '信封不匹配');
  if (!reply.ok) throw Object.assign(new Error(reply.error.message), reply.error);
  return reply.result;
}

async function rejects(code, op, ...args) {
  try { await call(op, ...args); }
  catch (error) { assert(error.code === code, `预期 ${code}，得到 ${error.code} · ${error.message}`); return; }
  throw new Error(`预期 ${code}`);
}

async function check(name, task) {
  total++;
  const item = document.createElement('li');
  try {
    await task();
    passed++;
    item.className = 'pass';
    item.textContent = `✓ ${name}`;
  } catch (error) {
    item.className = 'fail';
    item.textContent = `✗ ${name} · ${error.message}`;
  }
  results.append(item);
}

await check('ES 模块与 WebCrypto', async () => {
  assert(isSecureContext && crypto.subtle, '缺少安全上下文');
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array([1, 2, 3]));
  assert(digest.byteLength === 32, 'WebCrypto 摘要错误');
});
await check('ui.ready', () => call('ui.ready'));
await check('info', async () => {
  info = await call('info');
  assert(info.debug && ['ios', 'macos'].includes(info.platform), '平台信息不符');
  assert(typeof info.safeArea.top === 'number', '缺少安全区');
});
await check('on / unsubscribe', async () => {
  if (!events.length) {
    await new Promise((resolve, reject) => {
      const stop = subscribe(() => { clearTimeout(timer); stop(); resolve(); });
      const timer = setTimeout(() => { stop(); reject(new Error('未收到原生事件')); }, 2500);
    });
  }
  unsubscribe();
});
await check('http.request', async () => {
  await rejects('denied', 'http.request', {method: 'GET', url: 'https://example.invalid/', headers: [], timeoutMs: 1000});
  const base = 'http://127.0.0.1:18091';
  const request = path => call('http.request', {method: 'GET', url: base + path, headers: [], timeoutMs: 3000});
  const first = await request('/redirect');
  assert(first.status === 302 && first.url === base + '/redirect', '重定向未保留');
  assert(first.headers.filter(([name]) => name === 'set-cookie').length === 2, '重复响应头丢失');
  const next = await request('/echo');
  assert(atob(next.body) === 'clean', '宿主保存了 Cookie');
});
await check('store.set', () => call('store.set', 'testpage', {title: '模拟课程'}));
await check('store.get', async () => assert((await call('store.get', 'testpage')).title === '模拟课程', '加密写入未读回'));
await check('store.list', async () => assert((await call('store.list')).includes('testpage'), '条目缺失'));
await check('store.delete', async () => {
  await call('store.delete', 'testpage');
  assert(await call('store.get', 'testpage') === null, '条目仍存在');
});
await check('prefs.set', () => call('prefs.set', 'testpage', 'warm'));
await check('prefs.get', async () => assert(await call('prefs.get', 'testpage') === 'warm', '偏好不符'));
await check('legacy.list', async () => {
  if (info.platform === 'ios') return rejects('unsupported', 'legacy.list');
  assert(Array.isArray(await call('legacy.list')), '相对路径列表缺失');
});
await check('legacy.read', async () => {
  if (info.platform === 'ios') return rejects('unsupported', 'legacy.read', 'fixture.json');
  await rejects('denied', 'legacy.read', '../fixture.json');
  assert(await call('legacy.read', 'superjlu-apple-nonexistent-fixture') === null, '不存在路径应返回 null');
});
await check('image.decodeGray', async () => {
  const image = await call('image.decodeGray', png);
  assert(image.width === 2 && image.height === 2 && image.pixels === 'AAD//w==', '灰度像素不符');
});
await check('open.url', () => rejects('denied', 'open.url', 'javascript:void(0)'));
summary.textContent = '请取消保存或分享窗口';
await check('file.save', async () => {
  const response = await call('file.save', {name: 'superjlu-fixture.txt', mime: 'text/plain', data: 'dGVzdA=='});
  assert(['cancelled', 'shared', 'saved'].includes(response), '文件操作返回不符');
});
summary.textContent = '请选择文本文件，或取消选择';
await check('file.pick', async () => {
  const response = await call('file.pick', {accept: ['.txt'], maxBytes: 5000});
  assert(response === null || typeof response.data === 'string', '选中文件返回不符');
});
await check('clipboard.write', () => call('clipboard.write', 'bridge-check', {sensitive: true, expireSeconds: 30}));
await check('clipboard.read', async () => assert(await call('clipboard.read') === 'bridge-check', '剪贴板回读不符'));
await check('clipboard.clear', async () => {
  await call('clipboard.clear');
  assert(await call('clipboard.read') === '', '剪贴板仍有内容');
});
await check('notify.permission', async () => {
  permission = await call('notify.permission', false);
  assert(['default', 'granted', 'denied'].includes(permission), '权限状态不符');
});
await check('notify.schedule', () => call('notify.schedule', []));
await check('notify.show', async () => {
  const notice = {id: 'bridge-test', title: 'SuperJLU 自测', body: '本地合成数据'};
  if (permission === 'granted') await call('notify.show', notice);
  else await rejects('denied', 'notify.show', notice);
});
await check('widget.publish', async () => {
  if (info.platform === 'ios') {
    assert(info.capabilities.includes('widgets'), '缺少 Widget 能力');
    const large = {...snapshot, strings: {...snapshot.strings, fixture: '模拟课程'.repeat(3000)}};
    await call('widget.publish', large);
  }
  await call('widget.publish', snapshot);
  await rejects('denied', 'widget.publish', {...snapshot, v: 99});
});
await check('ui.setChrome', () => call('ui.setChrome', {colorScheme: info.colorScheme,
  background: info.colorScheme === 'dark' ? '#262624' : '#FAF9F5', statusBar: info.colorScheme === 'dark' ? 'light' : 'dark'}));
await check('ui.haptic', () => info.platform === 'ios' ? call('ui.haptic', 'light') : rejects('unsupported', 'ui.haptic', 'light'));
await check('ui.setBadge', async () => {
  try { await call('ui.setBadge', 0); }
  catch (error) { assert(info.platform === 'ios' && error.code === 'denied', error.message); }
});
await check('back.handled', () => rejects('unsupported', 'back.handled', true));

summary.textContent = `${passed}/${total} 通过`;
document.title = `Bridge complete: ${passed}/${total} ${info?.platform || 'unknown'}`;
