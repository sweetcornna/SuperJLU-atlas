// Windows（WebView2）：window.chrome.webview.postMessage(msg)（对象，原生收 WebMessageAsJson），
// 原生用 PostWebMessageAsJson 发回 {id, ok, result|error} 或 {event}。
import { createRpcHost, listenDomEvents, type RpcHost } from './rpc.ts';
import type { AppInfo } from '../types.ts';

interface WV2 { postMessage(m: unknown): void; addEventListener(t: 'message', l: (e: { data: unknown }) => void): void }
const wv2 = (w: unknown): WV2 | undefined => (w as { chrome?: { webview?: WV2 } }).chrome?.webview;

export function hasWebView2Host(w: unknown = globalThis): boolean { return typeof wv2(w)?.postMessage === 'function'; }

export function createWebView2Host(w: Window = window, onSafeArea?: (s: AppInfo['safeArea']) => void): RpcHost {
  const ch = wv2(w)!;
  const host = createRpcHost({ send: msg => { ch.postMessage(msg); } });
  ch.addEventListener('message', e => host.deliver(e.data));
  listenDomEvents(w, host, onSafeArea);
  return host;
}
