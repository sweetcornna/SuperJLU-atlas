// e2e 公共设施：静态服务 dist、启动浏览器（优先 Playwright 自带内核，缺失时回退本机 Chrome）、页面诊断收集。
import { chromium, webkit } from 'playwright';
import { serve } from '../../scripts/serve.mjs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

export const UI = join(dirname(fileURLToPath(import.meta.url)), '../..');
export const NOW = '2026-10-27T10:20:00+08:00'; // 第 8 周周二上午：有正在上的课、调课与停课
export const VIEW = {
  iphone: { viewport: { width: 393, height: 852 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true },
  pixel: { viewport: { width: 412, height: 915 }, deviceScaleFactor: 2.625, hasTouch: true, isMobile: true },
  desktop: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 },
};

export async function launch(kind = 'chromium') {
  const type = kind === 'webkit' ? webkit : chromium;
  // SJ_CHROMIUM_CHANNEL=chrome：用系统 Google Chrome 跑（CI 没装 Playwright 内核时 ubuntu runner 走的就是它），本机可复现 CI 的内核差异
  const channel = kind === 'chromium' ? process.env.SJ_CHROMIUM_CHANNEL : undefined;
  try { return await type.launch(channel ? { channel } : {}); } catch (e) {
    if (kind === 'chromium' && /Executable doesn't exist|install/i.test(String(e))) return chromium.launch({ channel: 'chrome' });
    throw e;
  }
}
export async function canLaunch(kind) { try { const b = await launch(kind); await b.close(); return true; } catch { return false; } }

export async function startServer() { return serve(join(UI, 'dist')); }

export function url(base, { platform = 'macos', seed = 'student', now = NOW, scheme = 'light', latency = 0, hash = '', extra = '' } = {}) {
  const q = new URLSearchParams({ platform, seed, scheme, latency: String(latency) });
  if (now) q.set('now', now);
  return base + '?' + q + (extra ? '&' + extra : '') + hash;
}

/** 打开页面并收集：控制台错误、页面异常、CSP 违规、非本地请求。 */
export async function open(browser, base, opts = {}, ctxOpts = VIEW.desktop) {
  // 默认减少动态效果（动画瞬间完成，断言不用等）；opts.motion = true 时按正常动效跑（motion.test.mjs 测弹簧、打断与跟手）
  const ctx = await browser.newContext({ ...ctxOpts, colorScheme: opts.scheme ?? 'light', reducedMotion: opts.motion ? 'no-preference' : 'reduce' });
  const page = await ctx.newPage();
  const diag = { errors: [], external: [], csp: [] };
  page.on('console', m => { if (m.type() === 'error') diag.errors.push(m.text()); });
  page.on('pageerror', e => diag.errors.push('pageerror: ' + e.message));
  page.on('request', r => { const u = r.url(); if (!u.startsWith(base) && !/^(data|blob|about):/.test(u)) diag.external.push(u); });
  // fake：FakeApp 的场景开关（globalThis.__SJ_FAKE__，见 src/fake/index.ts）；clock：用 Playwright 假时钟从这个时刻起走（url 里不要再带 now）
  if (opts.fake) await page.addInitScript(k => { globalThis.__SJ_FAKE__ = k; }, opts.fake);
  if (opts.clock) await page.clock.install({ time: new Date(opts.clock) });
  await page.addInitScript(() => {
    window.__csp = [];
    document.addEventListener('securitypolicyviolation', e => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI), true);
  });
  await page.goto(url(base, opts));
  await page.waitForSelector('html[data-ready]', { timeout: 10_000 });
  diag.cspNow = () => page.evaluate(() => window.__csp);
  return { ctx, page, diag };
}

/** 用 CDP 发真实触摸序列（Chromium）：points=[[x,y,waitMs],...]。 */
export async function touchPath(page, points) {
  const cdp = await page.context().newCDPSession(page);
  const [x0, y0] = points[0];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y: y0 }] });
  for (const [x, y, wait = 0] of points.slice(1)) {
    if (wait) await page.waitForTimeout(wait);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}
export async function longPress(page, x, y, ms = 650) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  await page.waitForTimeout(ms);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

/** 找到某个空白格（没有课）的中心坐标。 */
export async function blankCell(page, d, p) {
  const box = await page.locator(`.cell[data-d="${d}"][data-p="${p}"]`).boundingBox();
  if (!box) throw new Error('cell not found');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}
export const weekLabel = page => page.locator('.wk-title').innerText();
