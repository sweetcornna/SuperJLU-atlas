// 页面样式按需注入：页面模块 `import css from './x.css' with { type: 'text' }` 后调用 adoptCss(id, css)。
// 为什么不在 main.tsx 里 import：那样会进首屏（课表首屏预算 45 KB），而 esbuild 不会为懒加载块自动注入 CSS。
// 构造样式表（CSSStyleSheet + adoptedStyleSheets）不受 CSP style-src 约束，不需要 'unsafe-inline'；
// 不支持构造样式表的旧 WebKit（iOS 16.0–16.3）退化为向同源 main.css 的样式表逐条 insertRule（CSSOM 同样不受 CSP 限制）。
// 构建脚本统一的按页 CSS 方案落地后，把每页的这两行换成 `import './x.css'` 即可，CSS 文件本身不用改。

const adopted = new Set<string>();

/** 按顶层花括号切分规则（@media 等块整体作为一条）；先去掉注释。CSS 里不要在字符串中写花括号。 */
export function splitRules(css: string): string[] {
  const src = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out: string[] = [];
  let depth = 0, start = 0;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === '{') depth++;
    else if (ch === '}' && depth > 0 && --depth === 0) { const r = src.slice(start, i + 1).trim(); if (r) out.push(r); start = i + 1; }
  }
  return out;
}

export function adoptCss(id: string, css: string): void {
  if (adopted.has(id) || typeof document === 'undefined') return;
  adopted.add(id);
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    return;
  } catch { /* 旧引擎：走 insertRule */ }
  const host = [...document.styleSheets].reverse().find(s => { try { return !!s.cssRules; } catch { return false; } });
  if (!host) return;
  for (const rule of splitRules(css)) { try { host.insertRule(rule, host.cssRules.length); } catch { /* 跳过引擎不认识的规则 */ } }
}
