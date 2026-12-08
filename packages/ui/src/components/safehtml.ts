// SafeHtml 的纯函数部分：srcdoc 模板与 CSP（node --test 可测）。DOM 清洗在 SafeHtml.tsx（浏览器里用惰性 DOMParser）。

/** iframe 内文档自带的 CSP：不允许任何脚本、外链、字体、表单；图片只允许 blob:/data:。 */
export const FRAME_CSP = "default-src 'none'; img-src blob: data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'";
/** sandbox 不含 allow-scripts / allow-forms / allow-popups / allow-top-navigation；allow-same-origin 只为让父页注入样式、量高度、拦截链接。 */
export const FRAME_SANDBOX = 'allow-same-origin';

export function srcdocFor(bodyHtml: string, lang = 'zh-CN'): string {
  return '<!doctype html><html lang="' + lang + '"><head><meta charset="utf-8">'
    + '<meta http-equiv="Content-Security-Policy" content="' + FRAME_CSP + '">'
    + '<meta name="referrer" content="no-referrer"><meta name="color-scheme" content="light dark">'
    + '</head><body>' + bodyHtml + '</body></html>';
}

/** 只放行 http(s) 外链；其它（javascript:、data:、file: …）一律忽略。 */
export function safeLink(href: string | null | undefined): string | null {
  if (!href) return null;
  try { const u = new URL(href); return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null; } catch { return null; }
}

/** 解析前改名的属性前缀：改名后的属性在清洗时一律删除。 */
export const NEUTRAL_PREFIX = 'data-sj-';
const RAWTEXT = /^(?:script|style|textarea|title|xmp|iframe|noembed|noframes|noscript)$/;
const isSpace = (c: string) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f';
/**
 * 解析前把标签里的 on* 与 style 属性改名为 data-sj-*。原因：在父页上下文里解析（即使是惰性的 <template>），
 * Chrome 稳定版会按父页 CSP 对内联事件属性上报 script-src-attr 违规，WebKit 会对 style="" 上报 style-src-attr
 * 违规——不执行，但会产生违规报告与控制台错误。改名只影响上报，安全性仍由解析后的属性白名单保证（漏改的 on* 照样删除）。
 * 单遍线性扫描（无回溯正则，输入来自学校服务器，不能有 ReDoS）；跳过注释与原始文本元素的内容。
 */
export function neutralizeAttrs(html: string): string {
  let out = '', i = 0;
  const n = html.length;
  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt < 0) { out += html.slice(i); break; }
    out += html.slice(i, lt);
    i = lt;
    if (html.startsWith('<!--', i)) { const e = html.indexOf('-->', i + 4); const end = e < 0 ? n : e + 3; out += html.slice(i, end); i = end; continue; }
    const c = html.charCodeAt(i + 1);
    if (!((c >= 65 && c <= 90) || (c >= 97 && c <= 122))) { out += '<'; i++; continue; }
    // 标签名
    let j = i + 1;
    while (j < n && !isSpace(html[j]!) && html[j] !== '/' && html[j] !== '>') j++;
    const tag = html.slice(i + 1, j).toLowerCase();
    out += html.slice(i, j);
    // 属性
    while (j < n && html[j] !== '>') {
      if (isSpace(html[j]!) || html[j] === '/') { out += html[j]; j++; continue; }
      let k = j + (html[j] === '=' ? 1 : 0);
      while (k < n && !isSpace(html[k]!) && html[k] !== '/' && html[k] !== '>' && html[k] !== '=') k++;
      const name = html.slice(j, k), low = name.toLowerCase();
      out += low.startsWith('on') || low === 'style' ? NEUTRAL_PREFIX + name : name;
      j = k;
      let s = j;
      while (s < n && isSpace(html[s]!)) s++;
      if (html[s] !== '=') continue;
      s++;
      while (s < n && isSpace(html[s]!)) s++;
      const q = html[s];
      let e = s;
      if (q === '"' || q === "'") { e = html.indexOf(q, s + 1); e = e < 0 ? n : e + 1; }
      else while (e < n && !isSpace(html[e]!) && html[e] !== '>') e++;
      out += html.slice(j, e);
      j = e;
    }
    if (j < n) { out += '>'; j++; }
    i = j;
    if (tag === 'plaintext') { out += html.slice(i); break; }
    if (RAWTEXT.test(tag)) {
      // 原始文本：内容不是标签，原样保留到对应的结束标签
      let close = i;
      for (;;) { close = html.indexOf('</', close); if (close < 0 || html.slice(close + 2, close + 2 + tag.length).toLowerCase() === tag) break; close += 2; }
      const end = close < 0 ? n : close;
      out += html.slice(i, end);
      i = end;
    }
  }
  return out;
}

/** 清洗时直接移除的元素（连同内容）。 */
export const DROP_TAGS = ['script', 'style', 'link', 'meta', 'base', 'iframe', 'frame', 'frameset', 'object', 'embed', 'form', 'input', 'button', 'textarea', 'select', 'template', 'svg', 'math', 'noscript', 'video', 'audio', 'source', 'track', 'canvas', 'portal', 'area', 'map', 'applet', 'param', 'image'];

/** 注入 iframe 的排版样式（颜色取父页 token 的当前值）。 */
export function frameCss(v: Record<string, string>): string {
  return `:root{color-scheme:${v.scheme};--ink:${v.ink};--ink2:${v.ink2};--line:${v.line};--accent:${v.accent};--surface:${v.surface}}
html{background:transparent;overflow-y:hidden}body{display:flow-root;margin:0;color:var(--ink);font:${v.size ?? '15px'}/1.7 ${v.font};word-break:break-word;overflow-wrap:anywhere}
h1,h2,h3,h4{font-family:${v.serif};font-weight:500;line-height:1.35;margin:1.2em 0 .5em}h1{font-size:1.4em}h2{font-size:1.25em}h3{font-size:1.1em}
p,ul,ol,table,blockquote{margin:0 0 .9em}ul,ol{padding-left:1.4em}a{color:inherit}a[data-href]{color:var(--accent);text-decoration:underline;text-underline-offset:2px;cursor:pointer}
img{max-width:100%;height:auto;border-radius:8px;display:block;margin:.6em 0}img[data-missing]{display:none}
table{border-collapse:collapse;width:100%;font-size:.92em;display:block;overflow-x:auto}td,th{border:1px solid var(--line);padding:6px 8px;text-align:left;vertical-align:top}
blockquote{border-left:3px solid var(--line);padding-left:12px;color:var(--ink2)}hr{border:0;border-top:1px solid var(--line);margin:1.2em 0}
body>:first-child{margin-top:0}body>:last-child{margin-bottom:0}`;
}
