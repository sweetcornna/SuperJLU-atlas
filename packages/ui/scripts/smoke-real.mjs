#!/usr/bin/env node
// npm run smoke:real：真实核心（packages/core/src/index.ts）+ mock 宿主的集成冒烟（Chromium + WebKit，iOS / Windows 两种外壳）。
// 检查：首帧与 ui.ready、启动期零 http.request、零 CSP 违规、零控制台错误、零外部请求、空课表状态、懒加载页可渲染；
// 再点「先看看演示」确认核心演示数据能画出课块（不联网：mock 宿主的 http.request 一律拒绝）。
// 另外检查发布构建（平台脚本调用的 options({ core: 'real' })）不含只给浏览器 mock 宿主用的 ?seed/now/latency 分支（__SJ_MOCK__ 剔除）。
// 先 node scripts/build.mjs --core=real --no-budget（npm script 已包含）。截图写到 --out=<目录>（可选）。
import { chromium, webkit } from 'playwright';
import { join } from 'node:path';
import { readFileSync, readdirSync } from 'node:fs';
import { build } from 'esbuild';
import { serve } from './serve.mjs';
import { UI, DIST, BUDGET, options } from './build.mjs';

const size = JSON.parse(readFileSync(join(UI, 'dist/size.json'), 'utf8'));
if (size.coreKind !== 'real') { console.error('dist 不是用 --core=real 构建的'); process.exit(1); }
const outDir = process.argv.find(a => a.startsWith('--out='))?.slice(6);
const problems = [], rows = [];

// mock 专用分支的特征串（压缩后仍保留的字符串字面量）。对照：本包 dist（mock 构建）里必须有，发布构建里必须没有，检查才不是空转。
const MOCK_MARKERS = [/\.get\("seed"\)/, /\.get\("now"\)/, /\.(?:get|has)\("latency"\)/];
const jsIn = dir => readdirSync(dir, { recursive: true }).filter(f => String(f).endsWith('.js')).map(f => readFileSync(join(dir, String(f)), 'utf8')).join('\n');
const devJs = jsIn(DIST);
const missing = MOCK_MARKERS.filter(re => !re.test(devJs));
if (missing.length) problems.push('对照失败：mock 构建里找不到 ' + missing.join(' ') + '（特征串过时，请更新 MOCK_MARKERS）');
const rel = await build({ ...options({ core: 'real' }), write: false });
const relJs = rel.outputFiles.filter(f => f.path.endsWith('.js')).map(f => f.text).join('\n');
const leaked = MOCK_MARKERS.filter(re => re.test(relJs));
if (leaked.length) problems.push('发布构建含 mock 专用分支：' + leaked.join(' '));
rows.push(`发布构建（options({ core: 'real' })）：${rel.outputFiles.length} 个文件，mock 专用分支特征串 ${leaked.length ? '残留 ' + leaked.length + ' 处' : '已剔除'}`);

const srv = await serve(join(UI, 'dist'));
for (const [type, bname] of [[chromium, 'chromium'], [webkit, 'webkit']]) {
  const browser = await type.launch().catch(() => null);
  if (!browser) { rows.push(bname + ': 未安装，跳过'); continue; }
  for (const platform of ['ios', 'windows']) {
    const ctx = await browser.newContext({ viewport: platform === 'ios' ? { width: 393, height: 852 } : { width: 1280, height: 800 }, timezoneId: 'Asia/Shanghai', locale: 'zh-CN' });
    const page = await ctx.newPage();
    const errs = [], ext = [];
    page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
    page.on('pageerror', e => errs.push('pageerror: ' + e.message));
    page.on('request', r => { const u = r.url(); if (!u.startsWith(srv.url) && !/^(data|blob):/.test(u)) ext.push(u); });
    await page.addInitScript(() => document.addEventListener('securitypolicyviolation', e => (window.__csp ??= []).push(e.violatedDirective + ' ' + e.blockedURI)));
    const tag = `${bname}/${platform}`;
    await page.goto(srv.url + '?platform=' + platform);
    if (!(await page.waitForSelector('html[data-ready]', { timeout: 10000 }).then(() => true, () => false))) { problems.push(tag + ': 没有到达 ui.ready'); await ctx.close(); continue; }
    const boot = await page.evaluate(() => ({ http: window.__mockHost.calls.filter(c => c.op === 'http.request').length, empty: !!document.querySelector('.empty') }));
    for (const id of ['grades', 'exams', 'academic', 'notices', 'more', 'schedule']) {
      const b = page.locator(`button[data-tab="${id}"]`).first(); // 手机底栏没有考试/学业（在「更多」里）
      if (await b.count()) { await b.click(); await page.waitForTimeout(120); }
    }
    const broken = await page.evaluate(() => [...document.querySelectorAll('.tabview')].filter(t => t.querySelector('.banner:not(.banner-warn):not(.banner-info):not(.banner-offline)')).map(t => t.dataset.tab));
    await page.getByRole('button', { name: '先看看演示' }).click();
    // UI4-P3-11：课块是渐进画出来的（WebKit 第 0 秒 11 个、1.5 秒后 13 个），只等"> 0"会在没画完时计数。等数量连续 800ms 不变再数。
    await page.waitForFunction(() => {
      const n = document.querySelectorAll('.course').length, t = performance.now(), w = window;
      if (n !== w.__smokeN) { w.__smokeN = n; w.__smokeT = t; return false; }
      return n > 0 && t - w.__smokeT >= 800;
    }, null, { timeout: 8000, polling: 100 }).catch(() => {});
    const demo = await page.evaluate(() => ({ courses: document.querySelectorAll('.course').length, colors: new Set([...document.querySelectorAll('.course')].map(e => e.dataset.c)).size, http: window.__mockHost.calls.filter(c => c.op === 'http.request').length, csp: window.__csp ?? [] }));
    const row = { tag, bootHttp: boot.http, empty: boot.empty, brokenTabs: broken, demoCourses: demo.courses, demoColors: demo.colors, httpAfterDemo: demo.http, csp: demo.csp.length, errors: errs.length, external: ext.length };
    rows.push(row);
    if (boot.http) problems.push(tag + ': 启动期发了 ' + boot.http + ' 个 http.request（首帧应只读本机）');
    if (!boot.empty) problems.push(tag + ': 空数据时没有显示空状态');
    if (broken.length) problems.push(tag + ': 页面加载失败 ' + broken.join(','));
    if (!demo.courses) problems.push(tag + ': 演示数据没有画出课块');
    if (demo.csp.length) problems.push(tag + ': CSP 违规 ' + demo.csp.join('; '));
    if (errs.length) problems.push(tag + ': 控制台错误 ' + errs.join(' | '));
    if (ext.length) problems.push(tag + ': 外部请求 ' + ext.join(' '));
    // 截图放在收集完错误之后：Playwright 截图会往页面注入 <style>，被严格 CSP 拦下，WebKit 会在控制台报错（工具噪音，不是应用的问题）
    if (outDir) await page.screenshot({ path: join(outDir, `real-core-${bname}-${platform}.png`) });
    await ctx.close();
  }
  await browser.close();
}
await srv.close();
// 同一外壳下两种内核画出的演示课块数必须一致（演示数据相同、视口相同；不一致说明计数时机或渲染有问题）
for (const platform of ['ios', 'windows']) {
  const n = rows.filter(r => typeof r === 'object' && r.tag.endsWith('/' + platform)).map(r => r.tag + '=' + r.demoCourses);
  if (new Set(n.map(x => x.split('=')[1])).size > 1) problems.push(platform + ': 各内核演示课块数不一致 ' + n.join(' '));
}
for (const r of rows) console.log(typeof r === 'string' ? r : JSON.stringify(r));
const kb = n => (n / 1024).toFixed(1) + ' KB';
console.log(`启动必需 ${kb(size.startup)}（不含 index.html ${kb(size.startupNoHtml)}；首屏 ${kb(size.initial)} + 核心·启动 ${kb(size.coreBoot)}），目标 ${kb(BUDGET.startup)}，回归上限 ${kb(BUDGET.startupCeiling)}；核心·按需 ${kb(size.coreLazy)}，总计 ${kb(size.total)}（brotli）`);
// UI4-P2-4：启动必需字节 = 首屏 JS/CSS/HTML + #core 入口块及其静态闭包（真实核心）。超过回归上限即失败；超过目标只提示
if (size.startup > BUDGET.startupCeiling) problems.push(`启动必需 ${kb(size.startup)} 超过回归上限 ${kb(BUDGET.startupCeiling)}`);
else if (size.startup > BUDGET.startup) console.log(`注意：启动必需比目标多 ${kb(size.startup - BUDGET.startup)}（主要是核心启动闭包，见 FE-R4 核心请求）`);
if (problems.length) { console.error('问题：\n  ' + problems.join('\n  ')); process.exitCode = 1; } else console.log('真实核心冒烟通过');
