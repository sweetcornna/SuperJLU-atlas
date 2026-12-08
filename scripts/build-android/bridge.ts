import { createAndroidHost } from '../../packages/ui/src/bridge/android.ts';
import type { AppInfo, HostBridge } from '../../packages/core/src/host.ts';
import './android.css';

export function detectHostKind() { return 'android'; }

export async function createHost(_kind: string, applySafeArea: (insets: AppInfo['safeArea']) => void) {
  const host = createAndroidHost(window, applySafeArea);
  watchFrameLoads(document, host);
  return host;
}

// Chromium can block an iframe's navigation under CSP before WebView sees it. Hand off clicked links
// while the frame still has its local document. The native interceptor still blocks external resources.
function watchFrameLoads(doc: Document, host: HostBridge) {
  doc.addEventListener('load', event => {
    const frame = event.target as HTMLIFrameElement;
    if (frame.tagName === 'IFRAME' && frame.contentDocument) attachFrame(frame.contentDocument, host);
  }, true);
}

function attachFrame(doc: Document, host: HostBridge) {
  watchFrameLoads(doc, host);
  doc.querySelectorAll('iframe').forEach(frame => {
    if (frame.contentDocument) attachFrame(frame.contentDocument, host);
  });
  doc.addEventListener('click', event => {
    const link = (event.target as Element | null)?.closest<HTMLAnchorElement | HTMLAreaElement>('a[href], area[href]');
    if (!link || link.origin === location.origin) return;
    event.preventDefault();
    if (link.protocol === 'https:' || link.protocol === 'http:') void host.open.url(link.href).catch(() => {});
  }, true);
}
