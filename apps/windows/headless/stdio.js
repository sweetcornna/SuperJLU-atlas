(() => {
  const channel = chrome.webview;
  const waiting = new Map();
  const listeners = new Set();
  let next = 0;

  const call = (op, ...args) => new Promise((resolve, reject) => {
    const id = ++next;
    waiting.set(id, { resolve, reject });
    channel.postMessage({ id, op, args });
  });

  channel.addEventListener('message', ({ data }) => {
    const event = data.event ?? data.before;
    if (event) for (const listener of listeners) listener(event);
    if (data.event) return;
    const pending = waiting.get(data.id);
    if (!pending) return;
    waiting.delete(data.id);
    if (data.ok) pending.resolve(data.result);
    else pending.reject(Object.assign(new Error(data.error.message), { code: data.error.code }));
  });

  const scope = (name, methods) => Object.fromEntries(
    methods.map(method => [method, (...args) => call(name + '.' + method, ...args)])
  );
  const host = {
    info: () => call('info'),
    http: scope('http', ['request']),
    store: scope('store', ['get', 'set', 'delete', 'list', 'getVersioned', 'compareAndSet', 'clearAll']),
    prefs: scope('prefs', ['get', 'set']),
    legacy: scope('legacy', ['list', 'read']),
    image: scope('image', ['decodeGray']),
    open: scope('open', ['url']),
    file: scope('file', ['save', 'pick']),
    clipboard: scope('clipboard', ['write', 'read', 'clear']),
    notify: scope('notify', ['permission', 'schedule', 'show']),
    widget: scope('widget', ['publish']),
    ui: scope('ui', ['setChrome', 'haptic', 'setBadge', 'ready']),
    back: { handled: value => { void call('back.handled', value); } },
    on(listener) { listeners.add(listener); return () => listeners.delete(listener); }
  };
  globalThis.host = host;

  async function run() {
    const { argv, tray, csvEnv } = await call('stdio.args');
    const factory = globalThis.SuperJLUCore?.createSuperJLU ?? globalThis.SuperJLU?.createSuperJLU;
    if (!factory) throw new Error('Atlas 核心尚未打包（core.iife.js）');
    const readFile = path => call('stdio.readFile', path);
    const core = await factory(host, tray ? { widgetStyle: globalThis.atlasWidgetStyle } :
      argv[0] === 'mcp' ? { mcpFiles: { getEnv: name => csvEnv[name], readFile } } : undefined);
    if (tray) {
      try {
        await core.init();
        await core.widgets.publish();
        await call('tray.refresh.complete');
      } catch (error) {
        await call('tray.refresh.complete', String(error.message ?? error));
      }
      return null;
    }
    if (argv[0] !== 'mcp') {
      await core.init?.();
      await host.ui.ready();
      let writes = Promise.resolve();
      const write = (stream, value) => { writes = writes.then(() => call(stream, String(value))); };
      const status = await core.cli.run(argv, {
        out: value => write('stdio.out', value),
        err: value => write('stdio.err', value),
        async readFile(path) {
          if (path !== '-') return readFile(path);
          const lines = [];
          for (;;) {
            const line = await call('stdio.read', false);
            if (line === null) break;
            lines.push(line);
          }
          return new TextEncoder().encode(lines.join('\n')).toBase64();
        },
        writeFile: (path, value) => call('stdio.writeFile', path, value),
        async prompt(question, secret) {
          await writes;
          await call('stdio.err', question);
          const answer = await call('stdio.read', Boolean(secret));
          if (answer === null) throw new Error('标准输入已关闭');
          return answer;
        }
      });
      await writes;
      return status;
    }

    const inFlight = new Set();
    for (;;) {
      const line = await call('stdio.read', false);
      if (line === null) break;
      if (!line.trim()) continue;
      const task = handle(line);
      inFlight.add(task);
      task.then(() => inFlight.delete(task), () => inFlight.delete(task));
    }
    await Promise.all(inFlight);
    return 0;

    async function handle(line) {
      let request;
      try {
        request = JSON.parse(line);
      } catch {
        await call('stdio.out', JSON.stringify({
          jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' }
        }) + '\n');
        return;
      }
      let response;
      try {
        response = await core.mcp.handle(request);
      } catch (error) {
        await call('stdio.err', String(error.message ?? error) + '\n');
        return;
      }
      if (response != null) await call('stdio.out', JSON.stringify(response) + '\n');
    }
  }

  run().then(
    code => code === null ? undefined : call('stdio.exit', code),
    async error => {
      await call('stdio.err', String(error.message ?? error) + '\n');
      await call('stdio.exit', 2);
    }
  );
})();
