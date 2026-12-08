requestAnimationFrame(() => requestAnimationFrame(() => {
  chrome.webview.postMessage({ id: 1, op: 'ui.ready', args: [] });
}));
