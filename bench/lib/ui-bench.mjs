// 页面切换 / 首屏可交互 测量（Playwright，Chromium 与 WebKit）。v1 本地 UI 与 atlas-ui 共用。
// 口径：点击 tab → requestAnimationFrame 双帧（"渲染完成"，受帧率量化，60 Hz 下下限 ≈ 2 帧）；
// syncMs = click() 同步返回（事件处理 JS）；layoutMs = 再强制一次样式+布局（offsetHeight），不受帧率量化，用于新旧区分；
// settledMs = 页面内所有 fetch 完成后再双帧。
// 所有非 127.0.0.1 请求一律 abort 并记录（防止 UI 引用外部资源时访问外网）。
export async function loadPlaywright() {
  try { return await import('playwright'); } catch (e) { return { error: '未安装 playwright（cd bench && npm install && npx playwright install chromium webkit）：' + e.message }; }
}

const INIT = `(() => {
  try { localStorage.setItem('jlu-grade-policy-v1', '1'); } catch (_) {}
  window.__inflight = 0;
  const f = window.fetch.bind(window);
  window.fetch = (...a) => { window.__inflight++; return f(...a).finally(() => { window.__inflight--; }); };
  const raf2 = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  window.__raf2 = raf2;
  window.__idle = async (max = 8000) => { const t = performance.now(); while (window.__inflight > 0 && performance.now() - t < max) await new Promise(r => setTimeout(r, 5)); };
  const check = async () => {
    const ok = window.__readyProbe ? window.__readyProbe() : false;
    if (ok) { await raf2(); window.__ready = performance.now(); return; }
    requestAnimationFrame(check);
  };
  requestAnimationFrame(check);
})();`;

/**
 * @param {object} o
 * @param {'chromium'|'webkit'} o.engine
 * @param {string} o.url
 * @param {string[]} o.tabs                  tab id 列表（第一个为首屏）
 * @param {string} o.tabSelector             含 {id} 占位的按钮选择器
 * @param {string} o.readyProbe              页面内表达式：首屏内容已渲染时为真
 * @param {number} o.loads                   冷启动次数（每次新 context）
 * @param {number} o.rounds                  tab 轮转轮数
 */
export async function measureUi(pw, o) {
  // BENCH_CHROMIUM_CHANNEL=chrome 可改用本机 Google Chrome（Playwright 自带 Chromium 未下载时冒烟用；正式数据用自带版本）
  const channel = o.engine === 'chromium' ? process.env.BENCH_CHROMIUM_CHANNEL : undefined;
  const browser = await pw[o.engine].launch(channel ? { channel } : {});
  const blocked = [];
  const loads = [], switches = [];
  try {
    // 第 0 次为预热（浏览器进程/磁盘缓存冷启动），不计入
    for (let i = -1; i < o.loads; i++) {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
      await ctx.route('**/*', r => { const u = new URL(r.request().url()); if (u.hostname === '127.0.0.1' || u.protocol === 'data:' || u.protocol === 'blob:') return r.continue(); blocked.push(u.href); return r.abort(); });
      await ctx.addInitScript({ content: INIT + `;window.__readyProbe = () => { try { return !!(${o.readyProbe}); } catch (_) { return false; } };` });
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(String(e).slice(0, 300)));
      await page.goto(o.url, { waitUntil: 'load', timeout: 60_000 });
      await page.waitForFunction(() => window.__ready !== undefined, null, { timeout: 60_000 });
      const nav = await page.evaluate(() => { const n = performance.getEntriesByType('navigation')[0]; return { domContentLoaded: n.domContentLoadedEventEnd, load: n.loadEventEnd, interactive: window.__ready, transfer: n.transferSize, decoded: n.decodedBodySize }; });
      await page.evaluate(() => window.__idle());
      if (i >= 0) loads.push({ ...nav, errors });
      if (i === o.loads - 1) {
        const res = await page.evaluate(async ({ tabs, sel, rounds }) => {
          const out = []; const visited = new Set([tabs[0]]); let cur = tabs[0];
          for (let r = 0; r < rounds; r++) for (const t of tabs) {
            if (t === cur) continue;
            const b = document.querySelector(sel.replace('{id}', t));
            if (!b) { out.push({ to: t, missing: true }); continue; }
            const t0 = performance.now(); b.click(); const ts = performance.now(); void document.body.offsetHeight; const tl = performance.now(); await window.__raf2(); const t1 = performance.now();
            await window.__idle(); await window.__raf2(); const t2 = performance.now();
            out.push({ from: cur, to: t, ms: t1 - t0, syncMs: ts - t0, layoutMs: tl - t0, settledMs: t2 - t0, first: !visited.has(t) });
            visited.add(t); cur = t;
          }
          return out;
        }, { tabs: o.tabs, sel: o.tabSelector, rounds: o.rounds });
        switches.push(...res);
      }
      await ctx.close();
    }
  } finally { await browser.close(); }
  return { engine: o.engine, version: browser.version(), channel: channel ?? 'bundled', loads, switches, blocked };
}
