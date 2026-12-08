// Shared HostBridge adapter for test assets and the headless JavaScriptCore realm.
(() => {
  const groups = {
    http: ['request'], store: ['get', 'set', 'delete', 'list', 'getVersioned', 'compareAndSet', 'clearAll'], prefs: ['get', 'set'],
    legacy: ['list', 'read'], image: ['decodeGray'], open: ['url'], file: ['save', 'pick'],
    clipboard: ['write', 'read', 'clear'], notify: ['permission', 'schedule', 'show'],
    widget: ['publish'], ui: ['setChrome', 'haptic', 'setBadge', 'ready', 'failed'], back: ['handled'],
  };
  function create(transport, subscribe) {
    let id = 0;
    async function call(op, args) {
      const response = await transport({ id: ++id, op, args });
      if (response.ok) return response.result;
      throw Object.assign(new Error(response.error.message), { code: response.error.code });
    }
    const api = { info: () => call('info', []), on: subscribe };
    for (const [group, methods] of Object.entries(groups)) {
      api[group] = Object.fromEntries(methods.map(method => [method, (...args) => call(`${group}.${method}`, args)]));
    }
    return api;
  }
  Object.defineProperty(globalThis, '__superjluCreateHost', { value: create });
})();
