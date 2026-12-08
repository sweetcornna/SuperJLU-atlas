requestAnimationFrame(() => {
  window.webkit.messageHandlers.superjlu.postMessage({id: 1, op: 'ui.ready', args: []});
});
