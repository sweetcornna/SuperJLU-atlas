#!/usr/bin/env node
// npm run perf：首帧与交互耗时（Chromium；可选 4× CPU 降速近似中端手机）。先 npm run build。
//   首帧 = 导航开始 → 调用 host.ui.ready()（首帧绘制之后）；
//   tab 切换 / 翻周 = 点击或按键 → DOM 更新 + 强制样式布局（同一帧内的主线程工作）。
import { chromium } from 'playwright';
import { join } from 'node:path';
import { serve } from './serve.mjs';
import { UI } from './build.mjs';

const NOW = '2026-10-27T10:20:00+08:00';
const runs = +(process.argv.find(a => a.startsWith('--runs='))?.slice(7) ?? 7);
const srv = await serve(join(UI, 'dist'));
const browser = await chromium.launch();
const med = a => [...a].sort((x, y) => x - y)[a.length >> 1];
const fmt = a => `中位 ${med(a).toFixed(1)} ms（最小 ${Math.min(...a).toFixed(1)}，最大 ${Math.max(...a).toFixed(1)}）`;

for (const [label, platform, vp, throttle] of [['桌面 1280×800', 'windows', { width: 1280, height: 800 }, 1], ['iPhone 尺寸', 'ios', { width: 393, height: 852 }, 1], ['iPhone 尺寸 · CPU 4× 降速', 'ios', { width: 393, height: 852 }, 4]]) {
  const ready = [], tabs = [], flips = [];
  for (let i = 0; i < runs; i++) {
    const ctx = await browser.newContext({ viewport: vp, reducedMotion: 'reduce' });
    const page = await ctx.newPage();
    if (throttle > 1) { const cdp = await ctx.newCDPSession(page); await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle }); }
    await page.goto(srv.url + '?' + new URLSearchParams({ platform, seed: 'student', now: NOW, latency: '0' }));
    await page.waitForSelector('html[data-ready]');
    ready.push(await page.evaluate(() => window.__mockHost.calls.find(c => c.op === 'ui.ready').at));
    // 先访问一遍再计时（首访要下载懒加载块，不算“切换”）
    for (const id of ['grades', 'notices', 'schedule']) { await page.locator(`button[data-tab="${id}"]`).first().click(); await page.waitForTimeout(50); }
    tabs.push(...await page.evaluate(async () => {
      const out = [];
      for (const id of ['grades', 'notices', 'schedule', 'grades', 'schedule']) {
        const b = document.querySelector(`button[data-tab="${id}"]`), t0 = performance.now();
        b.click();
        for (let k = 0; k < 20 && document.querySelector('.tabview:not([hidden])')?.dataset.tab !== id; k++) await Promise.resolve();
        document.body.getBoundingClientRect();
        out.push(performance.now() - t0);
        await new Promise(r => setTimeout(r, 30));
      }
      return out;
    }));
    flips.push(...await page.evaluate(async () => {
      const out = [];
      for (const key of ['ArrowRight', 'ArrowRight', 'ArrowLeft', 'ArrowLeft']) {
        const before = document.querySelector('.wk-title').textContent, t0 = performance.now();
        dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
        for (let k = 0; k < 50 && document.querySelector('.wk-title').textContent === before; k++) await Promise.resolve();
        document.body.getBoundingClientRect();
        out.push(performance.now() - t0);
        await new Promise(r => setTimeout(r, 30));
      }
      return out;
    }));
    await ctx.close();
  }
  console.log(`${label}\n  首帧（导航开始→ui.ready）: ${fmt(ready)}\n  tab 切换: ${fmt(tabs)}\n  翻周: ${fmt(flips)}`);
}

// 成绩 / 考试 / 学业（fe-pages-a）：用 200 门成绩（__SJ_FAKE__.grades）测首次进入时最长的主线程任务（Chromium trace 的 RunTask，
// 含页面块解析执行、首批渲染与后续分批），以及含这三页的 tab 切换。首次进入包含从本机服务器下载懒加载块。
const longest = buf => {
  const ev = JSON.parse(buf.toString()).traceEvents ?? [];
  const main = ev.find(e => e.name === 'thread_name' && e.args?.name === 'CrRendererMain');
  const tasks = ev.filter(e => e.ph === 'X' && e.name === 'RunTask' && (!main || (e.pid === main.pid && e.tid === main.tid))).map(e => e.dur / 1000);
  return { max: tasks.length ? Math.max(...tasks) : 0, sum: tasks.reduce((s, x) => s + x, 0) };
};
for (const [label, platform, vp, throttle] of [['桌面 1280×800', 'windows', { width: 1280, height: 800 }, 1], ['iPhone 尺寸 · CPU 4× 降速', 'ios', { width: 393, height: 852 }, 4]]) {
  const first = { grades: [], exams: [], academic: [] }, total = { grades: [], exams: [], academic: [] }, tabs = [];
  const mobile = platform === 'ios';
  for (let i = 0; i < Math.min(runs, 5); i++) {
    const ctx = await browser.newContext({ viewport: vp, reducedMotion: 'reduce' });
    const page = await ctx.newPage();
    await page.addInitScript(() => { globalThis.__SJ_FAKE__ = { grades: 200 }; });
    if (throttle > 1) { const cdp = await ctx.newCDPSession(page); await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle }); }
    await page.goto(srv.url + '?' + new URLSearchParams({ platform, seed: 'student', now: NOW, latency: '0' }));
    await page.waitForSelector('html[data-ready]');
    await page.waitForTimeout(300);
    for (const id of ['grades', 'exams', 'academic']) {
      const viaMore = mobile && id !== 'grades';
      if (viaMore) { await page.locator('button[data-tab="more"]').first().click(); await page.waitForTimeout(150); }
      await browser.startTracing(page, { categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline'] });
      if (viaMore) await page.locator('.tabview[data-tab="more"] button', { hasText: id === 'exams' ? '考试' : '学业' }).first().click();
      else await page.locator(`button[data-tab="${id}"]`).first().click();
      await page.waitForSelector(`.tabview[data-tab="${id}"]:not([hidden]) .page.${id}`);
      await page.waitForTimeout(600); // 等分批渲染做完
      const r = longest(await browser.stopTracing());
      first[id].push(r.max); total[id].push(r.sum);
    }
    const ids = mobile ? ['grades', 'schedule', 'grades', 'schedule'] : ['grades', 'exams', 'academic', 'schedule', 'grades', 'academic', 'exams', 'schedule'];
    tabs.push(...await page.evaluate(async ids => {
      const out = [];
      for (const id of ids) {
        const b = document.querySelector(`button[data-tab="${id}"]`), t0 = performance.now();
        b.click();
        for (let k = 0; k < 20 && document.querySelector('.tabview:not([hidden])')?.dataset.tab !== id; k++) await Promise.resolve();
        document.body.getBoundingClientRect();
        out.push(performance.now() - t0);
        await new Promise(r => setTimeout(r, 30));
      }
      return out;
    }, ids));
    await ctx.close();
  }
  console.log(`${label} · 成绩 200 门`);
  for (const id of ['grades', 'exams', 'academic']) console.log(`  首次进入${{ grades: '成绩', exams: '考试', academic: '学业' }[id]}：最长主线程任务 ${fmt(first[id])}；主线程合计中位 ${med(total[id]).toFixed(1)} ms`);
  console.log(`  tab 切换（${mobile ? '成绩↔课表' : '成绩/考试/学业/课表'}）: ${fmt(tabs)}`);
}
await browser.close(); await srv.close();
