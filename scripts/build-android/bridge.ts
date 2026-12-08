import { createAndroidHost } from '../../packages/ui/src/bridge/android.ts';
import { HostCallError, timeoutFor } from '../../packages/ui/src/bridge/rpc.ts';
import type { AppInfo, HostBridge } from '../../packages/core/src/host.ts';
import './android.css';

export function detectHostKind() { return 'android'; }

export async function createHost(_kind: string, applySafeArea: (insets: AppInfo['safeArea']) => void) {
  const host = createAndroidHost(window, applySafeArea);
  const clearAll = bindClearAll(window);
  // The native marker is acknowledged when the core's reset notice reaches disk.
  let receipt: { id: string; reason: string } | undefined;
  host.store.clearAll = async () => {
    await clearAll();
    receipt = undefined;
  };
  host.on(event => {
    if (event.type === 'storageReset' && 'resetId' in event && typeof event.resetId === 'string') {
      receipt = { id: event.resetId, reason: event.reason };
    }
  });
  const compareAndSet = host.store.compareAndSet!; // Android advertises store-cas.
  host.store.compareAndSet = (name, rev, value) => {
    const archive = value as { storageReset?: { reason?: string } } | null;
    if (name === 'core_state' && receipt && archive?.storageReset?.reason === receipt.reason) {
      return compareAndSet(name, rev, { ...archive, _androidStorageReset: receipt.id });
    }
    return compareAndSet(name, rev, value);
  };
  watchFrameLoads(document, host);
  return host;
}

function bindClearAll(w: Window): () => Promise<void> {
  const op = 'store.clearAll';
  let sequence = 0;
  const connected = new Promise<MessagePort>(resolve => {
    function connect(event: MessageEvent) {
      if (event.source || event.data !== 'superjlu:port' || !event.ports?.[0]) return;
      w.removeEventListener('message', connect);
      resolve(event.ports[0]);
    }
    w.addEventListener('message', connect);
  });
  return () => new Promise<void>((resolve, reject) => {
    // The shared RPC bridge owns numeric IDs on this port.
    const id = `${op}:${++sequence}`;
    let port: MessagePort | undefined;
    let expired = false;
    function receive(event: MessageEvent) {
      const reply = JSON.parse(event.data);
      if (reply.id !== id) return;
      port!.removeEventListener('message', receive);
      clearTimeout(timer);
      if (reply.ok) resolve();
      else reject(new HostCallError(reply.error.code, reply.error.message, op));
    }
    const timer = setTimeout(() => {
      expired = true;
      port?.removeEventListener('message', receive);
      reject(new HostCallError('timeout', '宿主调用超时：' + op, op));
    }, timeoutFor(op, []));
    void connected.then(ready => {
      if (expired) return;
      port = ready;
      port.addEventListener('message', receive);
      port.postMessage(JSON.stringify({ id, op, args: [] }));
    });
  });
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
