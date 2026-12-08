// 运行时识别宿主并创建对应的 HostBridge 适配器。
import type { AppInfo, HostBridge } from '../types.ts';
import { hasWebkitHost, createWebkitHost } from './webkit.ts';
import { hasAndroidHost, createAndroidHost } from './android.ts';
import { hasWebView2Host, createWebView2Host } from './webview2.ts';

export type HostKind = 'webkit' | 'android' | 'webview2' | 'mock';

export function detectHostKind(w: Window = window): HostKind {
  if (hasWebkitHost(w)) return 'webkit';
  if (hasWebView2Host(w)) return 'webview2';
  if (hasAndroidHost(w.navigator.userAgent)) return 'android';
  return 'mock';
}

/** mock 宿主按需加载（生产宿主不下载这段代码）。 */
export async function createHost(kind: HostKind, onSafeArea?: (s: AppInfo['safeArea']) => void): Promise<HostBridge> {
  switch (kind) {
    case 'webkit': return createWebkitHost(window, onSafeArea);
    case 'webview2': return createWebView2Host(window, onSafeArea);
    case 'android': return createAndroidHost(window, onSafeArea);
    default: return (await import('./mock.ts')).createMockHost();
  }
}
