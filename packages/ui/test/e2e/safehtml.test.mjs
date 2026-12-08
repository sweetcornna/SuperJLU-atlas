// <SafeHtml>：Chromium 与 WebKit 都要过——脚本/内联事件不执行、图片经 blob: 显示、外链图片与跟踪像素不加载、只放行 http(s) 链接。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, canLaunch, startServer, UI } from './helpers.mjs';
import { rng } from '../unit/prng.ts';

// 模糊语料：随机拼接危险/普通标签、属性、协议、引号与分隔符变体、注释、错误嵌套，种子可复现（SJ_FUZZ_SEED、SJ_FUZZ_N）。
const TAGS = ['a', 'area', 'map', 'img', 'script', 'style', 'iframe', 'svg', 'math', 'form', 'input', 'button', 'meta', 'base', 'link', 'object', 'embed', 'video', 'audio', 'source', 'p', 'div', 'span', 'table', 'td', 'b', 'details', 'template', 'noscript', 'marquee', 'frame', 'frameset', 'portal', 'image', 'select', 'textarea', 'title', 'xmp', 'plaintext', 'noembed', 'iframe srcdoc="<script>parent.__pwned=9</script>"'];
const ATTRS = ['onclick', 'onerror', 'onload', 'ONMOUSEOVER', 'style', 'href', 'src', 'srcset', 'action', 'formaction', 'xlink:href', 'poster', 'background', 'ping', 'usemap', 'data', 'target', 'download', 'http-equiv', 'content', 'srcdoc', 'title', 'class', 'id', 'lang'];
const VALS = ['javascript:parent.__pwned=1', 'JaVaScRiPt:parent.__pwned=1', '&#106;avascript:parent.__pwned=1', ' javascript:parent.__pwned=1', 'https://evil.example.invalid/x', '//evil.example.invalid/x', 'data:text/html,<script>parent.__pwned=1</script>', 'vbscript:x', 'ok', 'x" onerror="parent.__pwned=1', "x' onload='parent.__pwned=1", 'background:url(https://evil.example.invalid/bg)', '0;url=https://evil.example.invalid/', 'http://ok.example.invalid/?a=1&b=2', 'refresh'];
const SEPS = [' ', '/', '\n', '\t', ' /'];
function hostile(r) {
  const pick = a => a[Math.floor(r() * a.length)];
  let s = '';
  const depth = 1 + Math.floor(r() * 6);
  const open = [];
  for (let i = 0; i < depth * 3; i++) {
    const roll = r();
    if (roll < 0.45) {
      const tag = pick(TAGS);
      let attrs = '';
      for (let k = Math.floor(r() * 4); k > 0; k--) {
        const q = pick(['"', "'", '']);
        attrs += pick(SEPS) + pick(ATTRS) + (r() < 0.9 ? '=' + q + pick(VALS) + q : '');
      }
      s += '<' + (r() < 0.2 ? tag.toUpperCase() : tag) + attrs + (r() < 0.1 ? '/' : '') + '>';
      open.push(tag.split(' ')[0]);
    } else if (roll < 0.65 && open.length) s += '</' + (r() < 0.8 ? open.pop() : pick(TAGS).split(' ')[0]) + '>';
    else if (roll < 0.72) s += pick(['<!--', '-->', '<![CDATA[', ']]>', '<!-- <script>parent.__pwned=2</script> -->', '</p>', '<', '>']);
    else s += pick(['正文', 'parent.__pwned=3', '&lt;script&gt;', ' ', 'text']);
  }
  return s;
}

let srv;
before(async () => {
  const out = join(UI, 'dist/__harness');
  mkdirSync(out, { recursive: true });
  await build({ entryPoints: [join(UI, 'test/e2e/fixtures/safehtml-harness.tsx')], outfile: join(out, 'h.js'), bundle: true, format: 'esm', jsx: 'automatic', jsxImportSource: 'preact', logLevel: 'silent', define: { __SJ_DEV__: 'false', __SJ_VERSION__: '"test"' } });
  const csp = readFileSync(join(UI, 'src/index.html'), 'utf8').match(/<meta http-equiv="Content-Security-Policy"[^>]*>/)[0];
  writeFileSync(join(out, 'index.html'), `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">${csp}<link rel="icon" href="data:,"><link rel="stylesheet" href="./h.css"><script type="module" src="./h.js"></script></head><body><div id="app"></div></body></html>`);
  srv = await startServer();
});
after(async () => { await srv?.close(); });

for (const kind of ['chromium', 'webkit']) {
  test(`SafeHtml 安全渲染（${kind}）`, { timeout: 60_000 }, async t => {
    if (!(await canLaunch(kind))) { t.skip(kind + ' 内核未安装（npx playwright install ' + kind + '）'); return; }
    const browser = await launch(kind);
    t.after(() => browser.close());
    const page = await browser.newPage();
    // 外部请求：SafeHtml 框里一个都不许有；未清洗的裸框里允许“被 CSP 拦下（errorText=csp）”的尝试，但不许真正发出
    const external = [], rawAttempts = [], rawFailed = new Map();
    const isExt = u => !u.startsWith(srv.url) && !/^(data|blob|about):/.test(u);
    page.on('request', r => { if (!isExt(r.url())) return; (r.frame().name() === 'raw' ? rawAttempts : external).push(r.url()); });
    page.on('requestfailed', r => { if (isExt(r.url())) rawFailed.set(r.url(), r.failure()?.errorText); });
    page.on('requestfinished', r => { if (isExt(r.url())) external.push('FINISHED ' + r.url()); });
    // 记录违规来自哪个文档：裸框（id=raw）里的违规是预期的拦截，不算 SafeHtml 的问题
    await page.addInitScript(() => document.addEventListener('securitypolicyviolation', e => {
      const fe = e.target?.ownerDocument?.defaultView?.frameElement;
      (window.__csp ??= []).push({ d: e.violatedDirective, where: fe ? (fe.id || fe.className) : 'top' });
    }, true));
    const step = s => process.env.SJ_DEBUG && console.log('[' + kind + '] ' + s);
    page.on('console', m => step('console ' + m.type() + ' ' + m.text()));
    await page.goto(srv.url + '__harness/index.html');
    step('loaded');
    const frame = page.frameLocator('iframe.safehtml');
    await frame.locator('h2').waitFor();
    await page.waitForFunction(() => { const d = document.querySelector('iframe.safehtml')?.contentDocument; const im = d?.querySelector('img[src^="blob:"]'); return im && im.complete && im.naturalWidth === 1; });
    step('img ok');
    const r = await page.evaluate(() => {
      const f = document.querySelector('iframe.safehtml'), d = f.contentDocument;
      return {
        sandbox: f.getAttribute('sandbox'), csp: d.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '',
        dangerous: d.querySelectorAll('script,style,iframe,form,input,svg').length,
        onAttrs: [...d.querySelectorAll('*')].flatMap(e => [...e.attributes].map(a => a.name)).filter(n => n.startsWith('on') || n === 'style'),
        imgs: [...d.images].map(i => i.getAttribute('src') ?? 'missing'), height: f.getBoundingClientRect().height,
        styled: getComputedStyle(d.body).fontSize, hrefs: d.querySelectorAll('[href]').length, links: [...d.querySelectorAll('[data-href]')].map(a => a.getAttribute('data-href')),
      };
    });
    assert.equal(r.sandbox, 'allow-same-origin');
    assert.match(r.csp, /default-src 'none'/);
    assert.equal(r.dangerous, 0);
    assert.deepEqual(r.onAttrs, []);
    assert.equal(r.imgs.filter(s => s.startsWith('blob:')).length, 1, '映射的图片换成 blob:');
    assert.ok(!r.imgs.some(s => /^https?:/.test(s)), '没有任何外链图片');
    assert.equal(r.hrefs, 0, '框内没有任何可导航的 href');
    assert.deepEqual(r.links, ['https://example.invalid/page'], 'javascript: 链接被丢弃，只保留 https');
    assert.equal(r.styled, '15px', '排版样式经 adoptedStyleSheets 注入');
    assert.ok(r.height > 100, '高度随内容自适应：' + r.height);
    step('evaluated');
    await frame.getByText('安全链接').click();
    await frame.getByText('坏链接').click();
    const inline = await page.evaluate(() => window.__links.length);
    step('inline clicks → ' + inline);
    if (kind === 'chromium') assert.equal(inline, 1, 'Blink：框内点击被拦截交给 onLink');
    await page.locator('.safehtml-link', { hasText: '安全链接' }).click();
    assert.equal((await page.evaluate(() => window.__links)).at(-1), 'https://example.invalid/page', '「文中链接」在两种内核都可用');
    assert.equal(await page.locator('.safehtml-link').count(), 1);
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => window.__pwned), 0, '恶意脚本一个都没执行（含未清洗的裸 iframe）');
    assert.deepEqual(external, [], 'SafeHtml 没有发出任何外部请求');
    for (const u of rawAttempts) assert.equal(rawFailed.get(u), kind === 'chromium' ? 'csp' : rawFailed.get(u), '裸框的外部请求被 CSP 拦下：' + u);
    step('raw attempts ' + JSON.stringify([...rawFailed]));
    const viol = await page.evaluate(() => window.__csp ?? []);
    step('csp ' + JSON.stringify(viol));
    assert.deepEqual(viol.filter(v => v.where !== 'raw'), [], '父页面与 SafeHtml 框都没有 CSP 违规');
  });
}

for (const kind of ['chromium', 'webkit']) {
  test(`sanitize 模糊测试：随机恶意 HTML 清洗后再解析，不剩危险标签、事件、样式或任何可加载/可导航的 URL（${kind}）`, { timeout: 120_000 }, async t => {
    if (!(await canLaunch(kind))) { t.skip(kind + ' 内核未安装'); return; }
    const browser = await launch(kind);
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.goto(srv.url + '__harness/index.html?noraw');
    await page.waitForFunction(() => typeof window.__sanitize === 'function');
    const seed = +(process.env.SJ_FUZZ_SEED ?? 20261208), n = +(process.env.SJ_FUZZ_N ?? 1500);
    const r = rng(seed), corpus = Array.from({ length: n }, () => hostile(r));
    const bad = await page.evaluate(({ corpus, drop }) => {
      const out = [];
      for (const [i, html] of corpus.entries()) {
        const res = window.__sanitize(html, s => (s === 'ok' ? 'blob:ok' : null));
        // 再解析一遍（srcdoc 也会重新解析），检查的是浏览器最终看到的 DOM
        const tpl = document.createElement('template');
        tpl.innerHTML = res.html;
        const probs = [];
        for (const el of tpl.content.querySelectorAll('*')) {
          const tag = el.localName;
          if (drop.includes(tag)) probs.push('tag ' + tag);
          for (const a of el.attributes) {
            const nm = a.name.toLowerCase();
            // 按浏览器真正会解释的属性名精确判断（随机语料会造出 "background:url(https:" 这类无害的怪名字）
            const urlish = /^(href|.*:href|src|srcset|lowsrc|dynsrc|action|formaction|poster|background|ping|data|usemap|codebase|srcdoc|http-equiv|style)$/.test(nm);
            if ((nm.startsWith('on') || urlish) && !(tag === 'img' && nm === 'src' && a.value === 'blob:ok')) probs.push(tag + '[' + nm + '=' + a.value.slice(0, 40) + ']');
            if (nm === 'data-href' && !/^https?:\/\//i.test(a.value)) probs.push('data-href ' + a.value.slice(0, 40));
          }
        }
        if (res.links.some(l => !/^https?:\/\//i.test(l.href))) probs.push('link ' + JSON.stringify(res.links));
        if (probs.length) out.push({ i, html: html.slice(0, 200), probs: probs.slice(0, 4) });
        if (out.length >= 5) break;
      }
      return out;
    }, { corpus, drop: (await import('../../src/components/safehtml.ts')).DROP_TAGS });
    await page.waitForTimeout(100);
    assert.deepEqual(bad, [], `种子 ${seed}，${n} 例`);
    assert.equal(await page.evaluate(() => window.__pwned), 0, '清洗过程中没有任何脚本执行（template 内容惰性）');
  });
}
