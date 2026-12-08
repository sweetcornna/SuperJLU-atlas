function connectBridge(isolated) {
  const requestEvent = 'superjlu:bridge-request';
  const replyEvent = 'superjlu:bridge-reply';
  if (isolated) {
    const channel = webkit.messageHandlers.superjlu;
    addEventListener(requestEvent, async event => {
      const { seq, request } = JSON.parse(event.detail);
      const reply = await channel.postMessage(request);
      dispatchEvent(new CustomEvent(replyEvent, { detail: JSON.stringify({ seq, reply }) }));
    });
    return;
  }

  let next = 0;
  const calls = new Map();
  const storage = new Set();
  addEventListener(replyEvent, event => {
    const { seq, reply } = JSON.parse(event.detail);
    const { storageReset, ...response } = reply;
    if (storageReset) {
      dispatchEvent(new CustomEvent('superjlu:host-event', { detail: { type: 'storageReset', reason: storageReset } }));
    }
    const resolve = calls.get(seq);
    calls.delete(seq);
    resolve?.(response);
  });
  function postMessage(request) {
    const seq = ++next;
    const result = new Promise(resolve => calls.set(seq, resolve));
    if (request.op.startsWith('store.') || request.op === 'prefs.set' || request.op === 'info') {
      storage.add(result);
      void result.then(() => storage.delete(result));
    }
    dispatchEvent(new CustomEvent(requestEvent, { detail: JSON.stringify({ seq, request }) }));
    return result;
  }
  Object.defineProperty(globalThis, 'webkit', {
    value: { messageHandlers: { superjlu: { postMessage } } },
  });
  Object.defineProperty(globalThis, '__superjluShutdown', {
    value: async () => {
      dispatchEvent(new CustomEvent('superjlu:host-event', { detail: { type: 'pause' } }));
      // Core's pause listener enqueues writes in a Promise chain.
      await new Promise(resolve => setTimeout(resolve, 0));
      // A CAS write begins with a read, so both operations must finish.
      while (storage.size) {
        await Promise.all(storage);
        await new Promise(resolve => setTimeout(resolve, 0));
      }
    },
  });
}
