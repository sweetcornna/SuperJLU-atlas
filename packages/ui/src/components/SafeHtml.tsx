// <SafeHtml>：远端 HTML（通知正文）在 sandbox iframe 里渲染。
// - sandbox 不含 allow-scripts（脚本、内联事件一律不执行），srcdoc 自带严格 CSP（default-src 'none'; img-src blob: data:）；
// - 父页先用惰性 DOMParser 再清洗一遍（纵深防御，核心已做白名单清洗）；
// - 图片：先经 loadImage(id) 取字节 → Blob → blob: URL 替换 src；取不到的图片隐藏，不会发出任何网络请求；
// - 样式用 adoptedStyleSheets 注入（不受 CSP 影响），高度随内容自适应，链接点击交给 onLink（只放行 http/https）。
import { useEffect, useRef, useState } from 'preact/hooks';
import { DROP_TAGS, FRAME_SANDBOX, frameCss, safeLink, srcdocFor } from './safehtml.ts';
import { scheme } from '../app/theme.ts';

export interface SafeHtmlProps {
  html: string;
  images?: { id: string; url: string }[];
  loadImage?: (id: string) => Promise<{ mime: string; data: string }>;
  onLink?: (url: string) => void;
  title?: string;
}

function b64Blob(mime: string, data: string): Blob {
  const bin = atob(data), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: /^image\/(png|jpe?g|gif|webp|bmp|avif)$/.test(mime) ? mime : 'application/octet-stream' });
}

export function sanitize(html: string, srcFor: (src: string) => string | null): string {
  const doc = new DOMParser().parseFromString('<!doctype html><body>' + html, 'text/html');
  for (const el of [...doc.body.querySelectorAll(DROP_TAGS.join(','))]) el.remove();
  for (const el of [...doc.body.querySelectorAll('*')]) {
    for (const a of [...el.attributes]) {
      const n = a.name.toLowerCase();
      if (n.startsWith('on') || n === 'style' || n === 'srcset' || n === 'formaction' || n === 'background' || n === 'ping') el.removeAttribute(a.name);
    }
    if (el.tagName === 'IMG') {
      const s = srcFor(el.getAttribute('src') ?? '');
      if (s) el.setAttribute('src', s); else { el.removeAttribute('src'); el.setAttribute('data-missing', ''); }
    } else if (el.hasAttribute('src')) el.removeAttribute('src');
    if (el.tagName === 'A') {
      const h = safeLink(el.getAttribute('href'));
      if (h) { el.setAttribute('href', h); el.setAttribute('rel', 'noopener noreferrer'); } else el.removeAttribute('href');
      el.removeAttribute('target');
    }
  }
  return doc.body.innerHTML;
}

export function SafeHtml({ html, images = [], loadImage, onLink, title = '正文' }: SafeHtmlProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [srcdoc, setSrcdoc] = useState<string | null>(null);
  const [height, setHeight] = useState(120);

  useEffect(() => {
    let dead = false;
    const urls: string[] = [];
    (async () => {
      const map = new Map<string, string>();
      if (loadImage) await Promise.all(images.map(async im => {
        try { const r = await loadImage(im.id); const u = URL.createObjectURL(b64Blob(r.mime, r.data)); urls.push(u); map.set(im.url, u); } catch { /* 取不到就隐藏 */ }
      }));
      if (!dead) setSrcdoc(srcdocFor(sanitize(html, s => map.get(s) ?? null)));
    })();
    return () => { dead = true; setTimeout(() => urls.forEach(u => URL.revokeObjectURL(u)), 0); };
  }, [html, images.map(i => i.id + i.url).join('|')]);

  // 主题变化时重新注入样式
  const theme = scheme.value;
  useEffect(() => { applyStyle(); }, [theme, srcdoc]);

  function applyStyle() {
    const doc = frame.current?.contentDocument, win = frame.current?.contentWindow as (Window & typeof globalThis) | null;
    if (!doc || !win || !doc.body) return;
    const cs = getComputedStyle(document.documentElement), v = (k: string) => cs.getPropertyValue(k).trim();
    const css = frameCss({ scheme: theme, ink: v('--ink'), ink2: v('--ink2'), line: v('--line'), accent: v('--accent'), surface: v('--surface'), font: v('--font-sans'), serif: v('--font-serif') });
    try { const sheet = new win.CSSStyleSheet(); sheet.replaceSync(css); doc.adoptedStyleSheets = [sheet]; } catch { /* 旧引擎：保持无样式但安全 */ }
    setHeight(Math.ceil(doc.documentElement.scrollHeight));
  }

  function onLoad() {
    const doc = frame.current?.contentDocument;
    if (!doc) return;
    applyStyle();
    doc.addEventListener('click', e => {
      const a = (e.target as Element | null)?.closest?.('a');
      if (!a) return;
      e.preventDefault();
      const h = safeLink(a.getAttribute('href'));
      if (h) onLink?.(h);
    });
    const ro = new ResizeObserver(() => setHeight(Math.ceil(doc.documentElement.scrollHeight)));
    ro.observe(doc.body);
    for (const img of doc.images) img.addEventListener('load', () => setHeight(Math.ceil(doc.documentElement.scrollHeight)));
  }

  if (srcdoc === null) return <div class="safehtml-loading" aria-busy="true" />;
  return <iframe ref={frame} class="safehtml" title={title} sandbox={FRAME_SANDBOX} srcdoc={srcdoc} referrerpolicy="no-referrer" onLoad={onLoad} style={{ height: height + 'px' }} />;
}
