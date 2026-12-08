// <SafeHtml>：远端 HTML（通知正文）在 sandbox iframe 里渲染。
// - sandbox 不含 allow-scripts（脚本、内联事件一律不执行），srcdoc 自带严格 CSP（default-src 'none'; img-src blob: data:）；
// - 父页先用惰性 DOMParser 再清洗一遍（纵深防御，核心已做白名单清洗）；
// - 图片：先经 loadImage(id) 取字节 → Blob → blob: URL 替换 src；取不到的图片隐藏，不会发出任何网络请求；
// - 样式用 adoptedStyleSheets 注入（不受 CSP 影响），高度随内容自适应；
// - 链接：框内 <a> 一律去掉 href（框内永远不发生导航），改成 data-href；Blink 里点击框内链接交给 onLink；
//   WebKit 对禁用脚本的框不派发任何 JS 监听器（实测），所以框下方另列「文中链接」按钮，两种内核都能打开（只放行 http/https）。
import { useEffect, useRef, useState } from 'preact/hooks';
import { DROP_TAGS, FRAME_SANDBOX, NEUTRAL_PREFIX, frameCss, neutralizeAttrs, safeLink, srcdocFor } from './safehtml.ts';
import { scheme } from '../app/theme.ts';
import { info } from '../app/context.ts';
import { textSize } from '../app/fontScale.ts';
import { hostScale } from '../app/textScale.ts';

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

export interface SafeLinkItem { href: string; text: string }
/** 一律删除的属性（除 img 的 src 经 srcFor 映射、a 的 href 转 data-href 外）：事件、样式、所有可能触发加载或导航的 URL 属性。 */
const STRIP_ATTRS = new Set(['style', 'src', 'srcset', 'href', 'xlink:href', 'action', 'formaction', 'background', 'ping', 'poster', 'srcdoc', 'data', 'codebase', 'cite', 'longdesc', 'lowsrc', 'dynsrc', 'usemap', 'manifest', 'icon', 'target', 'download', 'rel', 'http-equiv']);
export function sanitize(html: string, srcFor: (src: string) => string | null): { html: string; links: SafeLinkItem[] } {
  const links: SafeLinkItem[] = [];
  // <template> 内容是惰性的（不加载图片、不跑脚本）。但在父页上下文里解析时，WebKit 会对 style="" 上报 style-src-attr、
  // Chrome 稳定版会对 on* 上报 script-src-attr 违规（DOMParser / createHTMLDocument / template 实测都一样），
  // 所以先把标签里的 on* / style 属性改名为 data-sj-*（neutralizeAttrs），解析后整体删除。
  const tpl = document.createElement('template');
  tpl.innerHTML = neutralizeAttrs(html);
  const doc = { body: tpl.content };
  for (const el of [...doc.body.querySelectorAll(DROP_TAGS.join(','))]) el.remove();
  for (const el of [...doc.body.querySelectorAll('*')]) {
    const img = el.tagName === 'IMG' ? el.getAttribute('src') ?? '' : null;
    const href = el.tagName === 'A' ? el.getAttribute('href') : null;
    for (const a of [...el.attributes]) {
      const n = a.name.toLowerCase();
      if (n.startsWith('on') || n.startsWith(NEUTRAL_PREFIX) || STRIP_ATTRS.has(n) || n.endsWith(':href')) el.removeAttribute(a.name);
    }
    if (img !== null) {
      const s = srcFor(img);
      if (s) el.setAttribute('src', s); else el.setAttribute('data-missing', '');
    }
    if (el.tagName === 'A') {
      const h = safeLink(href);
      if (h) {
        el.setAttribute('data-href', h);
        el.setAttribute('title', h);
        if (!links.some(l => l.href === h)) links.push({ href: h, text: (el.textContent ?? '').trim().slice(0, 80) || h });
      }
    }
  }
  const out = document.createElement('div');
  out.append(tpl.content);
  return { html: out.innerHTML, links };
}

const hostOf = (u: string) => { try { return new URL(u).host; } catch { return ''; } };

export function SafeHtml({ html, images = [], loadImage, onLink, title = '正文' }: SafeHtmlProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [srcdoc, setSrcdoc] = useState<string | null>(null);
  const [links, setLinks] = useState<SafeLinkItem[]>([]);
  const [height, setHeight] = useState(120);

  useEffect(() => {
    let dead = false;
    const urls: string[] = [];
    (async () => {
      const map = new Map<string, string>();
      if (loadImage) await Promise.all(images.map(async im => {
        try { const r = await loadImage(im.id); const u = URL.createObjectURL(b64Blob(r.mime, r.data)); urls.push(u); map.set(im.url, u); } catch { /* 取不到就隐藏 */ }
      }));
      if (dead) return;
      const clean = sanitize(html, s => map.get(s) ?? null);
      setLinks(clean.links);
      setSrcdoc(srcdocFor(clean.html));
    })();
    return () => { dead = true; setTimeout(() => urls.forEach(u => URL.revokeObjectURL(u)), 0); };
  }, [html, images.map(i => i.id + i.url).join('|')]);

  // 主题或字号变化时重新注入样式（iframe 是独立文档，rem 不跟父页走：正文 1× 时 15px，按父页根字号的倍率换算成像素传进去；UI4-P2-5）
  const theme = scheme.value;
  const scale = textSize.value + ':' + hostScale(info.value);
  useEffect(() => { applyStyle(); }, [theme, srcdoc, scale]);

  function applyStyle() {
    const doc = frame.current?.contentDocument, win = frame.current?.contentWindow as (Window & typeof globalThis) | null;
    if (!doc || !win || !doc.body) return;
    const cs = getComputedStyle(document.documentElement), v = (k: string) => cs.getPropertyValue(k).trim();
    const css = frameCss({ scheme: theme, ink: v('--ink'), ink2: v('--ink2'), line: v('--line'), accent: v('--accent'), surface: v('--surface'), font: v('--font-sans'), serif: v('--font-serif'), size: (parseFloat(cs.fontSize) || 16) * 15 / 16 + 'px' });
    try { const sheet = new win.CSSStyleSheet(); sheet.replaceSync(css); doc.adoptedStyleSheets = [sheet]; } catch { /* 旧引擎：保持无样式但安全 */ }
    setHeight(Math.ceil(doc.documentElement.scrollHeight));
  }

  function onLoad() {
    const doc = frame.current?.contentDocument;
    if (!doc) return;
    applyStyle();
    doc.addEventListener('click', e => {
      const a = (e.target as Element | null)?.closest?.('[data-href]');
      const h = a && safeLink(a.getAttribute('data-href'));
      if (h) { e.preventDefault(); onLink?.(h); }
    });
    // 高度跟随 body 尺寸（图片晚到、字号变化都会触发）。不要给框内节点挂监听器：框没有 allow-scripts，
    // WebKit 不执行父页挂在框内节点上的监听器，还会在控制台报「Blocked script execution」（img load 曾经因此偶发报错）
    const ro = new ResizeObserver(() => setHeight(Math.ceil(doc.documentElement.scrollHeight)));
    ro.observe(doc.body);
  }

  if (srcdoc === null) return <div class="safehtml-loading" aria-busy="true" />;
  return (
    <div class="safehtml-wrap">
      <iframe ref={frame} class="safehtml" title={title} sandbox={FRAME_SANDBOX} srcdoc={srcdoc} referrerpolicy="no-referrer" onLoad={onLoad} style={{ height: height + 'px' }} />
      {links.length > 0 && onLink && (
        <div class="safehtml-links">
          <span class="t-footnote ink3">文中链接</span>
          {links.map(l => (
            <button type="button" class="safehtml-link" onClick={() => onLink(l.href)}>
              <span class="safehtml-link-text">{l.text}</span><span class="t-footnote ink3">{hostOf(l.href)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
