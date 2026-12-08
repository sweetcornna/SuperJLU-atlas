// UI 自己的 CSP（dist/index.html 的 meta）：子框只能是同源（frame-src 回落到 default-src 'self'），不放行 blob:/data:。
// 同源且能跑脚本的 blob: 子框在 WKWebView 上能拿到父页的桥 handler（Apple 外壳审查 P3-1），所以除了检查字符串，
// 还在 Chromium / WebKit 里实际插一个 blob: iframe，确认被 CSP 拦下；SafeHtml 的 srcdoc 子框（sandbox 无 allow-scripts）不受影响。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { launch, canLaunch, startServer, open, UI } from './helpers.mjs';

let browsers = [], srv;
before(async () => { browsers.push(['chromium', await launch()]); if (await canLaunch('webkit')) browsers.push(['webkit', await launch('webkit')]); srv = await startServer(); });
after(async () => { for (const [, b] of browsers) await b.close(); await srv?.close(); });

/** 'a b; c d' → { a: ['b'], c: ['d'] } */
const parse = csp => Object.fromEntries(csp.split(';').map(s => s.trim().split(/\s+/)).filter(p => p[0]).map(([k, ...v]) => [k.toLowerCase(), v]));

test('CSP 字符串：子框策略（frame-src → child-src → default-src）不含 blob:、data:、通配；脚本只许同源', async () => {
  const html = await readFile(join(UI, 'dist/index.html'), 'utf8');
  const m = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/);
  assert.ok(m, 'dist/index.html 缺少 CSP meta');
  const d = parse(m[1]);
  const frame = d['frame-src'] ?? d['child-src'] ?? d['default-src'];
  assert.ok(frame, '没有可用的子框策略');
  for (const bad of ['blob:', 'data:', '*', 'filesystem:']) assert.ok(!frame.includes(bad), '子框策略含 ' + bad + '：' + frame.join(' '));
  for (const k of ['frame-src', 'child-src']) assert.ok(!(d[k] ?? []).includes('blob:'), k + ' 含 blob:');
  assert.deepEqual(d['script-src'], ["'self'"]);
});

test('运行时：blob: iframe 被 CSP 拦下（Chromium / WebKit）', async () => {
  for (const [name, browser] of browsers) {
    const { page, ctx } = await open(browser, srv.url, { platform: name === 'webkit' ? 'ios' : 'android' });
    const r = await page.evaluate(async () => {
      const url = URL.createObjectURL(new Blob(['<p id=x>blob frame</p>'], { type: 'text/html' }));
      const f = document.createElement('iframe');
      f.src = url;
      document.body.append(f);
      await new Promise(res => setTimeout(res, 500));
      let loaded = false;
      try { loaded = !!f.contentDocument?.getElementById('x'); } catch { /* 跨源或被拦：读不到 */ }
      f.remove(); URL.revokeObjectURL(url);
      return { loaded, csp: window.__csp.filter(v => /frame-src|child-src|default-src/.test(v)) };
    });
    assert.equal(r.loaded, false, name + '：blob: 子框加载成功了');
    assert.ok(r.csp.length >= 1, name + '：没有报 CSP 违规');
    await ctx.close();
  }
});
