const channel = chrome.webview;
const pending = new Map();
const events = [];
const results = [];
let nextId = 0;
channel.addEventListener('message', ({ data }) => {
  if (data.before) events.push(data.before);
  if (data.event) {
    events.push(data.event);
    return;
  }
  const request = pending.get(data.id);
  if (!request) return;
  pending.delete(data.id);
  if (data.ok) request.resolve(data.result);
  else request.reject(data.error);
});
function call(op, ...args) {
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    channel.postMessage({ id, op, args });
  });
}
function check(condition, message) {
  if (!condition) throw new Error(message);
}
async function errorCode(code, op, ...args) {
  try {
    await call(op, ...args);
  } catch (error) {
    check(error?.code === code, `${op} 应返回 ${code}，实际为 ${error?.code}`);
    return;
  }
  throw new Error(`${op} 应返回 ${code}`);
}
async function test(name, action) {
  let ok = true;
  let detail = '';
  try {
    await action();
  } catch (error) {
    ok = false;
    detail = String(error?.message ?? error);
  }
  const entry = document.createElement('li');
  entry.textContent = ok ? name : `${name} — ${detail}`;
  entry.dataset.result = ok ? 'passed' : 'failed';
  document.getElementById('results').append(entry);
  results.push({ name, ok, detail });
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const utf8 = data => new TextDecoder().decode(Uint8Array.from(atob(data), c => c.charCodeAt(0)));
const isoShanghai = time => new Date(time + 8 * 3600 * 1000).toISOString().slice(0, 19);
const port = new URLSearchParams(location.search).get('port');
const local = `http://127.0.0.1:${port}`;
const http = (path, headers = [], method = 'GET', body = null, maxBytes) =>
  call('http.request', { method, url: local + path, headers, body, maxBytes, timeoutMs: 5000 });
let info;

async function run() {
  await test('info', async () => {
    info = await call('info');
    check(info.platform === 'windows' && info.debug, '宿主标识错误');
    check(['tray', 'notifications', 'schedule-notifications', 'file-save', 'file-pick', 'legacy-import']
      .every(item => info.capabilities.includes(item)), '能力声明不完整');
    check(info.capabilities.includes('widgets'), '托盘需要启用课表快照发布');
    check(info.capabilities.includes('store-cas'), '缺少 store-cas 能力');
  });
  await test('ui.setChrome', () => call('ui.setChrome', {
    colorScheme: info?.colorScheme ?? 'light', background: info?.colorScheme === 'dark' ? '#262624' : '#faf9f5'
  }));
  await test('ui.failed removes the startup mask', async () => {
    check(await call('test.maskVisible'), '启动时遮罩不可见');
    await call('ui.failed', 'init', 'io');
    check(!await call('test.maskVisible'), '失败页仍被启动遮罩挡住');
  });
  await test('ui.ready', () => call('ui.ready'));
  await test('HostEvent', async () => {
    for (let tick = 0; tick < 20 && !events.some(event => event.type === 'network'); ++tick) await wait(25);
    check(events.some(event => event.type === 'network' && typeof event.online === 'boolean'), '缺少网络状态事件');
  });
  await test('WinHTTP 302、重复头、Cookie', async () => {
    const first = await http('/redirect');
    const cookies = first.headers.filter(([name]) => name === 'set-cookie').map(([, value]) => value);
    check(first.status === 302 && first.url === local + '/redirect', '重定向处理错误');
    check(cookies.join('|') === 'one=1; Path=/|two=2; Path=/', 'Set-Cookie 重复头处理错误');
    check(utf8((await http('/inspect')).body) === 'none', '平台保留了 Cookie');
    check(utf8((await http('/inspect', [['Cookie', 'manual=1']])).body) === 'manual=1', '请求头丢失');
  });
  await test('WinHTTP POST 和 HEAD', async () => {
    const post = await http('/echo', [['Content-Type', 'text/plain']], 'POST', btoa('atlas'));
    const head = await http('/inspect', [], 'HEAD');
    check(utf8(post.body) === 'atlas' && head.status === 200 && head.body === '', '请求方法或请求体错误');
  });
  await test('REV2-9 / R3W-8 原生解压后响应上限', async () => {
    const args = { method: 'GET', url: local + '/gzip', headers: [], timeoutMs: 5000 };
    const response = await http('/gzip', [], 'GET', null, 65536);
    check(atob(response.body) === 'a'.repeat(65536), '刚好达到上限的 gzip 响应应完整解压');
    await errorCode('io', 'http.request', { ...args, maxBytes: 65535 });
    await errorCode('io', 'http.request', { ...args, url: local + '/gzip-over-default' });
  });
  await test('R3W-3 拒绝未解码的 Brotli 响应', async () => {
    const args = { method: 'GET', url: local + '/brotli', headers: [], timeoutMs: 5000 };
    await errorCode('io', 'http.request', { ...args, maxBytes: 1024 });
    await errorCode('io', 'http.request', { ...args, maxBytes: 16 });
  });
  await test('WinHTTP 并发', async () => {
    const responses = await Promise.all([http('/parallel'), http('/parallel')]);
    check(responses.every(response => response.status === 200), '两个请求未并发抵达模拟器');
  });
  await test('HTTP 白名单、网页 CSP', async () => {
    await errorCode('denied', 'http.request', {
      method: 'GET', url: 'http://example.invalid/', headers: [], timeoutMs: 1000
    });
    await errorCode('denied', 'http.request', {
      method: 'GET', url: 'http://127.0.0.1:1/', headers: [], timeoutMs: 1000
    });
    let blocked = false;
    try { await fetch(local + '/page-must-not-fetch'); } catch { blocked = true; }
    check(blocked, '网页直接连到模拟器');
  });
  await test('store.get / set / list / delete', async () => {
    await call('store.set', 'con', { 用户: '同学', array: [true, null, 42] });
    check((await call('store.get', 'con')).用户 === '同学', '加密存储内容错误');
    check((await call('store.list')).includes('con'), '缺少已存储的键');
    await call('store.delete', 'con');
    check(await call('store.get', 'con') === null, '删除后依然有值');
    await errorCode('denied', 'store.get', '../invalid');
  });
  await test('store-cas revisions survive deletion and reject stale writes', async () => {
    const name = 'cas-test';
    const get = () => call('store.getVersioned', name);
    const cas = (rev, value) => call('store.compareAndSet', name, rev, value);
    check((await get()).rev === 0 && (await get()).value === null, '初始修订号应为 0');
    check(await cas(0, { count: 1 }) === 1, '首次 CAS 应返回 1');
    check(await cas(0, { count: 99 }) === null && (await get()).value.count === 1, '旧写入覆盖了新版本');
    await call('store.set', name, { count: 2 });
    check((await get()).rev === 2, 'set 未递增修订号');
    await call('store.delete', name);
    check((await get()).rev === 3 && (await get()).value === null, '删除丢失修订号');
    check(!(await call('store.list')).includes(name), '已删除的记录出现在列表');
    check(await cas(1, { count: 99 }) === null && await cas(3, { count: 3 }) === 4, '删除导致 ABA');
  });
  await test('prefs.get / set', async () => {
    await call('prefs.set', 'theme', false);
    check(await call('prefs.get', 'theme') === false, '偏好数据类型丢失');
  });
  await test('legacy.list / read', async () => {
    const paths = await call('legacy.list');
    check(paths.includes('data/sample.txt') && paths.includes('session.enc'), '旧版数据缺失');
    check(utf8(await call('legacy.read', 'data/sample.txt')) === '旧版内容', '旧版文件内容错误');
    check(JSON.parse(utf8(await call('legacy.read', 'session.enc'))).用户 === '同学', '旧版加密文件内容错误');
    check(await call('legacy.read', 'missing.json') === null, '缺失文件应返回 null');
    await errorCode('denied', 'legacy.read', '../outside.txt');
    await errorCode('denied', 'legacy.read', 'ui_token');
  });
  await test('image.decodeGray', async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 2;
    canvas.height = 1;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'black';
    ctx.fillRect(0, 0, 1, 1);
    ctx.fillStyle = 'white';
    ctx.fillRect(1, 0, 1, 1);
    const png = canvas.toDataURL('image/png').split(',')[1];
    const gray = await call('image.decodeGray', png);
    check(gray.width === 2 && gray.height === 1 && gray.pixels === 'AP8=', '灰度像素错误');
  });
  await test('REV1-10 原始 RGB 通道阈值', async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 4;
    canvas.height = 1;
    const ctx = canvas.getContext('2d');
    const rgba = ctx.createImageData(4, 1);
    rgba.data.set([49, 49, 49, 255, 50, 0, 0, 255, 0, 50, 0, 255, 0, 0, 50, 255]);
    ctx.putImageData(rgba, 0, 0);
    const png = canvas.toDataURL('image/png').split(',')[1];
    const mask = await call('image.decodeGray', png, { mask: 'rgb-lt-50' });
    check(mask.width === 4 && mask.height === 1 && mask.pixels === 'AP///w==', '必须检查三个通道，且 50 为白');
  });
  await test('clipboard.write / read / clear', async () => {
    await call('clipboard.write', '测试 🔐', { sensitive: true });
    check(await call('clipboard.read') === '测试 🔐', '剪贴板 UTF-16 内容错误');
    await call('clipboard.clear');
    check(await call('clipboard.read') === '', '无法清空剪贴板');
    await call('clipboard.write', '过期', { expireSeconds: 0.1 });
    await wait(250);
    check(await call('clipboard.read') === '', '到期后内容未清空');
    await call('clipboard.write', '旧值', { expireSeconds: 0.1 });
    await call('clipboard.write', '新值');
    await wait(250);
    check(await call('clipboard.read') === '新值', '旧计时器清除了新内容');
    await call('clipboard.clear');
  });
  await test('R3W-13 剪贴板在到期时暂被占用', async () => {
    await call('clipboard.write', '合成的短期剪贴板内容', { sensitive: true, expireSeconds: 0.4 });
    check((await http('/occupy-clipboard')).status === 200, '替身未能占用剪贴板');
    await wait(1000);
    check(await call('clipboard.read') === '', '占用解除后未清除到期内容');
  });
  await test('widget.publish', async () => {
    const time = Date.now();
    const snapshot = {
      v: 2, timezone: 'Asia/Shanghai', generatedAt: isoShanghai(time), termStart: null,
      sessions: [{
        start: isoShanghai(time + 300000), end: isoShanghai(time + 3600000),
        title: '示例课程', place: '实验楼', periods: [1, 2], color: '#a44e37', week: 2
      }],
      exams: [], theme: { light: {}, dark: {} }, strings: {}
    };
    await call('widget.publish', snapshot);
    await errorCode('unsupported', 'widget.publish', { ...snapshot, v: 1 });
  });
  await test('notify.permission / show / schedule', async () => {
    check(await call('notify.permission', true) === 'granted', '托盘通知不可用');
    await call('notify.show', { id: 'self-test', title: 'SuperJLU Atlas', body: 'Windows 宿主自测' });
    await call('notify.schedule', [{
      id: 'scheduled', at: new Date(Date.now() + 60000).toISOString(), title: '测试', body: '随后取消'
    }]);
    await call('notify.schedule', []);
  });
  await test('ui.setBadge', async () => {
    await call('ui.setBadge', 2);
    await call('ui.setBadge', 0);
  });
  await test('ui.haptic / back.handled', async () => {
    await errorCode('unsupported', 'ui.haptic', 'light');
    await errorCode('unsupported', 'back.handled', true);
  });
  await test('file.save', async () => {
    const saved = await call('file.save', { name: 'atlas-test.txt', mime: 'text/plain', data: 'YXRsYXM=' });
    check(saved === 'cancelled', 'CI 关闭保存对话框后应返回 cancelled');
  });
  await test('file.pick', async () => {
    const picked = await call('file.pick', { accept: ['.txt'], maxBytes: 1024 });
    check(picked === null, 'CI 关闭打开对话框后应返回 null');
  });
  await test('open.url', async () => {
    await errorCode('denied', 'open.url', 'file:///C:/Windows/System32');
    await call('open.url', local + '/external');
  });
  await test('R3W-12 子框消息、外部导航和重定向', async () => {
    const probe = { id: 'top-probe', op: 'info', args: [] };
    channel.postMessage(probe);
    window.postMessage({ ...probe, id: 'window-probe' }, '*');
    const frames = [];
    try {
      for (const sandbox of [false, true]) {
        const frame = document.createElement('iframe');
        if (sandbox) frame.sandbox = 'allow-scripts';
        frames.push(frame);
        const seen = new Promise(resolve => {
          function report(event) {
            if (event.source !== frame.contentWindow || event.data?.attempted !== true) return;
            window.removeEventListener('message', report);
            resolve();
          }
          window.addEventListener('message', report);
        });
        frame.src = 'frame.html?' + (sandbox ? 'sandbox-probe' : 'frame-probe');
        document.body.append(frame);
        await Promise.race([seen, wait(2000).then(() => { throw new Error('合成子框未执行'); })]);
      }
      frames[0].src = local + '/frame-navigation';
      window.open(local + '/popup-navigation');
      location.href = local + '/main-navigation';
      await wait(150);
      location.href = 'redirect?port=' + port;
      await wait(400);
      const actual = await call('test.navigation');
      check(JSON.stringify(actual.info) === '["top-probe"]', JSON.stringify(actual.info));
      for (const [kind, path] of [
        ['frame', '/frame-navigation'], ['popup', '/popup-navigation'],
        ['main', '/main-navigation'], ['redirect', '/redirect-navigation'],
      ]) {
        check(actual.external.some(entry => entry.kind === kind && entry.url === local + path),
          JSON.stringify(actual.external));
      }
      check(location.pathname.endsWith('/index.html'), '主框离开了内嵌入口');
    } finally {
      frames.forEach(frame => frame.remove());
    }
  });
  const ok = results.every(result => result.ok);
  await test('R6W-4 store.clearAll clears an already empty archive', async () => {
    await call('store.clearAll');
    const old = await call('store.getVersioned', 'absent');
    check(old.value === null && (await call('store.list')).length === 0, '活动档案没有清空');
    await call('store.clearAll');
    const current = await call('store.getVersioned', 'absent');
    check(current.rev > old.rev && await call('store.compareAndSet', 'absent', old.rev, 1) === null,
      '空档案重置没有递增代次');
    for (let tick = 0; tick < 20 && !events.some(event => event.type === 'storeChanged'); ++tick) await wait(25);
    check(events.some(event => event.type === 'storeChanged' && event.names.includes('core_state')), '没有通知档案变更');
  });
  document.getElementById('status').textContent = `${results.filter(test => test.ok).length} / ${results.length} 项通过`;
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  await call('test.complete', { ok, results, events });
}

run();
