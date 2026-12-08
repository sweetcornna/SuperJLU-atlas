// 核心 html/entities.ts（HTML5 命名字符引用全表：原始 35 KB，brotli 约 10 KB，在真实核心的启动闭包里）的 WebView 替身（UI4-P2-4）。
// WebView 自带完整的 HTML 解析器，内置的就是同一张表：把 "&名字" 交给 <textarea> 的 RCDATA 解析（不建元素、不执行脚本）即可得到值。
// 核心只这样用这张表：Object.prototype.hasOwnProperty.call(named, name) 与 named[name]——构建期 entitiesPlugin 逐处校验，用法变了就让构建失败。
// 成员判定（与原表逐键等价，test/e2e/entities.test.mjs 在 Chromium 与 WebKit 上对全部 2231 个键和随机名字做差分）：
//   - 不带分号：只有 HTML 规定的 legacy 名字（构建期从原表抽出，随核心更新）；值取"&名字;"的解析结果；
//   - 带分号：解析结果 ≠ 原文，且不是"只匹配到一个 legacy 前缀、其余原样保留"（那样结果长度 > 1 且以 ; 结尾）。
// 只在有 DOM 的环境里用（WebView 主线程）；CLI / MCP 用的 core.iife.js 另行构建，仍带完整表。
const NAME = /^[a-zA-Z][a-zA-Z0-9]{0,31};?$/;

export function createNamed(legacyNames: string): Readonly<Record<string, string>> {
  const legacy = new Set(legacyNames.split(' '));
  const cache = new Map<string, string | null>();
  let ta: HTMLTextAreaElement | undefined;
  const decode = (s: string) => { ta ??= document.createElement('textarea'); ta.innerHTML = s; return ta.value; };
  const lookup = (k: PropertyKey): string | undefined => {
    if (typeof k !== 'string' || !NAME.test(k)) return undefined;
    let v = cache.get(k);
    if (v === undefined) {
      if (k.endsWith(';')) { const d = decode('&' + k); v = d !== '&' + k && !(d.length > 1 && d.endsWith(';')) ? d : null; }
      else v = legacy.has(k) ? decode('&' + k + ';') : null;
      if (cache.size < 4096) cache.set(k, v);
    }
    return v ?? undefined;
  };
  return new Proxy(Object.create(null) as Record<string, string>, {
    get: (_t, k) => lookup(k),
    has: (_t, k) => lookup(k) !== undefined,
    getOwnPropertyDescriptor: (_t, k) => { const v = lookup(k); return v === undefined ? undefined : { value: v, writable: false, enumerable: true, configurable: true }; },
    ownKeys: () => [],
    set: () => false, defineProperty: () => false, deleteProperty: () => false,
  });
}
