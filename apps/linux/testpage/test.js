const events = [];
const host = __superjluCreateHost(request => webkit.messageHandlers.superjlu.postMessage(request), listener => {
  const handler = event => listener(event.detail);
  addEventListener('superjlu:host-event', handler);
  return () => removeEventListener('superjlu:host-event', handler);
});
const off = host.on(event => events.push(event));
const results = document.getElementById('results');
const status = document.getElementById('status');
let failures = 0;

async function test(name, run) {
  const row = results.appendChild(document.createElement('li'));
  row.textContent = name;
  try {
    await run();
    row.textContent += ' ✓';
  } catch (error) {
    failures++;
    row.dataset.result = 'fail';
    row.textContent += ` — ${error}`;
  }
}

function equal(actual, expected) {
  const normalize = value => Array.isArray(value) ? value.map(normalize) :
    value && typeof value === 'object'
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, normalize(value[key])])) : value;
  if (JSON.stringify(normalize(actual)) !== JSON.stringify(normalize(expected))) {
    throw new Error(`${JSON.stringify(actual)} ≠ ${JSON.stringify(expected)}`);
  }
}

async function rejects(promise, code) {
  try {
    await promise;
  } catch (error) {
    equal(error.code, code);
    return;
  }
  throw new Error(`expected ${code}`);
}

function pause(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

// This probe only needs storage. Run it before negotiating desktop capabilities or using the HTTP mock.
if (await host.prefs.get('startup-reset-check')) {
  const report = text => webkit.messageHandlers.superjlu.postMessage({ id: 0, op: 'test.report', args: [text] });
  try {
    await host.store.get('core_state');
  } catch (error) {
    await report(`R5L-3 first read failed: ${error.code} ${error.message}`);
    throw error;
  }
  const earlyReset = events.find(event => event.type === 'storageReset');
  await report('R5L-3 before first read reply: ' + (earlyReset?.reason ?? 'none'));
  // The runner kills this process before ui.ready to check that the reset survives restart.
  await new Promise(() => {});
}

const config = await host.info();
const url = 'http://127.0.0.1:18123';
const request = (path, extra = {}) => host.http.request({
  method: 'GET', url: `${url}${path}`, headers: [], timeoutMs: 1500, ...extra,
});
const capabilities = config.capabilities;
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNg+M/wHwAEAQH/cetH5QAAAABJRU5ErkJggg==';
const snapshot = { v: 2, generatedAt: new Date().toISOString(), timezone: 'Asia/Shanghai', termStart: null,
  sessions: [{ start: new Date(Date.now() + 60_000).toISOString(), end: new Date(Date.now() + 120_000).toISOString(), title: '示例课表', place: '教室',
    periods: [1, 2], color: '#ab5e46', week: 1 }], exams: [], theme: { light: {}, dark: {} }, strings: {} };

const portalCase = atob((await request('/portal-case')).body);
if (portalCase === 'clear') {
  await test('R6L-5 · clear unreadable records and advance the archive generation', async () => {
    await rejects(host.store.list(), 'crypto');
    await host.widget.publish(snapshot);
    await host.notify.show({ id: 'clear-delivered', title: '已投递的测试通知', body: '' });
    const at = new Date(Date.now() + 1000).toISOString();
    await host.notify.schedule([{ id: 'clear-reminder', at, title: '测试清理提醒', body: '' }]);
    await host.store.clearAll();
    equal(await host.store.list(), []);
    const first = await host.store.getVersioned('core_state');
    equal(first.value, null);
    equal(first.rev > 1, true);
    equal(await host.store.compareAndSet('core_state', 1, 'stale'), null);
    await host.store.clearAll();
    equal((await host.store.getVersioned('core_state')).rev > first.rev, true);
    equal(decodeURIComponent(escape(atob((await request('/tray')).body))).includes('示例课表'), false);
    await pause(1100);
  });
} else if (portalCase.startsWith('crash-clear')) {
  await host.store.set('core_state', { fixture: true });
  // Send the first notification using the real wall-clock timer.
  const at = new Date(Date.now() + 400).toISOString();
  await host.notify.schedule([{ id: 'crash-delivered', at, title: '已送达提醒' }]);
  await pause(650);
  await host.notify.show({ id: 'crash-delivered-now', title: '已送达通知' });
  await host.store.clearAll();
  throw new Error('expected a process crash inside clearAll');
} else if (portalCase === 'resume-clear') {
  await test('R7L-5 · resume interrupted clear and withdraw portal notifications', async () => {
    const state = await host.store.getVersioned('core_state');
    equal(state.value, null);
    equal(state.rev > 1, true);
  });
} else if (portalCase === 'delivery-fence') {
  await test('S13 · queue a reminder and tray change', async () => {
    const start = new Date(Date.now() + 2000).toISOString();
    const end = new Date(Date.now() + 60_000).toISOString();
    await host.widget.publish({ ...snapshot, sessions: [{ ...snapshot.sessions[0], start, end }] });
    await host.notify.schedule([{ id: 'stale-timer', at: start, title: '旧提醒' }]);
  });
} else if (portalCase === 'persist-plan') {
  await test('S8 · schedule a plan then exit before delivery', async () => {
    await host.store.set('core_state', { round: 1 });
    const { rev } = await host.store.getVersioned('core_state');
    const at = new Date(Date.now() + 5000).toISOString();
    await host.notify.schedule([{ id: 'restarted-reminder', at, title: '重启之后仍提醒' }], rev);
    await host.store.set('core_state', { round: 2 });
  });
} else if (portalCase === 'resume-plan') {
  await test('S8 · reopen the saved plan', async () => {
    equal((await host.store.get('core_state')).round, 2);
  });
} else if (portalCase === 'r8-wake') {
  const now = Date.now();
  const end = now + 2500;
  const shanghai = ms => new Date(ms + 8 * 60 * 60_000).toISOString().slice(0, -1);
  await test(`L8-1 ${end}`, async () => {
    const at = shanghai(now + 1500);
    const future = shanghai(now + 4000);
    const expiresAt = shanghai(now + 60_000);
    equal(await host.notify.schedule([
      { id: 'class-ended', at, expiresAt: shanghai(end), title: '已经下课', body: '' },
      { id: 'class-ongoing', at, expiresAt, title: '仍在上课', body: '' },
      { id: 'class-future', at: future, expiresAt, title: '下一节课', body: '' },
    ]), { coveredThrough: future, scheduled: 3, remaining: 0 });
  });
} else if (portalCase === 'r9-gnome') {
  await test('L9-1 · schedule notification and open timetable from default action', async () => {
    await host.ui.ready();
    const at = new Date(Date.now() + 400).toISOString();
    const url = 'superjlu://tab/schedule';
    await host.notify.schedule([{ id: 'gnome-course', at, title: 'GNOME course', deepLink: url }]);
    for (let i = 0; i < 60 && !events.some(e => e.type === 'deepLink' && e.url === url); i++) await pause(50);
    equal(events.some(e => e.type === 'deepLink' && e.url === url), true);
    await host.notify.schedule([]);
  });
} else if (portalCase === 'r9-reopen') {
  await test('S16 · reopen the app with a persisted plan', () => host.ui.ready());
} else if (portalCase === 'permission-restored') {
  await test('L11-2 · re-enable course reminders after restoring portal permission', async () => {
    const schedule = id => host.notify.schedule([{
      id, at: new Date(Date.now() + 400).toISOString(), title: '测试上课提醒',
    }]);
    equal(await host.notify.permission(true), 'default');
    await schedule('portal-before-restore');
    for (let i = 0; i < 60 && await host.notify.permission(false) !== 'denied'; i++) await pause(50);
    equal(await host.notify.permission(false), 'denied');
    await host.notify.schedule([]);
    equal((await request('/portal-allow', { method: 'POST', body: btoa('yes') })).status, 200);
    equal(await host.notify.permission(false), 'denied');
    equal(await host.notify.permission(true), 'default');
    equal(await host.notify.permission(false), 'default');
    await schedule('portal-after-restore');
  });
} else if (portalCase) {
  await test('R6L-4 · portal delivery with unknown permission', async () => {
    equal(await host.notify.permission(true), 'default');
    if (portalCase === 'rejected') {
      const show = host.notify.show({ id: 'portal-test', title: '测试门户通知', body: '' });
      await rejects(show, 'denied');
      equal(await host.notify.permission(false), 'denied');
    } else if (portalCase === 'scheduled-rejected') {
      const at = new Date(Date.now() + 400).toISOString();
      await host.notify.schedule([{ id: 'portal-scheduled-denied', at, title: '测试定时拒绝', body: '' }]);
      await pause(650);
      equal(await host.notify.permission(false), 'denied');
    } else {
      const at = new Date(Date.now() + 400).toISOString();
      equal(await host.notify.schedule([{ id: 'portal-scheduled', at, title: '测试定时通知', body: '' }]),
        { coveredThrough: at, scheduled: 1, remaining: 0 });
      await host.notify.show({ id: 'portal-test', title: '测试门户通知', body: '' });
      await pause(600);
    }
  });
}
if (portalCase) {
  await webkit.messageHandlers.superjlu.postMessage({ id: 0, op: 'test.report',
    args: [results.textContent] });
  await new Promise(() => {});
}
await test('L8 · first info waits for desktop capability probes', async () => {
  equal(config.platform, 'linux');
  equal(config.debug, true);
  equal(config.colorScheme, 'dark');
  for (const cap of ['file-save', 'file-pick', 'legacy-import', 'tray', 'notifications', 'schedule-notifications']) {
    equal(capabilities.includes(cap), true);
  }
  for (const cap of ['widgets', 'haptics', 'share', 'background-sync']) equal(capabilities.includes(cap), false);
});
await test('ui.setChrome', () => host.ui.setChrome({ colorScheme: config.colorScheme, background: '#262624' }));
await test('ui.ready', () => host.ui.ready());
await test('v1.3 · store-cas revisions survive deletion and reject stale writers', async () => {
  equal(capabilities.includes('store-cas'), true);
  equal(await host.store.getVersioned('revision'), { value: null, rev: 0 });
  await host.store.set('revision', 'first');
  equal(await host.store.compareAndSet('revision', 0, 'stale'), null);
  equal(await host.store.compareAndSet('revision', 1, 'second'), 2);
  equal(await host.store.getVersioned('revision'), { value: 'second', rev: 2 });
  await host.store.delete('revision');
  equal(await host.store.getVersioned('revision'), { value: null, rev: 3 });
  equal((await host.store.list()).includes('revision'), false);
  equal(await host.store.compareAndSet('revision', 2, 'stale'), null);
});
await test('v1.3 · encrypted record round trips match a generated revision model', async () => {
  let seed = 817;
  const random = () => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0);
  let model = { rev: 0, value: null };
  for (let i = 0; i < 24; i++) {
    const value = [null, false, '课表\n"\\', [i, { data: random() }]][random() >>> 30];
    switch (random() >>> 30) {
      case 0:
        await host.store.delete('generated');
        model = { rev: model.rev + 1, value: null };
        break;
      case 1:
        equal(await host.store.compareAndSet('generated', model.rev + 1, value), null);
        break;
      case 2:
        equal(await host.store.compareAndSet('generated', model.rev, value), model.rev + 1);
        model = { rev: model.rev + 1, value };
        break;
      default:
        await host.store.set('generated', value);
        model = { rev: model.rev + 1, value };
    }
    equal(await host.store.getVersioned('generated'), model);
  }
  await host.store.delete('generated');
});
await test('v1.3 · storeChanged observes another process and CAS preserves both writers', async () => {
  for (let i = 0; i < 20; i++) {
    for (;;) {
      const { value, rev } = await host.store.getVersioned('interleaved');
      await pause(5);
      if (await host.store.compareAndSet('interleaved', rev, (value ?? 0) + 1) !== null) break;
    }
  }
  for (let i = 0; i < 60; i++) {
    const { value, rev } = await host.store.getVersioned('interleaved');
    if (value === 40 && rev === 40) break;
    await pause(50);
  }
  equal(await host.store.getVersioned('interleaved'), { value: 40, rev: 40 });
  equal(events.some(event => event.type === 'storeChanged' && event.names.includes('interleaved')), true);
  await host.store.delete('interleaved');
});
await test('http.request · raw redirect and cookies', async () => {
  const result = await request('/redirect');
  equal(result.status, 302);
  equal(result.url, `${url}/redirect`);
  equal(result.headers.filter(([name]) => name === 'set-cookie'), [['set-cookie', 'one=1'], ['set-cookie', 'two=2']]);
  equal(result.headers.filter(([name]) => name.startsWith('x-test')), [['x-test-a', 'one'], ['x-test-b', 'two']]);
  equal((await request('/cookie')).body, '');
  equal((await request('/cookie', { headers: [['Cookie', 'manual=1']] })).body, btoa('manual=1'));
  const post = await request('/echo', { method: 'POST', headers: [['Content-Type', 'text/plain']], body: 'AAEC' });
  equal(post.body, 'AAEC');
  equal((await request('/cookie', { method: 'HEAD' })).body, '');
  equal((await request('/cache')).body, btoa('1'));
  equal((await request('/cache')).body, btoa('2'));
  await rejects(request('/slow', { timeoutMs: 45 }), 'timeout');
  await rejects(request('/', { url: 'https://jlu.edu.cn.invalid/' }), 'denied');
  await rejects(request('/', { url: 'http://127.0.0.1:18124/' }), 'denied');
});
await test('REV2-9 · decompressed maxBytes', async () => {
  equal(atob((await request('/gzip/64', { maxBytes: 64 })).body), 'x'.repeat(64));
  await rejects(request('/gzip/64', { maxBytes: 63 }), 'io');
  await rejects(request(`/gzip/${24 * 1024 * 1024 + 1}`), 'io');
});
await test('L9 · four parallel requests on one host', async () => {
  const results = await Promise.all(Array.from({ length: 4 }, () => request('/slow', { timeoutMs: 1050 })));
  equal(results.map(result => result.status), [200, 200, 200, 200]);
});
await test('store.get', async () => equal(await host.store.get('absent'), null));
await test('store.set', async () => {
  const set = host.store.set('cross', { text: 'C → Python', n: 12 });
  const get = host.store.get('cross');
  await set;
  equal(await get, { text: 'C → Python', n: 12 });
});
await test('R5L-7 · CAS null is a tombstone with a revision', async () => {
  await host.store.set('cas-null', 1);
  equal(await host.store.compareAndSet('cas-null', 1, null), 2);
  equal(await host.store.getVersioned('cas-null'), { value: null, rev: 2 });
  equal((await host.store.list()).includes('cas-null'), false);
});
await test('S7 · filesystem replacement emits storeChanged without D-Bus', async () => {
  const before = events.length;
  await request('/fs-update');
  try {
    const changed = () => events.slice(before).some(event => event.type === 'storeChanged' && event.names.includes('filesystem'));
    for (let i = 0; i < 40 && !changed(); i++) await pause(25);
    equal(changed(), true);
  } finally {
    await request('/fs-clean');
  }
});
await test('store.list', async () => equal(await host.store.list(), ['cross']));
await test('store.delete', async () => {
  await host.store.set('trash', [true, 'value']);
  await host.store.delete('trash');
  equal(await host.store.get('trash'), null);
});
await test('prefs.set', () => host.prefs.set('appearance', 'dark'));
await test('prefs.get', async () => equal(await host.prefs.get('appearance'), 'dark'));
await test('L10 · legacy.list through a symlinked root', async () => equal(await host.legacy.list(), ['data/cache.json', 'session-jwxt.enc']));
await test('L10 · legacy.read through a symlinked root', async () => {
  equal(atob(await host.legacy.read('data/cache.json')), '{"legacy":true}');
  equal(atob(await host.legacy.read('session-jwxt.enc')), '{"from":"Python"}');
  equal(await host.legacy.read('missing'), null);
  await rejects(host.legacy.read('../outside'), 'denied');
  await rejects(host.legacy.read('outside'), 'denied');
});
await test('L14 · captcha dimensions are bounded', async () => {
  // A PNG header above the pixel budget. The loader must reject it on dimensions.
  const bytes = Uint8Array.from(atob(png), char => char.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  view.setUint32(16, 4096);
  view.setUint32(20, 1025);
  let crc = -1;
  for (const byte of bytes.subarray(12, 29)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  view.setUint32(29, ~crc);
  const result = await host.image.decodeGray(btoa(String.fromCharCode(...bytes))).catch(error => error);
  equal(result.code, 'io');
  equal(result.message, 'Image dimensions exceed 4194304 pixels');
});
await test('image.decodeGray', async () => equal(await host.image.decodeGray(png), { width: 1, height: 1, pixels: 'lg==' }));
await test('REV1-10 · original RGB threshold', async () => {
  // RGBA pixels: translucent (49,49,49), then a value of 50 in each channel in turn.
  const rgba = 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAABCAYAAAD5PA/NAAAAF0lEQVR4nGMwNDRkNGJg+M9gBMQMRv8BG8YEKOBX8k8AAAAASUVORK5CYII=';
  equal(await host.image.decodeGray(rgba, { mask: 'rgb-lt-50' }),
    { width: 4, height: 1, pixels: 'AP///w==' });
});
await test('open.url', async () => {
  await rejects(host.open.url('file:///etc/passwd'), 'denied');
  await host.open.url(`${url}/external`, { preferInApp: true });
});
await test('L5 · bridge is top-frame only; external navigations leave WebKit', async () => {
  const frame = document.body.appendChild(document.createElement('iframe'));
  await new Promise(resolve => {
    frame.onload = resolve;
    frame.srcdoc = '<!doctype html><body></body>';
  });
  equal(frame.contentWindow.webkit?.messageHandlers?.superjlu, undefined);
  const open = (doc, path, target) => {
    const link = doc.body.appendChild(doc.createElement('a'));
    link.href = `${url}/external-${path}`;
    link.target = target;
    link.click();
    link.remove();
  };
  open(document, 'main', '_self');
  open(document, 'popup', '_blank');
  open(frame.contentDocument, 'iframe', '_self');
  await pause(100);
  equal(location.href, 'superjlu-app://ui/index.html');
  equal(frame.contentWindow.location.href, 'about:srcdoc');
  frame.remove();
});
await test('file.save', async () => {
  equal(await host.file.save({ name: 'export.txt', mime: 'text/plain', data: 'Zm9v' }), 'saved');
  equal(await host.file.save({ name: 'cancel.txt', mime: 'text/plain', data: '' }), 'cancelled');
});
await test('file.pick', async () => {
  equal(await host.file.pick({ accept: ['.txt'], maxBytes: 16 }), { name: 'pick.txt', data: 'cGljaw==' });
  await rejects(host.file.pick({ accept: ['text/plain'], maxBytes: 2 }), 'denied');
  equal(await host.file.pick({ accept: [], maxBytes: 16 }), null);
});
await test('clipboard.write', () => host.clipboard.write('测试', { sensitive: true, expireSeconds: 1 }));
await test('clipboard.read', async () => equal(await host.clipboard.read(), '测试'));
await test('clipboard.clear', async () => {
  await host.clipboard.clear();
  equal(await host.clipboard.read(), '');
  await host.clipboard.write('temporary', { expireSeconds: 1 });
  await pause(2300);
  equal(await host.clipboard.read(), '');
});
await test('notify.permission', async () => equal(await host.notify.permission(true), 'granted'));
await test('notify.show', () => host.notify.show({ id: 'shown', title: '测试通知', body: '立即显示', deepLink: 'superjlu://tab/schedule' }));
await test('L2/L3 · wall-clock schedule and coverage', async () => {
  const at = new Date(Date.now() + 400).toISOString();
  await host.notify.schedule([{ id: 'cancelled', at, title: '替换通知', body: '' }]);
  equal(await host.notify.schedule([{ id: 'scheduled', at, title: '定时通知', body: '' }]),
    { coveredThrough: at, scheduled: 1, remaining: 0 });
  await pause(450);
});
await test('S8 · stale publication loses to the committed core_state revision', async () => {
  await host.store.set('core_state', { round: 1 });
  const { rev } = await host.store.getVersioned('core_state');
  await host.widget.publish(snapshot, rev);
  await host.notify.schedule([], rev);
  await host.store.set('core_state', { round: 2 });
  await rejects(host.widget.publish({ ...snapshot, sessions: [] }, rev), 'conflict');
  await rejects(host.notify.schedule([], rev), 'conflict');
  const tray = decodeURIComponent(escape(atob((await request('/tray')).body)));
  equal(tray.includes('示例课表'), true);
  const future = new Date(Date.now() + 60_000).toISOString();
  await rejects(host.notify.schedule([{ id: 'stale-plan', at: future, title: '旧计划' }], rev), 'conflict');
});
await test('widget.publish', async () => {
  await rejects(host.widget.publish({ ...snapshot, v: 1 }), 'denied');
  await host.widget.publish(snapshot);
});
await test('v1.3 · coveredThrough distinguishes an expired snapshot from an empty day', async () => {
  await host.widget.publish({ ...snapshot, termStart: '2000-01-01', coveredThrough: '2000-01-02', sessions: [] });
  try {
    equal(decodeURIComponent(escape(atob((await request('/tray')).body))).includes('打开 SuperJLU 更新课表'), true);
  } finally {
    await host.widget.publish(snapshot);
  }
});
await test('R5L-8 · null and missing coverage show an update prompt', async () => {
  const { coveredThrough, ...base } = snapshot;
  const empty = { ...base, termStart: '2026-01-01', sessions: [] };
  const tooltip = async () => decodeURIComponent(escape(atob((await request('/tray')).body)));
  try {
    for (const unknown of [empty, { ...empty, coveredThrough: null }]) {
      await host.widget.publish(unknown);
      equal((await tooltip()).includes('打开 SuperJLU 更新课表'), true);
    }
    await host.widget.publish({ ...snapshot, coveredThrough: null });
    equal((await tooltip()).includes('示例课表'), true);
  } finally {
    await host.widget.publish(snapshot);
  }
});
await test('R9 · a known course beyond the coverage date gets the normal tooltip', async () => {
  const start = new Date(Date.now() + 2 * 86_400_000).toISOString();
  const end = new Date(Date.now() + 2 * 86_400_000 + 3_600_000).toISOString();
  await host.widget.publish({ ...snapshot, coveredThrough: '2000-01-02',
    sessions: [{ ...snapshot.sessions[0], title: '新学期课程', start, end }] });
  try {
    const tooltip = decodeURIComponent(escape(atob((await request('/tray')).body)));
    equal(tooltip.includes('新学期课程'), true);
    equal(tooltip.includes('打开 SuperJLU 更新课表'), false);
  } finally {
    await host.widget.publish(snapshot);
  }
});
await test('L8 · a tray arriving after startup emits resume and refreshes info', async () => {
  await request('/tray-restart');
  for (let i = 0; i < 30 && (await host.info()).capabilities.includes('tray'); i++) await pause(30);
  equal((await host.info()).capabilities.includes('tray'), false);
  const before = events.length;
  await request('/tray-start');
  for (let i = 0; i < 100 && !events.slice(before).some(event => event.type === 'resume'); i++) await pause(30);
  equal(events.slice(before).some(event => event.type === 'resume'), true);
  equal((await host.info()).capabilities.includes('tray'), true);
});
await test('ui.haptic', () => rejects(host.ui.haptic('selection'), 'unsupported'));
await test('ui.setBadge', () => rejects(host.ui.setBadge(1), 'unsupported'));
await test('back.handled', () => rejects(host.back.handled(true), 'unsupported'));
await test('HostEvent.deepLink', async () => {
  for (let i = 0; i < 30 && !events.some(event => event.type === 'deepLink'); i++) await pause(100);
  equal(events.find(event => event.type === 'deepLink')?.url, 'superjlu://tab/schedule');
});
await test('HostEvent.colorScheme', async () => {
  equal(events.findLast(event => event.type === 'colorScheme')?.value, 'light');
});
off();
status.textContent = failures ? `${failures} 项失败` : `${results.children.length} 项全部通过`;
document.title = `${failures ? 'FAIL' : 'PASS'} Linux HostBridge (${results.children.length})`;
addEventListener('superjlu:host-event', async event => {
  if (event.detail.type !== 'pause') return;
  const { rev } = await host.store.getVersioned('quit-test');
  await host.store.compareAndSet('quit-test', rev, { saved: true });
});
await request('/result', { method: 'POST', headers: [['Content-Type', 'text/plain']],
  body: btoa(unescape(encodeURIComponent([...results.children].map(row => row.textContent).join('\n')))) });
