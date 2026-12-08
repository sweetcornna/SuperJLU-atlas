import { createRpcHost, listenDomEvents } from '../../packages/ui/src/bridge/rpc.ts';
import { hasWebView2Host } from '../../packages/ui/src/bridge/webview2.ts';
import type { AppInfo, HostEvent } from '../../packages/core/src/host.ts';

export { hasWebView2Host };

interface Channel {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (event: { data: { before?: HostEvent } }) => void): void;
}

export function createWebView2Host(w: Window = window, onSafeArea?: (s: AppInfo['safeArea']) => void) {
  const channel = (w as unknown as { chrome: { webview: Channel } }).chrome.webview;
  const host = createRpcHost({ send: message => channel.postMessage(message) });
  channel.addEventListener('message', ({ data }) => {
    if (data.before) host.deliver({ event: data.before });
    host.deliver(data);
  });
  listenDomEvents(w, host, onSafeArea);
  return host;
}
