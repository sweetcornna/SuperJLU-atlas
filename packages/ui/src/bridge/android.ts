// Android（android.webkit.WebView，纯 Java 无 AndroidX）：
// 1. 原生在页面加载后 postWebMessage(new WebMessage("superjlu:port", [port2]), origin)；
// 2. 之后双方只经这个 MessagePort 收发 JSON 字符串：JS → {id, op, args}；原生 → {id, ok, result|error} 或 {event}。
// 端口到达前的调用先排队。宿主识别：UA 含 "SuperJLU-Android"。
import { createRpcHost, listenDomEvents, type Envelope, type RpcHost } from './rpc.ts';
import type { AppInfo } from '../types.ts';

export function hasAndroidHost(ua: string = typeof navigator === 'object' ? navigator.userAgent : ''): boolean {
  return /\bSuperJLU-Android\b/.test(ua);
}

export function createAndroidHost(w: Window = window, onSafeArea?: (s: AppInfo['safeArea']) => void): RpcHost {
  let port: MessagePort | null = null;
  const queue: string[] = [];
  const host = createRpcHost({
    send(msg: Envelope) {
      const s = JSON.stringify(msg);
      if (port) port.postMessage(s); else queue.push(s);
    },
  });
  w.addEventListener('message', (e: MessageEvent) => {
    // 只接受第一次、来自原生（无 source）的端口移交
    if (port || e.data !== 'superjlu:port' || !e.ports?.[0] || e.source) return;
    port = e.ports[0];
    port.onmessage = ev => host.deliver(ev.data);
    for (const s of queue.splice(0)) port.postMessage(s);
  });
  listenDomEvents(w, host, onSafeArea);
  return host;
}
