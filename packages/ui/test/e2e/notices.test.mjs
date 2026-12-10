// 通知页：列表（来源、置顶、未读、时间）、搜索与筛选、详情（SafeHtml、图片经 notices.image、附件、打开原文、标记已读）、
// 刷新（失败 / 登录过期 / 部分成功 / 加载更多到底）、下拉刷新、未登录与演示、频道管理保序（ui-B6）、关键词订阅命中（ui-B2 UI 侧）、
// 通知正文 XSS 向量（ui-S5：Chromium + WebKit）、2000 条通知分批渲染。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, canLaunch, startServer, open, VIEW, touchPath } from './helpers.mjs';

let browser, srv;
before(async () => { browser = await launch(); srv = await startServer(); });
after(async () => { await browser?.close(); await srv?.close(); });

const calls = (page, op) => page.evaluate(o => window.__mockHost.calls.filter(c => c.op === o).map(c => c.args), op);
const faults = (page, f) => page.evaluate(v => window.__mockHost.prefs.set('fake_faults', v), f);
const lastPrefs = page => page.evaluate(() => window.__mockHost.calls.filter(c => c.op === 'prefs.set' && c.args[0] === 'fake_prefs').at(-1)?.args[1] ?? null);
const rows = page => page.locator('.notices .nrow');
async function notices(page) {
  await page.evaluate(() => { window.open = () => null; });
  await page.locator('[data-tab="notices"]').first().click();
  await page.waitForSelector('.notices .page-head');
}
async function clean(diag, ctx) {
  assert.deepEqual(await diag.cspNow(), [], 'CSP 零违规');
  assert.deepEqual(diag.external, [], '零外部请求');
  assert.deepEqual(diag.errors, [], '零控制台错误');
  await ctx.close();
}

// 筛选：一个范围按钮，点开是单选菜单
async function pickScope(page, name) { await page.locator('.nscope').click(); await page.getByRole('menuitemradio', { name }).click(); }
async function scopeItems(page) {
  await page.locator('.nscope').click();
  await page.getByRole('menuitemradio').first().waitFor();
  const t = (await page.getByRole('menuitemradio').allInnerTexts()).map(s => s.split('\n')[0].trim());
  await page.keyboard.press('Escape');
  await page.locator('[role=menu]').waitFor({ state: 'detached' });
  return t;
}

test('列表：来源/置顶/未读/时间；搜索与筛选；打开详情标记已读；附件与原文经宿主打开', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos' });
  await notices(page);
  assert.equal(await rows(page).count(), 10);
  const first = rows(page).first();
  assert.match(await first.textContent(), /国庆节[\s\S]*置顶[\s\S]*OA[\s\S]*9月24日/);
  assert.equal(await page.locator('.nrow.unread').count(), 10);
  await page.getByRole('searchbox', { name: '搜索通知' }).fill('推免');
  await page.waitForFunction(() => document.querySelectorAll('.notices .nrow').length === 1);
  assert.match(await rows(page).first().textContent(), /订阅：推免/); // 行用 content-visibility:auto，刚插入时 innerText 为空，取 textContent
  await page.getByRole('searchbox', { name: '搜索通知' }).fill('');
  await pickScope(page, /订阅命中/);
  assert.equal(await rows(page).count(), 1);
  await pickScope(page, '全部通知');
  assert.equal(await rows(page).count(), 10, '回到全部');
  await page.locator('.nrow-btn', { hasText: '期末考试安排' }).click();
  await page.waitForSelector('.stack-page.pushed .ndetail h1');
  await page.waitForSelector('.stack-page.pushed iframe.safehtml');
  assert.match(await page.locator('.ndetail-meta').innerText(), /校内通知[\s\S]*教务处[\s\S]*2026-10-26 14:30/);
  const src = await page.frameLocator('iframe.safehtml').locator('img').first().getAttribute('src');
  assert.match(src ?? '', /^blob:/, '正文图片经 notices.image 取字节后以 blob: 显示，不直连外网');
  await page.getByRole('button', { name: /附件1：时间安排表\.xlsx/ }).click();
  await page.getByRole('button', { name: '打开原文' }).click();
  await page.getByRole('button', { name: '复制链接' }).click();
  await page.waitForFunction(() => window.__mockHost.calls.filter(c => c.op === 'open.url').length === 2);
  const urls = (await calls(page, 'open.url')).map(a => a[0]);
  assert.match(urls[0], /\/att\/n\d+-1\.xlsx$/);
  assert.match(urls[1], /^https:\/\/oa\.example\.invalid\/notice\//);
  assert.equal((await calls(page, 'clipboard.write')).length, 1);
  await page.locator('.stack-page.pushed .back-btn').click();
  await page.waitForSelector('.stack-page.pushed', { state: 'detached' });
  assert.equal(await page.locator('.nrow.read').count(), 1, '打开过的通知变为已读');
  await page.locator('.nscope').click();
  assert.match(await page.getByRole('menuitemradio', { name: /未读/ }).textContent(), /9/);
  await page.keyboard.press('Escape');
  await clean(diag, ctx);
});

test('刷新：失败横幅可重试；登录过期给「重新登录」；加载更多部分失败提示「只取到了一部分」；加载到底显示「没有更多了」', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'windows' });
  await notices(page);
  await faults(page, { noticesRefresh: 'fail' });
  await page.getByRole('button', { name: '刷新通知' }).click();
  await page.locator('.notices .banner', { hasText: '连不上' }).waitFor();
  assert.equal(await rows(page).count(), 10, '失败时保留旧数据');
  await faults(page, {});
  await page.locator('.notices .banner button', { hasText: '重试' }).click();
  await page.locator('.notices .banner').waitFor({ state: 'detached' });
  await faults(page, { noticesRefresh: 'session' });
  await page.getByRole('button', { name: '刷新通知' }).click();
  await page.locator('.notices .banner', { hasText: '登录已过期' }).locator('button', { hasText: '重新登录' }).click();
  await page.locator('form.login').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('form.login').waitFor({ state: 'detached' });
  await faults(page, { noticesRefresh: 'partial' });
  await page.getByRole('button', { name: '加载更多' }).click();
  await page.locator('.notices .banner', { hasText: '只取到了一部分通知' }).waitFor();
  assert.equal(await rows(page).count(), 25, '取到的一页已显示');
  await faults(page, {});
  // 列表窗口化：滚到底（块高度量准后再滚一次），「加载更多」在列表末尾
  const toBottom = () => page.evaluate(async () => {
    const sc = document.querySelector('.tabview[data-tab="notices"] .stack-page');
    for (let i = 0; i < 6; i++) { sc.scrollTop = sc.scrollHeight; await new Promise(r => requestAnimationFrame(() => setTimeout(r, 30))); }
  });
  for (const want of [40, 55, 70]) {
    await toBottom();
    await page.getByRole('button', { name: '加载更多' }).click();
    await page.waitForFunction(n => document.querySelectorAll('.notices .nrow').length >= n, want);
  }
  // R12-UI1：取到最后一页时核心就报告来源没有下一页，按钮随即换成「没有更多了」（不必再点一次空的）
  await toBottom();
  await page.locator('.nmore', { hasText: '没有更多了' }).waitFor();
  assert.equal(await rows(page).count(), 70);
  await clean(diag, ctx);
});

test('移动端：下拉超过阈值松手刷新；未登录给登录入口；演示模式不显示刷新、不联网', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'android', latency: 300 }, VIEW.pixel);
  await notices(page);
  await faults(page, { noticesRefresh: 'fail' });
  await touchPath(page, [[200, 300], [200, 340], [200, 420], [200, 520]]);
  await page.locator('.notices .banner', { hasText: '连不上' }).waitFor();
  await clean(diag, ctx);
  const e = await open(browser, srv.url, { platform: 'ios', seed: 'empty' }, VIEW.iphone);
  await notices(e.page);
  await e.page.locator('.empty', { hasText: '登录后查看校内通知' }).getByRole('button', { name: '登录' }).click();
  await e.page.locator('form.login').waitFor();
  await clean(e.diag, e.ctx);
  const d = await open(browser, srv.url, { platform: 'ios', seed: 'demo' }, VIEW.iphone);
  await notices(d.page);
  assert.match(await d.page.locator('.notices .page-head').innerText(), /演示数据/);
  assert.equal(await d.page.getByRole('button', { name: '刷新通知' }).count(), 0);
  assert.equal(await d.page.getByRole('button', { name: '加载更多' }).count(), 0);
  await clean(d.diag, d.ctx);
});

test('ui-B6：频道勾选追加到末尾、上下移动保持顺序并持久化；筛选胶囊按此顺序，刷新页面后仍在', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'linux' });
  await notices(page);
  await page.getByRole('button', { name: '频道与订阅' }).click();
  await page.waitForSelector('.nmanage');
  await page.getByRole('switch', { name: '数学学院·信息公告' }).click();
  await page.waitForFunction(() => document.querySelector('.nmanage .list-group')?.querySelectorAll('.nchan').length === 3);
  await page.getByRole('button', { name: '上移 数学学院·信息公告' }).click();
  await page.getByRole('switch', { name: '物理学院·通知公告' }).click();
  await page.waitForFunction(() => (window.__mockHost.calls.filter(c => c.op === 'prefs.set' && c.args[0] === 'fake_prefs').at(-1)?.args[1].noticeChannels ?? []).length === 4);
  assert.deepEqual((await lastPrefs(page)).noticeChannels, ['oa', 'college:math', 'college:cs', 'college:phy'], '用户调整的顺序保留，新勾选的在末尾');
  await page.getByRole('button', { name: '取消订阅 计算机学院·学院通知' }).click();
  await page.waitForFunction(() => window.__mockHost.calls.filter(c => c.op === 'prefs.set' && c.args[0] === 'fake_prefs').at(-1)?.args[1].noticeChannels.length === 3);
  assert.deepEqual((await lastPrefs(page)).noticeChannels, ['oa', 'college:math', 'college:phy']);
  await page.locator('.stack-page.pushed .back-btn').click();
  await page.waitForSelector('.stack-page.pushed', { state: 'detached' });
  assert.deepEqual((await scopeItems(page)).slice(3), ['校内通知', '数学学院', '物理学院'], '筛选菜单按频道顺序');
  await page.reload();
  await notices(page);
  assert.deepEqual((await scopeItems(page)).slice(3), ['校内通知', '数学学院', '物理学院'], '刷新页面后顺序仍在');
  await clean(diag, ctx);
});

test('ui-B2（UI 侧）：添加关键词订阅后列表立刻标出命中并计入「订阅命中」；取消订阅可撤销', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos' });
  await notices(page);
  await page.getByRole('button', { name: '频道与订阅' }).click();
  await page.getByRole('radio', { name: /关键词订阅/ }).click();
  await page.locator('#nsub-kw').fill('期末');
  await page.getByRole('button', { name: '添加订阅' }).click();
  await page.locator('.toast', { hasText: '已订阅「期末」' }).waitFor();
  assert.match(await page.locator('.nchan', { hasText: '期末' }).innerText(), /命中 1 条/);
  await page.locator('.nchan', { hasText: '期末' }).getByRole('button', { name: '查看' }).click();
  await page.waitForSelector('.stack-page.pushed', { state: 'detached' });
  assert.equal(await rows(page).count(), 2, '订阅命中筛选：推免 + 期末');
  assert.match(await page.locator('.nrow', { hasText: '期末考试安排' }).textContent(), /订阅：期末/);
  await page.getByRole('button', { name: '频道与订阅' }).click();
  await page.getByRole('radio', { name: /关键词订阅/ }).click();
  await page.getByRole('button', { name: '取消订阅 期末' }).click();
  await page.locator('.toast', { hasText: '已取消订阅' }).locator('button', { hasText: '撤销' }).click();
  await page.locator('.nchan', { hasText: '期末' }).waitFor();
  await clean(diag, ctx);
});

const XSS = [
  '<p id="ok">正文开始</p>',
  '<script>parent.__xss=1;window.__xss=1</script>',
  '<img src="https://oa.example.invalid/img/a.png" onerror="parent.__xss=2" alt="图">',
  '<img src="x" onerror="parent.__xss=3">',
  '<a href="javascript:parent.__xss=4">js 链接</a>',
  '<a href="https://example.org/safe" onclick="parent.__xss=5">安全链接</a>',
  '<svg onload="parent.__xss=6"><circle r="4"/></svg>',
  '<iframe srcdoc="<script>parent.parent.__xss=7</script>"></iframe>',
  '<div style="background:url(javascript:parent.__xss=8)">样式</div>',
  '<form action="javascript:parent.__xss=9"><button>提交</button></form>',
  '<meta http-equiv="refresh" content="0;url=javascript:parent.__xss=10">',
  '<object data="javascript:parent.__xss=11"></object><embed src="javascript:parent.__xss=12">',
  '<math><mtext><table><mglyph><style><img src=x onerror=parent.__xss=13></style></mglyph></table></mtext></math>',
  '<noscript><p title="</noscript><img src=x onerror=parent.__xss=14>"></noscript>',
  '<base href="javascript:/"><a href="/x">相对</a>',
  '<details open ontoggle="parent.__xss=15">展开</details>',
  '<video><source onerror="parent.__xss=16"></video><audio src=x onerror="parent.__xss=17"></audio>',
  '<link rel="stylesheet" href="https://evil.example.invalid/x.css"><style>@import "https://evil.example.invalid/y.css";</style>',
].join('');

async function xss(b) {
  const { page, ctx, diag } = await open(b, srv.url, { platform: 'macos' });
  await notices(page);
  await faults(page, { noticeHtml: XSS });
  await page.locator('.nrow-btn').first().click();
  await page.waitForSelector('.stack-page.pushed iframe.safehtml');
  const frame = page.frameLocator('iframe.safehtml');
  await frame.locator('#ok').waitFor();
  await page.waitForTimeout(400);
  assert.equal(await page.evaluate(() => window.__xss), undefined, '顶层页没有执行任何注入代码');
  const inner = await page.evaluate(() => {
    const d = document.querySelector('iframe.safehtml').contentDocument;
    return { xss: d.defaultView.__xss, scripts: d.querySelectorAll('script,iframe,object,embed,form,svg,math,base,meta[http-equiv]:not([http-equiv="Content-Security-Policy"]),link,style').length,
      on: [...d.querySelectorAll('*')].flatMap(e => [...e.attributes].map(a => a.name)).filter(n => /^on/i.test(n) || n === 'style' || n === 'href').length,
      sandbox: document.querySelector('iframe.safehtml').getAttribute('sandbox') };
  });
  assert.deepEqual(inner, { xss: undefined, scripts: 0, on: 0, sandbox: 'allow-same-origin' });
  const links = await page.locator('.safehtml-links .safehtml-link').allInnerTexts();
  assert.equal(links.length, 1, '只留下 https 链接：' + links.join('|'));
  await page.locator('.safehtml-links .safehtml-link').click();
  await page.waitForFunction(() => window.__mockHost.calls.some(c => c.op === 'open.url'));
  assert.deepEqual((await calls(page, 'open.url')).map(a => a[0]), ['https://example.org/safe']);
  assert.equal(page.url().includes('javascript'), false);
  await clean(diag, ctx);
}
test('ui-S5：通知正文的 XSS 向量一律不执行、不外连（Chromium）', () => xss(browser));
test('ui-S5：通知正文的 XSS 向量一律不执行、不外连（WebKit）', async t => {
  if (!(await canLaunch('webkit'))) { t.skip('webkit 未安装'); return; }
  const wk = await launch('webkit');
  t.after(() => wk.close());
  await xss(wk);
});

test('WebKit：2000 条通知滚到中间，点到的就是打开的（窗口化 + content-visibility 不造成错位）', async t => {
  if (!(await canLaunch('webkit'))) { t.skip('webkit 未安装'); return; }
  const wk = await launch('webkit');
  t.after(() => wk.close());
  const { page, ctx, diag } = await open(wk, srv.url, { platform: 'ios' }, VIEW.iphone);
  await notices(page);
  await faults(page, { notices: 2000 });
  await page.getByRole('button', { name: '刷新通知' }).click();
  await page.waitForFunction(() => document.querySelector('.nlist')?.getAttribute('aria-label') === '通知列表，共 2000 条');
  await page.evaluate(async () => {
    const sc = document.querySelector('.tabview[data-tab="notices"] .stack-page');
    for (let i = 0; i < 30; i++) { sc.scrollTop += sc.clientHeight; await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0))); }
  });
  const pos = await page.evaluate(() => { const sc = document.querySelector('.tabview[data-tab="notices"] .stack-page'), top = sc.getBoundingClientRect().top + sc.clientHeight / 2; return [...document.querySelectorAll('.nrow')].find(r => r.getBoundingClientRect().top > top)?.getAttribute('aria-posinset'); });
  assert.ok(+pos > 250, '已滚到中段：' + pos);
  const row = page.locator(`.nrow[aria-posinset="${pos}"]`);
  await row.scrollIntoViewIfNeeded();
  const title = (await row.locator('.nrow-title').textContent()).replace(/^未读，/, '');
  await row.locator('.nrow-btn').click();
  await page.waitForSelector('.stack-page.pushed .ndetail h1');
  assert.equal((await page.locator('.stack-page.pushed .ndetail h1').textContent()).trim(), title.trim());
  await clean(diag, ctx);
});

test('2000 条通知：窗口化渲染（DOM 里始终只有一两百行），滚到底能看到最后一条且位置标注 2000/2000；切 tab 回来列表原样', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'windows' });
  await notices(page);
  await faults(page, { notices: 2000 });
  await page.getByRole('button', { name: '刷新通知' }).click();
  await page.waitForFunction(() => document.querySelector('.nlist')?.getAttribute('aria-label') === '通知列表，共 2000 条');
  assert.ok((await rows(page).count()) <= 150, '首屏只渲染视口附近的块');
  const maxRows = await page.evaluate(async () => {
    const sc = document.querySelector('.tabview[data-tab="notices"] .stack-page');
    let max = 0;
    for (let i = 0; i < 300 && sc.scrollTop + sc.clientHeight < sc.scrollHeight - 2; i++) {
      sc.scrollTop += sc.clientHeight * 0.9;
      await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
      max = Math.max(max, document.querySelectorAll('.notices .nrow').length);
    }
    for (let i = 0; i < 4; i++) { sc.scrollTop = sc.scrollHeight; await new Promise(r => requestAnimationFrame(() => setTimeout(r, 30))); }
    return max;
  });
  assert.ok(maxRows <= 250, '滚动全程 DOM 行数有上限：' + maxRows);
  assert.equal(await page.locator('.nrow[aria-posinset="2000"]').count(), 1, '滚到底渲染到最后一条');
  assert.equal(await page.locator('.nrow[aria-posinset="2000"]').getAttribute('aria-setsize'), '2000');
  assert.ok(await page.locator('.nrow[aria-posinset="2000"]').isVisible());
  const nodes = await page.evaluate(() => document.querySelectorAll('.notices .nrow').length);
  const top = await page.evaluate(() => document.querySelector('.tabview[data-tab="notices"] .stack-page').scrollTop);
  await page.locator('[data-tab="schedule"]').first().click();
  await page.locator('[data-tab="notices"]').first().click();
  assert.equal(await page.evaluate(() => document.querySelectorAll('.notices .nrow').length), nodes, '切回来列表还在（不重建、不清空）');
  assert.equal(await page.evaluate(() => document.querySelector('.tabview[data-tab="notices"] .stack-page').scrollTop), top, '滚动位置保留');
  await clean(diag, ctx);
});
