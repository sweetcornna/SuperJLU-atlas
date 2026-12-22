// 第 4 轮前端审查（reviews/r4-ui.md）修复的回归测试：UI4-P2-n / UI4-P3-n 与 FE2 遗留。每条都先在修复前跑红。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, canLaunch, startServer, open, VIEW } from './helpers.mjs';

let browser, wk, srv;
before(async () => { browser = await launch(); if (await canLaunch('webkit')) wk = await launch('webkit'); srv = await startServer(); });
after(async () => { await browser?.close(); await wk?.close(); await srv?.close(); });

const activeTab = page => page.evaluate(() => document.querySelector('.tabview:not([hidden])')?.getAttribute('data-tab'));
const calls = (page, op) => page.evaluate(op => window.__mockHost.calls.filter(c => c.op === op).map(c => c.args), op);
const emit = (page, e) => page.evaluate(e => window.__mockHost.emit(e), e);
const clean = async diag => {
  assert.deepEqual(await diag.cspNow(), [], 'CSP 违规');
  assert.deepEqual(diag.external, [], '非本地请求');
  assert.deepEqual(diag.errors, [], '控制台错误 / 页面异常');
};

// ---------------- UI4-P2-3 深链注入 + 错误边界 ----------------
const EVIL = ['__proto__', 'constructor', 'toString', 'valueOf', 'hasOwnProperty', 'isPrototypeOf', '__defineGetter__', '%5F%5Fproto%5F%5F', 'abc%2Fdef', 'unknown-page', 'a'.repeat(40)];
for (const kind of ['chromium', 'webkit']) {
  test(`UI4-P2-3 深链 superjlu://more/<原型链名字|编码|未知|超长>：不白屏、无页面异常，回落到「更多」首页（${kind}）`, async t => {
    const b = kind === 'webkit' ? wk : browser;
    if (!b) return t.skip('没有 WebKit');
    const { page, ctx, diag } = await open(b, srv.url, { platform: 'macos' });
    for (const name of EVIL) {
      await emit(page, { type: 'deepLink', url: 'superjlu://more/' + name });
      await page.waitForTimeout(120);
      assert.equal(await activeTab(page), 'more', name);
      const s = await page.evaluate(() => ({
        root: !document.querySelector('.tabview[data-tab="more"] .stack-page[data-depth="0"]')?.hidden,
        pushed: document.querySelectorAll('.tabview[data-tab="more"] .stack-page.pushed').length,
        text: (document.querySelector('.tabview[data-tab="more"]')?.innerText ?? '').length,
      }));
      assert.deepEqual([s.root, s.pushed], [true, 0], name + ' 应回落到首页');
      assert.ok(s.text > 50, name + ' 页面不是空白');
    }
    // 其他 tab 的子路由与超长链接
    for (const url of ['superjlu://notices/__proto__', 'superjlu://notices/detail/constructor', 'superjlu://rooms/__proto__', 'superjlu://schedule/week/__proto__', 'superjlu://more/' + 'x'.repeat(600), 'superjlu://more/about?__proto__=1&constructor=2']) {
      await emit(page, { type: 'deepLink', url });
      await page.waitForTimeout(120);
    }
    // 正常深链仍然可用
    await emit(page, { type: 'deepLink', url: 'superjlu://more/about' });
    await page.waitForSelector('.tabview[data-tab="more"] .stack-page.pushed:not([hidden]) .about-hero');
    await clean(diag);
    await ctx.close();
  });
}

test('UI4-P2-3 启动时带 #/more/__proto__：不白屏，回落到「更多」首页', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'windows', hash: '#/more/__proto__' });
  await page.waitForSelector('.tabview[data-tab="more"] .page.more');
  assert.equal(await page.locator('.tabview[data-tab="more"] .stack-page.pushed').count(), 0);
  await clean(diag);
  await ctx.close();
});

test('UI4-P2-3 错误边界：页面渲染抛异常时显示可恢复的错误卡片，导航仍可用，「重试」后恢复', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'windows', fake: { crash: 'exams' } });
  await page.locator('.side-item[data-tab="exams"]').click();
  const card = page.locator('.tabview[data-tab="exams"] .page-crash');
  await card.waitFor({ timeout: 3000 });
  assert.match(await card.innerText(), /这个页面出错了/);
  // 导航仍然可用
  await page.locator('.side-item[data-tab="grades"]').click();
  await page.waitForSelector('.gr-sum');
  await page.locator('.side-item[data-tab="exams"]').click();
  await card.waitFor();
  // 故障消失后点「重试」恢复
  await page.evaluate(() => { globalThis.__SJ_FAKE__.crash = undefined; });
  await card.getByRole('button', { name: '重试' }).click();
  await page.waitForSelector('.tabview[data-tab="exams"] .exam-list');
  assert.equal(await card.count(), 0);
  assert.deepEqual(diag.errors.filter(e => !/FakeApp 模拟渲染异常/.test(e)), []);
  await ctx.close();
});

// ---------------- UI4-P2-1 考试日历文件名 ----------------
test('UI4-P2-1 课程名带 /：考试「加入日历」交给宿主的文件名不含路径分隔符', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'windows', fake: { exams: 'slash' } });
  await page.locator('.side-item[data-tab="exams"]').click();
  // 下一场在页首（有“加入日历”按钮）；其余在行菜单里
  const row = page.locator('.exam', { hasText: 'C/C++程序设计' });
  await page.locator('.page.exams .exam-next, .page.exams .exam').first().waitFor();
  if (await row.count()) { await row.locator('button').click(); await page.getByRole('menuitem', { name: '加入日历' }).click(); }
  else await page.getByRole('button', { name: '加入日历：C/C++程序设计' }).click();
  await page.waitForFunction(() => window.__mockHost.calls.some(c => c.op === 'file.save'));
  const [name] = (await calls(page, 'file.save')).at(-1);
  assert.doesNotMatch(name, /[\/\\:*?"<>|]/);
  assert.match(name, /C-C\+\+程序设计\.ics$/);
  await clean(diag);
  await ctx.close();
});

// ---------------- UI4-P2-2 空教室跨天 ----------------
test('UI4-P2-2 空教室常驻跨过午夜：日期跟到新的今天、未手动改过的节次按当前时刻重算；表单不走浏览器原生校验', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos', now: '', clock: '2026-10-27T23:50:00+08:00' });
  await page.locator('.side-item[data-tab="rooms"]').click();
  await page.waitForSelector('.rooms-form');
  const snap = () => page.evaluate(() => ({
    today: document.querySelector('.rooms-form [role=radiogroup][aria-label="日期"] [role=radio]')?.getAttribute('aria-checked'),
    date: document.querySelector('#rooms-date')?.value, min: document.querySelector('#rooms-date')?.min,
    periods: [...document.querySelectorAll('.rcell[aria-pressed=true] b')].map(b => +b.textContent),
    noValidate: document.querySelector('.rooms-form')?.noValidate,
  }));
  const s0 = await snap();
  assert.deepEqual([s0.today, s0.date], ['true', '2026-10-27']);
  assert.equal(s0.noValidate, true, '不用浏览器原生校验（气泡文案跟系统语言、样式不受控）');
  await page.clock.fastForward('00:40:00'); // → 10-28 00:30
  await page.locator('.side-item[data-tab="schedule"]').click();
  await page.locator('.side-item[data-tab="rooms"]').click();
  await page.waitForTimeout(100);
  const s1 = await snap();
  assert.deepEqual([s1.today, s1.date, s1.min], ['true', '2026-10-28', '2026-10-28'], '跨过午夜后日期跟到新的今天');
  await page.clock.fastForward('09:30:00'); // → 10-28 10:00
  await page.waitForTimeout(100);
  const s2 = await snap();
  assert.ok(s2.periods.length && !s2.periods.includes(1) && !s2.periods.includes(2), '上午 10 点不再默认已经过去的第 1–2 节：' + s2.periods);
  // 手动选过节次后，跨天只改日期、不覆盖用户的节次
  await page.locator('.tabview[data-tab="rooms"]').getByRole('button', { name: /^第 11 节/ }).click();
  const mine = (await snap()).periods;
  await page.clock.fastForward('14:30:00'); // → 10-29 00:30
  await page.locator('.side-item[data-tab="schedule"]').click();
  await page.locator('.side-item[data-tab="rooms"]').click();
  await page.waitForTimeout(100);
  const s3 = await snap();
  assert.deepEqual([s3.date, s3.periods], ['2026-10-29', mine]);
  await clean(diag);
  await ctx.close();
});

// ---------------- UI4-P3-1 危险确认默认聚焦「取消」 ----------------
test('UI4-P3-1 危险确认框默认聚焦「取消」：连按 Enter 不会删除', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'windows' });
  const n0 = await page.locator('.course', { hasText: '数据结构' }).count();
  await page.locator('.course', { hasText: '数据结构' }).first().click();
  await page.getByRole('button', { name: '隐藏这门课' }).click();
  await page.waitForSelector('.layer-dialog');
  await page.waitForTimeout(50);
  assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), '取消');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.layer-dialog', { state: 'detached' });
  assert.equal(await page.locator('.course', { hasText: '数据结构' }).count(), n0, 'Enter 落在「取消」上，课没有被删');
  await clean(diag);
  await ctx.close();
});

// ---------------- UI4-P3-3 TextField id ----------------
test('UI4-P3-3 输入框 id 不含空白，aria-describedby 指向的说明/错误节点都存在', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos', seed: 'noterm' });
  await page.getByRole('button', { name: '设置开学日期' }).click();
  await page.getByRole('button', { name: '保存' }).click();
  const r = await page.evaluate(() => [...document.querySelectorAll('.layer input[aria-describedby]')].map(i => ({ id: i.id, refs: i.getAttribute('aria-describedby').split(/\s+/), ok: i.getAttribute('aria-describedby').split(/\s+/).every(x => document.getElementById(x)) })));
  assert.ok(r.length >= 1, '错误时输入框带 aria-describedby');
  for (const x of r) { assert.doesNotMatch(x.id, /\s/); assert.equal(x.ok, true, JSON.stringify(x)); }
  assert.equal(await page.getByLabel('第 1 周周一').count(), 1, '标签仍然关联到输入框');
  await clean(diag);
  await ctx.close();
});

// ---------------- UI4-P3-4 课表网格语义 ----------------
test('UI4-P3-4 课表网格不再声明 role=grid（没有行/单元格）；课块按钮读出星期与节次', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos' });
  const g = await page.locator('.wk-grid').evaluate(e => ({ role: e.getAttribute('role'), label: e.getAttribute('aria-label'), rc: e.getAttribute('aria-rowcount') }));
  assert.notEqual(g.role, 'grid');
  assert.equal(g.role, 'group');
  assert.match(g.label, /第 \d+ 周课表/);
  assert.equal(g.rc, null);
  assert.equal(await page.locator('.wk-grid [role=columnheader]').count(), 0, '没有 grid 时也不要孤立的 columnheader');
  const label = await page.locator('.course', { hasText: '数据结构' }).first().getAttribute('aria-label');
  assert.match(label, /^周一 第 1–2 节 数据结构/);
  await clean(diag);
  await ctx.close();
});

// ---------------- UI4-P3-5 正在上 / 下一节随调课更新 ----------------
test('UI4-P3-5 调课同步完成后「正在上」卡片立刻更新（不等下一分钟）', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'windows', now: '', clock: '2026-10-28T15:40:00+08:00', fake: { adjustments: 'late' } });
  const title = () => page.locator('.now-strip .now-title').innerText();
  assert.equal(await title(), '体育（羽毛球）');
  await page.keyboard.press('Control+r');
  await page.clock.runFor(2000);
  await page.waitForFunction(() => document.querySelector('.course.cancelled'), null, { timeout: 3000 });
  await page.clock.runFor(200);
  assert.notEqual(await title(), '体育（羽毛球）', '停课后不能还显示「正在上」');
  await clean(diag);
  await ctx.close();
});

// ---------------- UI4-P3-6 同步横幅的「重新登录」 ----------------
test('UI4-P3-6 成绩页「登录已过期」横幅的「重新登录」直接打开登录，不跳到「更多」', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos', seed: 'error' });
  await page.locator('.side-item[data-tab="grades"]').click();
  const banner = page.locator('.tabview[data-tab="grades"] .banner', { hasText: '登录已过期' });
  await banner.waitFor();
  await banner.getByRole('button', { name: '重新登录' }).click();
  await page.waitForSelector('.layer-sheet [role=dialog], .layer-sheet .panel');
  assert.match(await page.locator('.layer-sheet h2').first().innerText(), /登录/);
  assert.equal(await activeTab(page), 'grades');
  await clean(diag);
  await ctx.close();
});

// ---------------- UI4-P3-7 学业筛选时课组可以收起 ----------------
test('UI4-P3-7 学业：选了筛选后，点课组头仍然能收起 / 展开', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos' });
  await page.locator('.side-item[data-tab="academic"]').click();
  await page.waitForSelector('.ac-groups');
  await page.getByRole('button', { name: /^按课程状态筛选/ }).click();
  await page.getByRole('menuitemradio', { name: /^已修/ }).click();
  const head = page.locator('.ac-groups > .ac-group > button.ac-group-head').first();
  assert.equal(await head.getAttribute('aria-expanded'), 'true', '筛选时默认全部展开');
  await head.click();
  assert.equal(await head.getAttribute('aria-expanded'), 'false');
  await head.click();
  assert.equal(await head.getAttribute('aria-expanded'), 'true');
  await clean(diag);
  await ctx.close();
});

// ---------------- UI4-P3-9 页面样式只加载一份 ----------------
test('UI4-P3-9 通知 / 教室 / 更多页的样式只注入一次（不再另插 <link>）', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos' });
  for (const id of ['notices', 'rooms', 'more']) { await page.locator(`.side-item[data-tab="${id}"]`).click(); await page.waitForTimeout(150); }
  const links = await page.evaluate(() => [...document.querySelectorAll('link[rel=stylesheet][data-page]')].map(l => l.dataset.page));
  assert.deepEqual(links, []);
  assert.equal(await page.locator('.page.more').evaluate(e => getComputedStyle(e).display !== 'none'), true);
  await clean(diag);
  await ctx.close();
});

// ---------------- UI4-P3-10 导航红点的可访问文本 ----------------
test('UI4-P3-10 「通知」有新命中时，导航按钮的可访问名称说明有新通知', async () => {
  for (const [platform, view, sel] of [['macos', VIEW.desktop, '.side-item'], ['ios', VIEW.iphone, '.tab']]) {
    const { page, ctx, diag } = await open(browser, srv.url, { platform }, view);
    const btn = page.locator(`${sel}[data-tab="notices"]`);
    assert.equal(await btn.locator('.badge-dot').count(), 1, platform + '：演示数据里有未读命中');
    assert.equal(await page.getByRole('button', { name: /通知.*有新通知/ }).count(), 1, platform);
    await clean(diag);
    await ctx.close();
  }
});

// ---------------- FE2 遗留：写盘失败胶囊可点开 ----------------
test('FE2 写盘失败胶囊可以点开：说明原因与建议（先不要清除应用数据）', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'ios', fake: { persistence: 'error' } }, VIEW.iphone);
  const pill = page.locator('.save-pill');
  await pill.click();
  const sheet = page.locator('.layer .save-detail');
  await sheet.waitFor();
  const text = await sheet.innerText();
  assert.match(text, /磁盘空间不足（FakeApp 模拟）/);
  assert.match(text, /请先不要清除应用数据/);
  await page.keyboard.press('Escape');
  await sheet.waitFor({ state: 'detached' });
  await clean(diag);
  await ctx.close();
});

// ---------------- FE2 遗留：宿主能力迟到（Linux 托盘/通知守护进程晚于界面就绪） ----------------
test('FE2 resume 时重新读取 host.info().capabilities：能力迟到后界面显出对应入口', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'linux', extra: 'caps=file-save' });
  await page.locator('.side-item[data-tab="more"]').click();
  await page.waitForSelector('.page.more');
  assert.equal(await page.getByRole('button', { name: /上课提醒/ }).count(), 0);
  await page.evaluate(() => window.__mockHost.setInfo({ capabilities: ['file-save', 'tray', 'notifications', 'schedule-notifications'] }));
  await emit(page, { type: 'resume' });
  await page.getByRole('button', { name: /上课提醒/ }).waitFor({ timeout: 3000 });
  await clean(diag);
  await ctx.close();
});


// ---------------- UI4-P3-2 页面 CSS 叠加 opacity 后的真实对比度（DOM 巡检） ----------------
// 逐个可见文字节点：前景色 × 祖先链 opacity 合成到实际背景（逐层合成半透明背景）上，正文 ≥ 4.5、大字 ≥ 3。
// 跳过 disabled（WCAG 1.4.3 豁免）、隐藏节点与 SVG。令牌级检查见 packages/design/test（「页面 CSS 透明度」）。
function contrastAudit() {
  const parse = s => {
    let m = /^rgba?\(([^)]+)\)$/.exec(s);
    if (m) { const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1]; }
    m = /^color\(srgb ([^)]+)\)$/.exec(s);
    if (m) { const p = m[1].split(/[ /]+/).filter(Boolean).map(Number); return [p[0] * 255, p[1] * 255, p[2] * 255, p.length > 3 ? p[3] : 1]; }
    return null;
  };
  const over = (t, b) => { const a = t[3] + b[3] * (1 - t[3]); return a ? [0, 1, 2].map(i => (t[i] * t[3] + b[i] * b[3] * (1 - t[3])) / a).concat(a) : [0, 0, 0, 0]; };
  const lum = c => { const f = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const bgOf = el => {
    const layers = [];
    for (let e = el; e && e.nodeType === 1; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c && c[3] > 0) { layers.push(c); if (c[3] >= 1) break; } }
    let col = parse(getComputedStyle(document.documentElement).backgroundColor) || [255, 255, 255, 1];
    if (col[3] < 1) col = [255, 255, 255, 1];
    for (let i = layers.length - 1; i >= 0; i--) col = over(layers[i], col);
    return col;
  };
  const bad = [];
  let checked = 0;
  for (const el of document.querySelectorAll('body *')) {
    if (!el.getClientRects().length || el.closest('[hidden],[aria-hidden="true"],.vh,svg,iframe,:disabled,[aria-disabled="true"]')) continue;
    const txt = [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent.trim()).join('');
    if (!txt) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden') continue;
    let op = 1; for (let e = el; e && e.nodeType === 1; e = e.parentElement) op *= +getComputedStyle(e).opacity;
    if (op === 0) continue;
    const fg = parse(cs.color); if (!fg) continue;
    const bg = bgOf(el), r = ratio(over([fg[0], fg[1], fg[2], fg[3] * op], bg), bg);
    const size = parseFloat(cs.fontSize), large = size >= 24 || (size >= 18.66 && +cs.fontWeight >= 700);
    checked++;
    if (r < (large ? 3 : 4.5)) bad.push(el.tagName.toLowerCase() + '.' + String(el.className).trim().split(/\s+/).join('.') + ' 「' + txt.slice(0, 12) + '」 ' + r.toFixed(2) + (op < 1 ? ' opacity ' + op.toFixed(2) : ''));
  }
  return { bad: [...new Set(bad)], checked };
}

// 等过渡/动画结束再测（选中态、主题切换有 140ms 背景过渡，中途的颜色不是用户最终看到的）
const settled = page => page.waitForFunction(() => document.getAnimations().every(a => a.playState !== 'running'), null, { timeout: 3000 });
const audit = async page => { await settled(page); return page.evaluate(contrastAudit); };

for (const scheme of ['light', 'dark']) {
  test(`UI4-P3-2 课表（含停课课块）、课程详情、空教室（含已选节次）、通知筛选菜单：DOM 实测文字对比度达标（${scheme}）`, async () => {
    for (const [platform, view] of [['macos', VIEW.desktop], ['ios', VIEW.iphone]]) {
      const { page, ctx } = await open(browser, srv.url, { platform, scheme }, view);
      const where = s => scheme + '/' + platform + ' ' + s;
      await page.waitForSelector('.course.cancelled');
      let a = await audit(page);
      assert.ok(a.checked > 30, where('课表检查的文字太少：' + a.checked));
      assert.deepEqual(a.bad, [], where('课表'));
      await page.locator('.course.cancelled').first().click();
      await page.waitForSelector('.layer .course-detail .list');
      assert.deepEqual((await audit(page)).bad, [], where('停课课程详情'));
      await page.keyboard.press('Escape');
      await page.waitForSelector('.layer', { state: 'detached' });
      await page.locator('.course:not(.cancelled)').first().click();
      await page.waitForSelector('.layer .course-detail .list');
      assert.deepEqual((await audit(page)).bad, [], where('课程详情'));
      await page.keyboard.press('Escape');
      await page.waitForSelector('.layer', { state: 'detached' });
      await page.evaluate(() => { location.hash = '#/rooms'; });
      await page.waitForSelector('.rcell[aria-pressed="true"]');
      a = await audit(page);
      assert.deepEqual(a.bad, [], where('空教室'));
      if (platform === 'macos') {
        // 悬停态（桌面）：未选中的节次格底色变亮
        await page.locator('.rcell[aria-pressed="false"]').first().hover();
        assert.deepEqual((await audit(page)).bad, [], where('空教室 悬停节次'));
        await page.mouse.move(0, 0);
      }
      await page.evaluate(() => { location.hash = '#/notices'; });
      await page.waitForSelector('.nscope');
      assert.deepEqual((await audit(page)).bad, [], where('通知'));
      // 筛选菜单（带未读 / 订阅命中计数）
      await page.locator('.nscope').click();
      await page.getByRole('menuitemradio').first().waitFor();
      assert.deepEqual((await audit(page)).bad, [], where('通知筛选菜单'));
      await page.keyboard.press('Escape');
      await ctx.close();
    }
  });
}


// ---------------- UI4-P2-5 字号：rem + 应用内档位 × 宿主系统倍率；200% 文字的重排审计 ----------------
const rootPx = page => page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize));

test('UI4-P2-5 更多 › 外观 › 字号：选「特大」后根字号与正文一起放大，存进 host.prefs，重新载入后保持', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos' });
  assert.equal(await rootPx(page), 16);
  const body0 = await page.locator('.page-title, h1').first().evaluate(e => parseFloat(getComputedStyle(e).fontSize));
  await page.locator('.side-item[data-tab="more"]').click();
  await page.getByRole('radiogroup', { name: '字号' }).getByRole('radio', { name: '特大' }).click();
  assert.equal(await rootPx(page), 16 * 1.4);
  assert.deepEqual((await calls(page, 'prefs.set')).filter(a => a[0] === 'ui-text-size').at(-1), ['ui-text-size', 'xlarge']);
  await page.reload();
  await page.waitForSelector('html[data-ready]');
  assert.equal(await rootPx(page), 16 * 1.4, '重新载入后保持（mock 宿主的 prefs 存在 sessionStorage）');
  const body1 = await page.locator('.page-title, h1').first().evaluate(e => parseFloat(getComputedStyle(e).fontSize));
  assert.ok(Math.abs(body1 / body0 - 1.4) < 0.02, '标题字号随根字号缩放：' + body0 + ' → ' + body1);
  await clean(diag);
  await ctx.close();
});

test('UI4-P2-5 宿主系统字号倍率 × 应用内档位；回到前台时倍率变化立即生效；输入框不小于 16px', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'ios', extra: 'textScale=1.5' }, VIEW.iphone);
  assert.equal(await rootPx(page), 24);
  await page.evaluate(() => window.__mockHost.setInfo({ textScale: 2 }));
  await emit(page, { type: 'resume' });
  await page.waitForFunction(() => getComputedStyle(document.documentElement).fontSize === '32px');
  await page.evaluate(() => window.__mockHost.setInfo({ textScale: 0.5 }));
  await emit(page, { type: 'resume' });
  await page.waitForFunction(() => parseFloat(getComputedStyle(document.documentElement).fontSize) < 16);
  // iOS：输入框字号 < 16px 时聚焦会整页放大
  await page.evaluate(() => { location.hash = '#/rooms'; });
  const f = await page.locator('.field-input').first().evaluate(e => parseFloat(getComputedStyle(e).fontSize));
  assert.ok(f >= 16, 'field-input ' + f);
  await clean(diag);
  await ctx.close();
});

test('UI4-P2-5 通知正文 iframe 是独立文档：正文字号按根字号倍率换算后传入（15px × 倍率），宿主倍率变化后重新注入', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'ios', extra: 'textScale=2' }, VIEW.iphone);
  await page.evaluate(() => { location.hash = '#/notices'; });
  await page.locator('.nrow-btn').first().click();
  await page.waitForSelector('.stack-page.pushed iframe.safehtml');
  const framePx = () => page.evaluate(() => { const d = document.querySelector('.stack-page.pushed iframe.safehtml')?.contentDocument; return d?.body ? getComputedStyle(d.body).fontSize : null; });
  await page.waitForFunction(() => { const d = document.querySelector('.stack-page.pushed iframe.safehtml')?.contentDocument; return d?.body && getComputedStyle(d.body).fontSize === '30px'; });
  assert.equal(await framePx(), '30px', '15px 正文 × 2');
  await page.evaluate(() => window.__mockHost.setInfo({ textScale: 1 }));
  await emit(page, { type: 'resume' });
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.stack-page.pushed iframe.safehtml').contentDocument.body).fontSize === '15px');
  await clean(diag);
  await ctx.close();
});

/**
 * 200% 文字的审计：每个可见文字元素
 *   - 截断：overflow 非 visible（含 ellipsis / line-clamp）且内容尺寸超出盒子；
 *   - 重叠：不同元素的文字字身框（行中线 ± 半个字号）在宽、高上都相交超过 2px（同一固定层 / 内容区内比较）；
 * 以及 tab 内容区横向溢出。ALLOW 里是逐个选择器的豁免与理由（回复里也列出）。
 */
function reflowAudit(opts) {
  const { allow: ALLOW, scope = '.main .tabview:not([hidden]) *, .tabbar *, .sidebar *' } = Array.isArray(opts) ? { allow: opts } : opts;
  const allowed = el => ALLOW.some(s => el.closest(s));
  // content-visibility:auto 的屏外区块不排版（成绩页按学期分块），先展开再量
  for (const e of document.querySelectorAll('.tabview:not([hidden]) *')) if (getComputedStyle(e).contentVisibility === 'auto') e.style.contentVisibility = 'visible';
  // 底栏 / 侧栏是固定层，页面内容本来就在它下面滚动：只比较同一区域内的文字
  const region = el => el.closest('.tabbar, .sidebar, .tabview');
  // 视觉隐藏（.vh、收起侧栏里的标签：1px + clip-path）的文字只给读屏用，不算截断 / 重叠
  const hiddenVisually = el => { for (let e = el; e && e !== document.body; e = e.parentElement) { const cs = getComputedStyle(e); if (cs.clipPath === 'inset(50%)' || (e.offsetWidth <= 1 && e.offsetHeight <= 1)) return true; } return false; };
  const visible = el => el.getClientRects().length && !el.closest('[hidden],[aria-hidden="true"],.vh,svg,.layer:not([data-top])') && getComputedStyle(el).visibility !== 'hidden' && !hiddenVisually(el);
  const texts = [];
  for (const el of document.querySelectorAll(scope)) {
    if (!visible(el)) continue;
    const nodes = [...el.childNodes].filter(n => n.nodeType === 3 && n.textContent.trim());
    if (nodes.length) texts.push({ el, nodes });
  }
  const truncated = [], overlap = [], overflow = [];
  const name = el => el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).join('.') : '') + '「' + el.textContent.trim().slice(0, 10) + '」';
  for (const { el } of texts) {
    if (allowed(el)) continue;
    for (let e = el; e && e !== document.body; e = e.parentElement) {
      const cs = getComputedStyle(e);
      const clip = cs.overflowX !== 'visible' || cs.overflowY !== 'visible' || cs.textOverflow === 'ellipsis' || cs.webkitLineClamp !== 'none';
      if (!clip) continue;
      if (e.classList.contains('stack-page') || e.classList.contains('main') || /auto|scroll/.test(cs.overflowY) || /auto|scroll/.test(cs.overflowX)) break; // 可滚动容器不算截断
      if (e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1) { truncated.push(name(el) + ' 被 ' + name(e) + ' 截断'); break; }
    }
  }
  // 重叠按「字身框」算：每行文字矩形取垂直中线 ± 半个字号。Range 给的是字体内容区（衬线 / CJK 字体约 1.3–1.5em），
  // 行高收紧（1.1）的大号数字会和上一行的内容区相交，但字形本身并不重叠；水平方向仍用真实宽度
  const emBox = (x, fs) => { const mid = (x.top + x.bottom) / 2; return { left: x.left, right: x.right, top: mid - fs / 2, bottom: mid + fs / 2 }; };
  const boxes = texts.filter(t => !allowed(t.el)).map(t => { const fs = parseFloat(getComputedStyle(t.el).fontSize); return { t, rects: t.nodes.flatMap(n => { const r = document.createRange(); r.selectNodeContents(n); return [...r.getClientRects()].filter(x => x.width > 0 && x.height > 0).map(x => emBox(x, fs)); }) }; });
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i], b = boxes[j];
    if (a.t.el.contains(b.t.el) || b.t.el.contains(a.t.el) || region(a.t.el) !== region(b.t.el)) continue;
    for (const p of a.rects) for (const q of b.rects) {
      const w = Math.min(p.right, q.right) - Math.max(p.left, q.left), h = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top);
      if (w > 2 && h > 2) { overlap.push(name(a.t.el) + ' × ' + name(b.t.el)); break; }
    }
  }
  for (const sp of document.querySelectorAll('.tabview:not([hidden]) .stack-page:not([hidden])')) if (sp.scrollWidth > sp.clientWidth + 1) overflow.push(name(sp) + ' 横向溢出 ' + (sp.scrollWidth - sp.clientWidth) + 'px');
  return { checked: texts.length, truncated: [...new Set(truncated)], overlap: [...new Set(overlap)], overflow };
}

// 覆盖层与子页面：课程详情、登录、通知详情、考试列表。夹具里的名字都短，所以先把会被截断的标题改成超长文本再量（UI4-P2-5）
for (const kind of ['chromium', 'webkit']) test(`UI4-P2-5 200% 文字 × 320×568：覆盖层与子页面（课程详情 / 登录 / 通知详情 / 考试），标题超长也不截断不重叠（${kind}）`, async t => {
  const b = kind === 'webkit' ? wk : browser;
  if (!b) return t.skip('没有 WebKit');
  const platform = kind === 'webkit' ? 'ios' : 'android';
  const view = { viewport: { width: 320, height: 568 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
  const LONG = '数据结构与算法分析（含课程设计、上机实验与期末大作业，跨学院联合开设）';
  const lengthen = page => page.evaluate(L => {
    for (const e of document.querySelectorAll('.layer[data-top] .sheet-head h2, .exam-title, .nchan-text .note, .fact dd, .safehtml-link-text, .ndetail-head h1')) e.textContent = L;
  }, LONG);
  const problems = [];
  const audit = async (page, tag, scope) => {
    await settled(page);
    await lengthen(page);
    const r = await page.evaluate(reflowAudit, { allow: REFLOW_ALLOW, scope });
    if (process.env.SJ_SHOTS_200 && kind === 'chromium') await page.screenshot({ path: `${process.env.SJ_SHOTS_200}/text200-android-${tag}.png` });
    assert.ok(r.checked > 3, tag + ' 检查的文字太少');
    for (const x of [...r.overflow, ...r.truncated, ...r.overlap]) problems.push(tag + ': ' + x);
  };
  {
    const { page, ctx, diag } = await open(b, srv.url, { platform, extra: 'textScale=2' }, view);
    await page.locator('.course').first().click();
    await page.waitForSelector('.layer[data-top] .course-detail');
    await audit(page, 'course-detail', '.layer[data-top] *');
    await page.keyboard.press('Escape');
    await page.evaluate(() => { location.hash = '#/notices'; });
    await page.locator('.nrow-btn').first().click();
    await page.waitForSelector('.stack-page.pushed .ndetail-head h1');
    await audit(page, 'notice-detail', '.main .tabview:not([hidden]) .stack-page.pushed *');
    await page.evaluate(() => { location.hash = '#/more'; });
    await page.locator('.tabview[data-tab="more"] button', { hasText: '考试' }).first().click();
    await page.waitForSelector('.exam-title');
    await audit(page, 'exams-long', '.main .tabview:not([hidden]) *');
    await clean(diag);
    await ctx.close();
  }
  {
    const { page, ctx, diag } = await open(b, srv.url, { platform, seed: 'empty', extra: 'textScale=2' }, view);
    await page.evaluate(() => { location.hash = '#/more'; });
    await page.locator('.account-card button', { hasText: '登录' }).click();
    await page.waitForSelector('.layer[data-top] .login');
    await audit(page, 'login', '.layer[data-top] *');
    await clean(diag);
    await ctx.close();
  }
  assert.deepEqual(problems, []);
});

// 2026-12 重设计：表头统一为「星期（小字）+ 日（大字，今天是实心圆）」——像系统日历，任何字号都不再需要缩写；
// 读屏仍读完整的「周一」「今天，27」（视觉隐藏文字）
for (const kind of ['chromium', 'webkit']) test(`UI4-P2-5 课表表头：显示「一」「26」，今天实心圆；读屏读「周一」「今天」；大字号宽窄窗口都不截断（${kind}）`, async t => {
  const b = kind === 'webkit' ? wk : browser;
  if (!b) return t.skip('没有 WebKit');
  // 看得见的文字（去掉 .vh）与读屏文字（textContent）分开取
  const head = page => page.evaluate(() => [...document.querySelectorAll('.wk-grid .hcell:not(.corner)')].slice(0, 2).map(h => { const c = h.cloneNode(true); c.querySelectorAll('.vh').forEach(v => v.remove()); return c.textContent.replace(/\s+/g, ' ').trim(); }));
  const spoken = page => page.evaluate(() => [...document.querySelectorAll('.wk-grid .hcell:not(.corner)')].slice(0, 2).map(h => h.textContent.replace(/\s+/g, '')));
  const wide = await open(b, srv.url, { platform: kind === 'webkit' ? 'macos' : 'windows', extra: 'textScale=1.4' }, { viewport: { width: 1280, height: 800 } });
  await wide.page.waitForSelector('.wk-grid .hcell');
  assert.equal(await wide.page.evaluate(() => document.documentElement.hasAttribute('data-big-text')), true);
  assert.deepEqual(await head(wide.page), ['一26', '二27']);
  assert.deepEqual(await spoken(wide.page), ['周一26', '周二今天，27']);
  assert.match(await wide.page.locator('.hdate.on').innerText(), /27$/, '今天是实心圆里的日');
  await wide.ctx.close();
  const narrow = await open(b, srv.url, { platform: kind === 'webkit' ? 'ios' : 'android', extra: 'textScale=2' }, { viewport: { width: 320, height: 568 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await narrow.page.waitForSelector('.wk-grid .hcell');
  assert.deepEqual(await head(narrow.page), ['一26', '二27']);
  await clean(narrow.diag);
  await narrow.ctx.close();
});

// 附带修复（FE-R4 排查 ui-S5 偶发失败时发现）：SafeHtml 给框内 <img> 挂了父页的 load 监听器。框没有 allow-scripts，WebKit 不执行它，
// 还在控制台报「Blocked script execution in 'about:srcdoc'」；图片晚于 iframe load 才解码完时（并行跑测试时约 1/3）就会出现。
// 高度本来就由 ResizeObserver 跟随 body 变化，load 监听器多余，删掉。这里在 WebKit 里手动派发一次 load 复现。
test('SafeHtml 框内图片不挂父页监听器：WebKit 派发 img load 不报 Blocked script execution；高度仍随内容变化（WebKit）', async t => {
  if (!wk) return t.skip('没有 WebKit');
  const { page, ctx, diag } = await open(wk, srv.url, { platform: 'macos' });
  await page.evaluate(() => { location.hash = '#/notices'; });
  await page.locator('.nrow-btn').first().click();
  await page.waitForSelector('.stack-page.pushed iframe.safehtml');
  await page.waitForFunction(() => { const im = document.querySelector('.stack-page.pushed iframe.safehtml')?.contentDocument?.querySelector('img[src^="blob:"]'); return im && im.complete; });
  await page.waitForTimeout(200);
  const h0 = await page.evaluate(() => document.querySelector('.stack-page.pushed iframe.safehtml').getBoundingClientRect().height);
  await page.evaluate(() => {
    const d = document.querySelector('.stack-page.pushed iframe.safehtml').contentDocument;
    for (const im of d.images) im.dispatchEvent(new Event('load'));
    const tall = d.createElement('div'); tall.style.height = '600px'; d.body.append(tall);
  });
  await page.waitForFunction(h => document.querySelector('.stack-page.pushed iframe.safehtml').getBoundingClientRect().height >= h + 590, h0);
  await page.waitForTimeout(200);
  await clean(diag);
  await ctx.close();
});

// 框内 html 设了 overflow-y:hidden（不让滚动条改宽度引发 ResizeObserver 循环），所以高度必须跟得上所有内容变化：
// 浮动元素（白名单里 img 的 align 会产生浮动）变高时 body 盒子默认不长，body 要是 flow-root 才能让 ResizeObserver 收到
for (const kind of ['chromium', 'webkit']) test(`SafeHtml 框高度跟随内容：浮动元素变高、块元素追加都会撑高 iframe，内容不被裁掉（${kind}）`, async t => {
  const b = kind === 'webkit' ? wk : browser;
  if (!b) return t.skip('没有 WebKit');
  const { page, ctx, diag } = await open(b, srv.url, { platform: 'macos' });
  await page.evaluate(() => { location.hash = '#/notices'; });
  await page.locator('.nrow-btn').first().click();
  await page.waitForSelector('.stack-page.pushed iframe.safehtml');
  await page.waitForFunction(() => { const im = document.querySelector('.stack-page.pushed iframe.safehtml')?.contentDocument?.querySelector('img[src^="blob:"]'); return im && im.complete; });
  await page.waitForTimeout(200);
  const frameH = () => page.evaluate(() => document.querySelector('.stack-page.pushed iframe.safehtml').getBoundingClientRect().height);
  const fits = () => page.evaluate(() => { const f = document.querySelector('.stack-page.pushed iframe.safehtml'); return f.contentDocument.documentElement.scrollHeight <= Math.ceil(f.getBoundingClientRect().height) + 1; });
  const h0 = await frameH();
  await page.evaluate(() => {
    const d = document.querySelector('.stack-page.pushed iframe.safehtml').contentDocument;
    // 正文换成纯段落：夹具里的表格是 display:block+overflow（自成 BFC，会绕开浮动把 body 撑高），留着它测不出问题
    d.body.innerHTML = '<p>' + '正文'.repeat(40) + '</p><p>第二段</p>';
    const f = d.createElement('div'); f.id = 'flt'; f.style.cssFloat = 'left'; f.style.width = '40px'; f.style.height = '10px'; d.body.prepend(f);
  });
  // 先让浮动比正文还高（这一步会让文字绕排、body 可能跟着变），稳定后再只让浮动继续变高：这时 body 的流内内容不变
  const grow = by => page.evaluate(by => { const d = document.querySelector('.stack-page.pushed iframe.safehtml').contentDocument; const f = d.getElementById('flt'); f.style.height = (f.offsetHeight + by) + 'px'; }, by);
  await page.evaluate(() => { const d = document.querySelector('.stack-page.pushed iframe.safehtml').contentDocument; d.getElementById('flt').style.height = (d.documentElement.scrollHeight + 100) + 'px'; });
  await page.waitForTimeout(400);
  const h1 = await frameH();
  assert.ok(h1 > h0, '浮动比正文高时 iframe 应变高');
  await grow(500);
  await page.waitForFunction(h => document.querySelector('.stack-page.pushed iframe.safehtml').getBoundingClientRect().height >= h + 490, h1, { timeout: 3000 }).catch(() => {});
  assert.ok(await fits(), '浮动元素继续变高后内容被裁掉（iframe ' + (await frameH()) + 'px）');
  await page.evaluate(() => { const d = document.querySelector('.stack-page.pushed iframe.safehtml').contentDocument; const x = d.createElement('div'); x.style.height = '300px'; d.body.append(x); });
  await page.waitForTimeout(300);
  assert.ok(await fits(), '追加块元素后内容被裁掉');
  await clean(diag);
  await ctx.close();
});

// 豁免（理由见回复「200% 审计白名单」）：课表网格属于二维时间表（WCAG 1.4.10 例外），课块内名称/地点按格子大小截断，完整信息在课块的可访问名称与点开的课程详情里
const REFLOW_ALLOW = ['.wk-grid .course'];

// iOS / macOS 宿主是 WebKit：两种内核都量（UI4-P2-5 用到 cqi、@container、-webkit-line-clamp:unset）
for (const kind of ['chromium', 'webkit']) for (const [label, platform, view] of [['640×400 桌面窗口', kind === 'webkit' ? 'macos' : 'windows', { viewport: { width: 640, height: 400 } }], ['320×568 手机', kind === 'webkit' ? 'ios' : 'android', { viewport: { width: 320, height: 568 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }]]) {
  test(`UI4-P2-5 200% 文字（宿主倍率 2）× ${label}：7 页无横向溢出、文字无截断无重叠（${kind}）`, async t => {
    const b = kind === 'webkit' ? wk : browser;
    if (!b) return t.skip('没有 WebKit');
    const { page, ctx, diag } = await open(b, srv.url, { platform, extra: 'textScale=2' }, view);
    assert.equal(await rootPx(page), 32, '根字号应为 200%');
    const problems = [];
    for (const id of ['schedule', 'grades', 'rooms', 'notices', 'more', 'exams', 'academic']) {
      await page.evaluate(t => { location.hash = '#/' + t; }, id);
      await page.waitForSelector(`.tabview:not([hidden]) .page.${id}`); // 手机上考试 / 学业在「更多」的栈里
      await page.waitForTimeout(350);
      await settled(page);
      const r = await page.evaluate(reflowAudit, REFLOW_ALLOW);
      // 截图只在 Chromium 里拍：WebKit 下 Playwright 截图会往页面注入 <style>，被 CSP 记成违规
      if (process.env.SJ_SHOTS_200 && kind === 'chromium') await page.screenshot({ path: `${process.env.SJ_SHOTS_200}/text200-${platform}-${id}.png`, fullPage: false });
      assert.ok(r.checked > 5, id + ' 检查的文字太少');
      for (const x of [...r.overflow, ...r.truncated, ...r.overlap]) problems.push(id + ': ' + x);
    }
    assert.deepEqual(problems, []);
    await clean(diag);
    await ctx.close();
  });
}
