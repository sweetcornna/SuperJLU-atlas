// Apple（WKWebView）与 Linux（WebKitGTK ≥ 2.40）：window.webkit.messageHandlers.superjlu.postMessage(msg) 返回 Promise。
// 原生用 WKScriptMessageHandlerWithReply / webkit_user_content_manager_register_script_message_handler_with_reply 回复。
import { createRpcHost, listenDomEvents, type RpcHost } from './rpc.ts';
import type { AppInfo } from '../types.ts';

interface WebkitWindow { webkit?: { messageHandlers?: Record<string, { postMessage(m: unknown): Promise<unknown> } | undefined> } }

export function hasWebkitHost(w: unknown = globalThis): boolean {
  return typeof (w as WebkitWindow).webkit?.messageHandlers?.superjlu?.postMessage === 'function';
}

export function createWebkitHost(w: Window = window, onSafeArea?: (s: AppInfo['safeArea']) => void): RpcHost {
  const handler = (w as unknown as WebkitWindow).webkit!.messageHandlers!.superjlu!;
  const host = createRpcHost({ send: msg => handler.postMessage(msg) });
  listenDomEvents(w, host, onSafeArea);
  return host;
}
