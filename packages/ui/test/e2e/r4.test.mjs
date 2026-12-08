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
  await page.getByRole('button', { name: '加入日历：C/C++程序设计' }).click();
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
    periods: [...document.querySelectorAll('.pcell[aria-pressed=true] b')].map(b => +b.textContent),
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
  await page.getByRole('button', { name: '删除这门课' }).click();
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
  const title = () => page.locator('.now-card .now-title').innerText();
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
  await page.getByRole('radio', { name: /^已修/ }).click();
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
  test(`UI4-P3-2 课表（含停课课块）、课程详情、空教室（含已选节次）、通知筛选胶囊：DOM 实测文字对比度达标（${scheme}）`, async () => {
    for (const [platform, view] of [['macos', VIEW.desktop], ['ios', VIEW.iphone]]) {
      const { page, ctx } = await open(browser, srv.url, { platform, scheme }, view);
      const where = s => scheme + '/' + platform + ' ' + s;
      await page.waitForSelector('.course.cancelled');
      let a = await audit(page);
      assert.ok(a.checked > 30, where('课表检查的文字太少：' + a.checked));
      assert.deepEqual(a.bad, [], where('课表'));
      await page.locator('.course.cancelled').first().click();
      await page.waitForSelector('.layer .cd-rows');
      assert.deepEqual((await audit(page)).bad, [], where('停课课程详情'));
      await page.keyboard.press('Escape');
      await page.waitForSelector('.layer', { state: 'detached' });
      await page.locator('.course:not(.cancelled)').first().click();
      await page.waitForSelector('.layer .cd-rows');
      assert.deepEqual((await audit(page)).bad, [], where('课程详情'));
      await page.keyboard.press('Escape');
      await page.waitForSelector('.layer', { state: 'detached' });
      await page.evaluate(() => { location.hash = '#/rooms'; });
      await page.waitForSelector('.pcell[aria-pressed="true"]');
      a = await audit(page);
      assert.deepEqual(a.bad, [], where('空教室'));
      if (platform === 'macos') {
        // 悬停态（桌面）：未选中的节次格底色变亮
        await page.locator('.pcell[aria-pressed="false"]').first().hover();
        assert.deepEqual((await audit(page)).bad, [], where('空教室 悬停节次'));
        await page.mouse.move(0, 0);
      }
      await page.evaluate(() => { location.hash = '#/notices'; });
      await page.waitForSelector('.chip-count');
      assert.deepEqual((await audit(page)).bad, [], where('通知'));
      await ctx.close();
    }
  });
}
