import { createRpcHost, HostCallError, listenDomEvents, timeoutFor } from '../../packages/ui/src/bridge/rpc.ts';
import { hasWebView2Host } from '../../packages/ui/src/bridge/webview2.ts';
import type { AppInfo, HostError, HostEvent } from '../../packages/core/src/host.ts';

export { hasWebView2Host };

type Message = { id?: string | number; ok?: boolean; error?: HostError; before?: HostEvent };

interface Channel {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (event: { data: Message }) => void): void;
}

export function createWebView2Host(w: Window = window, onSafeArea?: (s: AppInfo['safeArea']) => void) {
  const channel = (w as unknown as { chrome: { webview: Channel } }).chrome.webview;
  const host = createRpcHost({ send: message => channel.postMessage(message) });
  let nextClear = 0;
  const clearRequests = new Map<string, (message: Message) => void>();
  // 共享 RPC 也有 clearAll（走通用编号）；Windows 保留自己这条经 CI 验证的通道（字符串编号、回复前先送 before 事件），所以直接覆盖
  host.store.clearAll = () => new Promise<void>((resolve, reject) => {
    const op = 'store.clearAll';
    const id = `clear-${++nextClear}`;
    const timer = setTimeout(() => {
      clearRequests.delete(id);
      reject(new HostCallError('timeout', `宿主调用超时：${op}`, op));
    }, timeoutFor(op, []));
    clearRequests.set(id, ({ ok, error }) => {
      clearTimeout(timer);
      clearRequests.delete(id);
      if (ok) resolve();
      else reject(new HostCallError(error?.code ?? 'internal', error?.message ?? '', op));
    });
    channel.postMessage({ id, op, args: [] });
  });
  channel.addEventListener('message', ({ data }) => {
    if (data.before) host.deliver({ event: data.before });
    const clear = typeof data.id === 'string' && clearRequests.get(data.id);
    if (clear) clear(data);
    else host.deliver(data);
  });
  listenDomEvents(w, host, onSafeArea);
  return host;
}
