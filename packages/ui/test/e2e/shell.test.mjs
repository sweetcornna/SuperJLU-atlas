// 外壳：tab 切换保留 DOM 且 <16ms、移动端「更多」进入考试/学业、子页栈与返回键顺序、Esc、快捷键、深链、主题。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, startServer, open, VIEW, weekLabel, touchPath } from './helpers.mjs';

let browser, srv;
before(async () => { browser = await launch(); srv = await startServer(); });
after(async () => { await browser?.close(); await srv?.close(); });

const activeTab = page => page.evaluate(() => document.querySelector('.tabview:not([hidden])')?.getAttribute('data-tab'));
const mock = (page, f) => page.evaluate(f);

test('tab 切换：访问过的页面 DOM 保留只切可见性；主线程耗时（点击→DOM 更新+样式布局）< 16ms', async () => {
  const { page, ctx } = await open(browser, srv.url, { platform: 'windows' });
  for (const name of ['成绩', '教室', '通知', '课表']) { await page.locator('.side-item', { hasText: name }).click(); await page.waitForTimeout(80); }
  assert.equal(await page.locator('.tabview').count(), 4, '四个访问过的 tab 都还在 DOM');
  assert.equal(await page.locator('.tabview[hidden]').count(), 3);
  const times = await page.evaluate(async () => {
    const out = [];
    for (let i = 0; i < 12; i++) {
      const id = ['grades', 'rooms', 'notices', 'schedule'][i % 4];
      const btn = document.querySelector(`.side-item[data-tab="${id}"]`);
      const t0 = performance.now();
      btn.click();
      // Preact 在微任务里提交渲染；等到 DOM 已切换，再强制一次样式+布局，计入同一帧内要做的全部主线程工作
      for (let k = 0; k < 20 && document.querySelector('.tabview:not([hidden])').dataset.tab !== id; k++) await Promise.resolve();
      document.body.getBoundingClientRect(); getComputedStyle(document.querySelector('.tabview:not([hidden])')).display;
      const work = performance.now() - t0;
      await new Promise(r => requestAnimationFrame(() => r()));
      out.push([work, performance.now() - t0]);
      if (document.querySelector('.tabview:not([hidden])').dataset.tab !== id) throw new Error('未切换到 ' + id);
      await new Promise(r => setTimeout(r, 30));
    }
    return out;
  });
  const work = times.map(t => t[0]).sort((a, b) => a - b), frame = times.map(t => t[1]).sort((a, b) => a - b);
  const med = a => a[a.length >> 1];
  console.log(`tab 切换主线程耗时 ms: 中位 ${med(work).toFixed(2)} 最大 ${work.at(-1).toFixed(2)}；到下一帧回调（含 vsync 等待）: 中位 ${med(frame).toFixed(1)} 最大 ${frame.at(-1).toFixed(1)}`);
  // 共享 CI 机器上单次抖动常见（12 次里最大值偶尔 17–20 ms），用中位数守 1 帧预算，最大值只拦真正的回退
  assert.ok(med(work) < 16, '中位主线程耗时 ' + med(work));
  assert.ok(work.at(-1) < 50, '最大主线程耗时 ' + work.at(-1));
  await ctx.close();
});

test('移动端：底栏 5 项；考试与学业从「更多」进入，底栏高亮「更多」', async () => {
  const { page, ctx } = await open(browser, srv.url, { platform: 'ios' }, VIEW.iphone);
  assert.deepEqual(await page.locator('.tabbar .tab-label').allInnerTexts(), ['课表', '成绩', '教室', '通知', '更多']);
  await page.locator('.tab', { hasText: '更多' }).click();
  await page.getByRole('button', { name: /考试/ }).click();
  await page.waitForSelector('.page.exams .exam-list');
  assert.equal(await page.locator('.tab.on .tab-label').innerText(), '更多');
  // 考试是「更多」的下一级：有返回按钮，返回到「更多」；系统返回键同样先回「更多」再回课表
  await page.getByRole('button', { name: '返回更多' }).click();
  await page.waitForSelector('.page.exams', { state: 'detached' });
  await page.locator('.page.more button', { hasText: '学业' }).first().click();
  await page.waitForSelector('.page.academic');
  const back = () => mock(page, () => { window.__mockHost.emit({ type: 'back' }); });
  await back();
  await page.waitForSelector('.page.academic', { state: 'detached' });
  assert.equal(await activeTab(page), 'more');
  // 深链（通知、快捷方式）直达考试，返回仍是「更多」
  await mock(page, () => { window.__mockHost.emit({ type: 'deepLink', url: 'superjlu://tab/exams' }); });
  await page.waitForSelector('.page.exams');
  assert.equal(await activeTab(page), 'more');
  // 转成宽屏（折叠屏展开、横屏）：换到侧栏里的「考试」；转回来又回到「更多」的下一级
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.waitForSelector('.tabview[data-tab="exams"]:not([hidden]) .page.exams');
  await page.setViewportSize(VIEW.iphone.viewport);
  await page.waitForSelector('.tabview[data-tab="more"]:not([hidden]) .pushed .page.exams');
  await ctx.close();
});

test('返回键顺序：浮层 → 子页出栈 → 回课表 → 交还原生', async () => {
  const { page, ctx } = await open(browser, srv.url, { platform: 'android' }, VIEW.pixel);
  const back = () => mock(page, () => { window.__mockHost.emit({ type: 'back' }); return window.__mockHost.backHandled.at(-1); });
  await page.locator('.tab', { hasText: '更多' }).click();
  await page.getByRole('button', { name: /关于 SuperJLU/ }).click();
  await page.waitForSelector('.stack-page.pushed:not([hidden])');
  await page.getByRole('radio', { name: '深色' }).count(); // 根页仍在 DOM
  assert.equal(await back(), true);
  await page.waitForSelector('.stack-page.pushed', { state: 'detached' });
  assert.equal(await back(), true);
  assert.equal(await activeTab(page), 'schedule');
  await page.locator('.course', { hasText: '数据结构' }).first().click();
  await page.waitForSelector('.course-detail');
  assert.equal(await back(), true);
  await page.waitForSelector('.course-detail', { state: 'detached' });
  assert.equal(await back(), false, '课表根页：交还原生（退到后台）');
  await ctx.close();
});

test('桌面：Esc 关闭浮层、⌘/Ctrl+数字切 tab、Ctrl+, 打开设置、⌘[ 返回', async () => {
  const { page, ctx } = await open(browser, srv.url, { platform: 'windows' });
  await page.locator('.course', { hasText: '数据结构' }).first().click();
  await page.waitForSelector('.course-detail');
  await page.waitForSelector('#shell[inert]', { state: 'attached' }); // 浮层打开时背景 inert
  await page.keyboard.press('Escape');
  await page.waitForSelector('.course-detail', { state: 'detached' });
  await page.keyboard.press('Control+2');
  assert.equal(await activeTab(page), 'grades');
  await page.keyboard.press('Control+3');
  assert.equal(await activeTab(page), 'exams');
  await page.keyboard.press('Control+,');
  assert.equal(await activeTab(page), 'more');
  await page.getByRole('button', { name: /关于 SuperJLU/ }).click();
  await page.waitForSelector('.stack-page.pushed');
  await page.keyboard.press('Control+[');
  await page.waitForSelector('.stack-page.pushed', { state: 'detached' });
  await ctx.close();
  const mac = await open(browser, srv.url, { platform: 'macos' });
  await mac.page.keyboard.press('Meta+5');
  assert.equal(await activeTab(mac.page), 'rooms');
  await mac.ctx.close();
});

test('深链：启动时 #/schedule/week/5；运行中宿主转发 superjlu://；非法链接忽略', async () => {
  const { page, ctx } = await open(browser, srv.url, { platform: 'macos', hash: '#/schedule/week/5' });
  await page.waitForFunction(() => document.querySelector('.wk-title')?.textContent?.includes('第 5 周'));
  await mock(page, () => window.__mockHost.emit({ type: 'deepLink', url: 'superjlu://notices' }));
  assert.equal(await activeTab(page), 'notices');
  await mock(page, () => window.__mockHost.emit({ type: 'deepLink', url: 'superjlu://evil/../../x' }));
  await mock(page, () => window.__mockHost.emit({ type: 'deepLink', url: 'javascript:alert(1)' }));
  assert.equal(await activeTab(page), 'notices');
  await mock(page, () => window.__mockHost.emit({ type: 'deepLink', url: 'superjlu://schedule/today' }));
  assert.equal(await activeTab(page), 'schedule');
  await page.waitForFunction(() => document.querySelector('.wk-title')?.textContent?.includes('第 8 周'), null, { timeout: 3000 });
  await ctx.close();
});

test('主题：设置为深色 → html[data-theme=dark]，并通知宿主改窗口/状态栏颜色', async () => {
  const { page, ctx } = await open(browser, srv.url, { platform: 'ios' }, VIEW.iphone);
  await page.locator('.tab', { hasText: '更多' }).click();
  await page.getByRole('radio', { name: '深色' }).click();
  await page.waitForSelector('html[data-theme=dark]');
  const chrome = await mock(page, () => window.__mockHost.calls.filter(c => c.op === 'ui.setChrome').map(c => c.args[0]).at(-1));
  assert.deepEqual(chrome, { colorScheme: 'dark', background: '#121212', statusBar: 'light' });
  assert.equal(await page.locator('meta[name=theme-color]').getAttribute('content'), '#121212');
  await ctx.close();
});

test('首帧不等网络：ui.ready 之前没有任何 http 请求', async () => {
  const { page, ctx } = await open(browser, srv.url, { platform: 'ios', seed: 'student' }, VIEW.iphone);
  const ops = await mock(page, () => window.__mockHost.calls.map(c => c.op));
  const ready = ops.indexOf('ui.ready'), http = ops.indexOf('http.request');
  assert.ok(ready >= 0);
  assert.ok(http === -1 || http > ready, ops.join(','));
  await ctx.close();
});

test('桌面最小窗宽 720：仍是侧边栏（紧凑），不会退化成手机底栏', async () => {
  const { page, ctx } = await open(browser, srv.url, { platform: 'windows' }, { viewport: { width: 720, height: 520 } });
  assert.equal(await page.locator('.sidebar.compact').count(), 1);
  assert.equal(await page.locator('.tabbar').count(), 0);
  await ctx.close();
});

test('iOS：子页从左边缘右滑返回；短距离拖动弹回', async () => {
  const { page, ctx } = await open(browser, srv.url, { platform: 'ios' }, VIEW.iphone);
  await page.locator('.tab', { hasText: '更多' }).click();
  await page.getByRole('button', { name: /关于 SuperJLU/ }).click();
  await page.waitForSelector('.stack-page.pushed');
  // 短距离且慢（54px，约 400ms，速度 < 0.5px/ms）：既不到 1/3 宽也不算快划 → 弹回。
  // 原写法不加间隔，三个触摸事件的间隔取决于 CDP 往返：本机慢（≥108ms）弹回，CI 快就被当成"快划"出栈——测的是机器速度不是逻辑。
  await touchPath(page, [[6, 400], [30, 402, 200], [60, 404, 200]]);
  await page.waitForTimeout(300);
  assert.equal(await page.locator('.stack-page.pushed').count(), 1, '拖动不够远：弹回');
  await touchPath(page, [[6, 400], [60, 402], [140, 404], [220, 405]]);
  await page.waitForSelector('.stack-page.pushed', { state: 'detached' });
  await ctx.close();
});
