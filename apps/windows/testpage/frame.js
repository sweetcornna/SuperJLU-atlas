globalThis.chrome?.webview?.postMessage({ id: location.search.slice(1), op: 'info', args: [] });
parent.postMessage({ attempted: true }, '*');
