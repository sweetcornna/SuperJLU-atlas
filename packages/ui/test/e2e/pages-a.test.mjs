// 成绩 / 考试 / 学业三页（FE2）：主路径与出错路径；ui-B13 倒计时与阶段、ui-B17 重算进度、ui-B5 导入模式不被改设置切走（回归）；
// 页面样式按需加载；写盘失败提示。全部跑在 FakeApp + 内存宿主上：宿主的 open.url 一律替换为只记录（不打开任何学校网站）。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { launch, canLaunch, startServer, open, VIEW, UI } from './helpers.mjs';

let browser, wk, srv;
before(async () => { browser = await launch(); if (await canLaunch('webkit')) wk = await launch('webkit'); srv = await startServer(); });
after(async () => { await browser?.close(); await wk?.close(); await srv?.close(); });

/** 宿主替身：open.url 只记录；file.pick 返回给定文件。 */
const stubHost = (page, pickFile = null) => page.evaluate(f => {
  const h = window.__mockHost;
  h.open.url = async u => { h.calls.push({ op: 'open.url', args: [u], at: performance.now() }); };
  if (f) h.file.pick = async () => { h.calls.push({ op: 'file.pick', args: [], at: performance.now() }); return f; };
}, pickFile);
const calls = (page, op) => page.evaluate(op => window.__mockHost.calls.filter(c => c.op === op).map(c => c.args), op);
const clean = async diag => {
  assert.deepEqual(await diag.cspNow(), [], 'CSP 违规');
  assert.deepEqual(diag.external, [], '非本地请求');
  assert.deepEqual(diag.errors, [], '控制台错误');
};
const goDesk = (page, id) => page.locator(`.side-item[data-tab="${id}"]`).click();
const goMobile = async (page, name) => {
  await page.locator('button[data-tab="more"]').first().click();
  await page.locator('.tabview[data-tab="more"] button', { hasText: name }).first().click();
};
const gpaText = page => page.locator('.gr-stat.big dd').innerText();
/** 成绩页的「计算范围」按钮（方案 · 学期 · 来源）与规则脚注 */
const scopeText = page => page.locator('.gr-scope').innerText();
const openScope = async page => { await page.locator('.gr-scope').click(); await page.locator('.gr-scope-sheet').waitFor(); };
const utf8b64 = s => Buffer.from(s, 'utf8').toString('base64');

// ---------------- 成绩 ----------------
test('成绩：汇总、规则面板（新版未启用写明「细则待提供」、对比表）、切换规则即时重算', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos' });
  await goDesk(page, 'grades');
  await page.waitForSelector('.gr-sum');
  assert.match(await gpaText(page), /^\d\.\d{3}/);
  const ruleChip = page.locator('.gr-rule-foot');
  assert.match(await ruleChip.innerText(), /自动/);
  assert.match(await ruleChip.innerText(), /未核实/, '规则脚注保留未核实字样');
  const sumText = await page.locator('.gr-sum').innerText();
  assert.doesNotMatch(sumText, /换算未对照学校正式文件核实|从分数换算，不是教务给出的数值|无法换算的成绩未计入加权分/, '摘要卡不再堆叠三行说明');
  assert.match(sumText, /未计入 \d+ 门/, '摘要卡保留未计入入口');
  await ruleChip.click();
  const sheet = page.locator('.gr-rule-sheet');
  await sheet.waitFor();
  const sheetText = await sheet.innerText();
  assert.match(sheetText, /换算未对照学校正式文件核实/, '未核实说明移入规则面板');
  assert.match(sheetText, /从分数换算，不是教务给出的数值/, '估算说明移入规则面板');
  assert.match(sheetText, /无法换算的成绩未计入加权分/, '无法换算说明移入规则面板');
  const nw = sheet.locator('.gr-rule.disabled');
  assert.equal(await nw.count(), 1, '新版规则仍然列出（不隐藏）');
  assert.match(await nw.innerText(), /细则待提供/);
  assert.equal(await nw.locator('input').isDisabled(), true);
  assert.ok(await sheet.locator('.gr-table tbody tr').count() >= 2, '规则对比表');
  const before = await gpaText(page);
  await sheet.locator('.gr-rule', { hasText: '教务' }).first().click();
  await page.waitForFunction(() => !document.querySelector('.gr-rule-foot')?.textContent?.includes('自动'));
  assert.doesNotMatch(await ruleChip.innerText(), /自动/);
  assert.equal(await sheet.locator('.gr-table tr[aria-current]').count(), 1, '对比表标出当前规则');
  await page.keyboard.press('Escape');
  console.log('规则切换：自动 ' + before + ' → 教务绩点 ' + await gpaText(page));
  await clean(diag);
  await ctx.close();
});

test('成绩：新建自定义方案 → 勾选即时预览 → 保存并使用 → 删除后回到默认方案', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'windows' });
  await goDesk(page, 'grades');
  await page.waitForSelector('.gr-sum');
  const scheme = async () => (await scopeText(page)).split(' · ')[0];
  const base = await scheme();
  await openScope(page);
  await page.locator('.gr-scope-sheet').getByRole('button', { name: '新建自定义方案…' }).click();
  await page.locator('.gr-scope-sheet').waitFor({ state: 'detached' });
  const bar = page.locator('.gr-editbar');
  await bar.waitFor();
  assert.ok(await page.locator('.gr-check').count() > 10);
  await bar.getByRole('button', { name: '全不选' }).click();
  assert.match(await bar.locator('.gr-editbar-n').innerText(), /已勾选 0 \//);
  assert.equal(await gpaText(page), '—');
  await bar.getByRole('button', { name: '只选必修' }).click();
  assert.match(await gpaText(page), /^\d\.\d{3}/, '预览即时重算');
  await bar.getByRole('button', { name: '保存方案…' }).click();
  await page.getByRole('textbox').last().fill('只算必修');
  await page.getByRole('button', { name: '保存并使用' }).click();
  await bar.waitFor({ state: 'detached' });
  assert.equal(await scheme(), '只算必修');
  await openScope(page);
  assert.equal(await page.getByRole('radio', { name: '只算必修' }).getAttribute('aria-checked'), 'true', '范围面板里勾的是新方案');
  await page.locator('.gr-scope-sheet').getByRole('button', { name: /删除「只算必修」/ }).click();
  await page.locator('.dialog-actions button', { hasText: '删除' }).click();
  await page.waitForFunction(() => !document.querySelector('.gr-scope')?.textContent?.includes('只算必修'));
  await page.keyboard.press('Escape');
  assert.notEqual(await scheme(), '只算必修');
  console.log('方案：' + base + ' → 只算必修 → ' + await scheme());
  await clean(diag);
  await ctx.close();
});

test('成绩：导入 CSV 成绩单出导入报告；ui-B5 回归：导入模式下改入学年级不会悄悄切回教务成绩', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos' });
  const csv = '\uFEFF课程名称,成绩,学分,学期\n高等数学A,91,5,2024-2025-1\n线性代数,85,3,2024-2025-1\n体育Ⅰ,优秀,1,2024-2025-1\n';
  await stubHost(page, { name: '成绩单.csv', data: utf8b64(csv) });
  await goDesk(page, 'grades');
  await page.waitForSelector('.gr-sum');
  await page.getByRole('button', { name: '更多成绩操作' }).click();
  await page.getByRole('menuitem', { name: '导入成绩单…' }).click();
  await page.getByRole('button', { name: '选择成绩单文件' }).click();
  await page.locator('.gr-import-ok').waitFor();
  assert.match(await page.locator('.gr-import-ok').innerText(), /3\s*门课程/);
  assert.ok(await page.locator('.gr-import-notes li').count() >= 1, '导入报告列出识别情况');
  await page.getByRole('button', { name: '查看导入的成绩' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.gr-row').length === 3);
  assert.match(await scopeText(page), /导入的成绩单/);
  // ui-B5：v1 在导入预览模式下保存设置会重新加载教务成绩；这里改入学年级后仍应停留在导入的成绩
  await page.locator('.gr-rule-foot').click();
  const year = page.locator('.gr-cohort input');
  await year.fill('2023');
  await page.locator('.gr-cohort').getByRole('button', { name: '保存' }).click();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  assert.match(await scopeText(page), /导入的成绩单/);
  assert.equal(await page.locator('.gr-row').count(), 3);
  assert.deepEqual(await calls(page, 'file.pick'), [[]]);
  await clean(diag);
  await ctx.close();
});

test('成绩：出错路径——登录过期、离线、未登录空状态、导入非成绩单文件', async () => {
  for (const [code, re, btn] of [['session-expired', /登录已过期/, '重新登录'], ['offline', /网络不可用/, null]]) {
    const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos', fake: { errors: { grades: code } } });
    await goDesk(page, 'grades');
    await page.waitForSelector('.gr-sum');
    const banner = page.locator('.page.grades .banner').first();
    assert.match(await banner.innerText(), re);
    if (btn) assert.equal(await banner.getByRole('button', { name: btn }).count(), 1);
    await page.locator('.gr-row').first().waitFor(); // 列表在汇总卡之后分批画出
    assert.ok(await page.locator('.gr-row').count() > 0, '仍显示上次同步的成绩');
    await clean(diag);
    await ctx.close();
  }
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos', seed: 'empty' });
  await stubHost(page, { name: 'photo.png', data: 'AAAA' });
  await goDesk(page, 'grades');
  const empty = page.locator('.page.grades .empty');
  await empty.waitFor();
  assert.equal(await page.locator('.page.grades .empty').count(), 1);
  await empty.getByRole('button', { name: '导入成绩单' }).click();
  await page.getByRole('button', { name: '选择成绩单文件' }).click();
  assert.match(await page.locator('.gr-import-err').innerText(), /\.xlsx、\.xls 或 \.csv/);
  await clean(diag);
  await ctx.close();
});

test('成绩 200 门：分批渲染最终画全；首次进入每个主线程任务 < 50 ms（Chromium，无降速）', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'windows', fake: { grades: 200 } });
  const longest = await page.evaluate(async () => {
    const tasks = [];
    new PerformanceObserver(l => { for (const e of l.getEntries()) tasks.push(e.duration); }).observe({ type: 'longtask' });
    document.querySelector('.side-item[data-tab="grades"]').click();
    for (let i = 0; i < 200 && document.querySelectorAll('.gr-row').length < 200; i++) await new Promise(r => requestAnimationFrame(r));
    await new Promise(r => setTimeout(r, 50));
    return { rows: document.querySelectorAll('.gr-row').length, max: tasks.length ? Math.max(...tasks) : 0 };
  });
  assert.equal(longest.rows, 200);
  assert.ok(longest.max < 50, 'long task ' + longest.max);
  console.log('成绩 200 门首次进入：最长 long task ' + longest.max.toFixed(1) + ' ms（< 50 ms 的任务不计入 longtask）');
  await clean(diag);
  await ctx.close();
});

// ---------------- 考试 ----------------
test('考试（iPhone）：最近一场倒计时、分组、全部加入日历（ICS 经宿主 file.save）', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'ios' }, VIEW.iphone);
  await goMobile(page, '考试');
  // 页首只讲下一场（主数字倒计时），列表里不再重复这一场
  const next = page.locator('.exam-next');
  await next.waitFor();
  assert.match(await next.innerText(), /下一场\s*数据结构[\s\S]*7\s*天后/);
  assert.equal(await page.locator('.exam', { hasText: '数据结构' }).count(), 0);
  assert.match(await page.locator('.exam', { hasText: '操作系统' }).first().locator('.exam-cd').innerText(), /62\s*天后/);
  const heads = await page.locator('.page.exams .exam-sec').allInnerTexts();
  assert.ok(heads.some(h => /即将开考/.test(h)) && heads.some(h => /时间待定/.test(h)) && heads.some(h => /已结束/.test(h)), heads.join('|'));
  // 页头只有一个“⋯”：全部加入日历、同步都在菜单里
  await page.getByRole('button', { name: '更多考试操作' }).click();
  await page.getByRole('menuitem', { name: /全部加入日历/ }).click();
  await page.waitForFunction(() => window.__mockHost.calls.some(c => c.op === 'file.save'));
  const [[name, mime]] = await calls(page, 'file.save');
  assert.match(name, /\.ics$/);
  assert.equal(mime, 'text/calendar');
  await clean(diag);
  await ctx.close();
});

test('ui-B13：开考后显示「进行中 · 还剩 N 分钟」而不是「已结束」，每分钟自动刷新，到结束时间才进「已结束」', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos', now: '', clock: '2026-11-03T08:30:00+08:00' });
  await goDesk(page, 'exams');
  // 正在考的那场就是页首的“下一场”
  const card = page.locator('.exam-next', { hasText: '数据结构' });
  await card.waitFor();
  assert.match(await card.innerText(), /正在考\s*数据结构[\s\S]*进行中/);
  assert.match(await card.innerText(), /还剩 90 分钟/);
  await page.clock.runFor(61_000);
  await page.waitForFunction(() => document.querySelector('.exam-next')?.textContent.includes('还剩 89 分钟'));
  await page.clock.runFor(89 * 60_000);
  await page.waitForFunction(() => {
    const d = document.querySelector('.exam-done');
    return d && d.textContent.includes('数据结构');
  });
  await clean(diag);
  await ctx.close();
});

test('考试：出错路径——教务没有考试安排、离线时仍显示上次同步的考试', async () => {
  {
    const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos', fake: { exams: 'none' } });
    await goDesk(page, 'exams');
    const empty = page.locator('.page.exams .empty');
    await empty.waitFor();
    assert.equal(await page.locator('.exam').count(), 0);
    await clean(diag);
    await ctx.close();
  }
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos', fake: { errors: { exams: 'offline' } } });
  await goDesk(page, 'exams');
  await page.locator('.exam').first().waitFor();
  assert.match(await page.locator('.page.exams .banner').first().innerText(), /网络不可用/);
  await clean(diag);
  await ctx.close();
});

// ---------------- 学业 ----------------
async function openRecalc(page) {
  await page.locator('.page.academic').getByRole('button', { name: '更多学业操作' }).click();
  await page.getByRole('menuitem', { name: '请教务重新计算…' }).click();
}
async function startRecalc(page) {
  await openRecalc(page);
  await page.locator('.dialog-actions button', { hasText: '确认重新计算' }).click();
}

test('学业：课组进度可展开；重新计算在「…」菜单中二次确认 → 进度条（ui-B17）→ 完成后更新', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos' });
  await stubHost(page);
  await goDesk(page, 'academic');
  await page.waitForSelector('.ac-sum');
  assert.match(await page.locator('.ac-sum .ac-inprog').innerText(), /在修 \d+ 学分/);
  assert.doesNotMatch(await page.locator('.ac-sum').innerText(), /在教务网站计算过了/);
  assert.match(await page.locator('.ac-ogpa').innerText(), /教务（示例） · \d+月\d+日 \d{2}:\d{2}/);
  assert.doesNotMatch(await page.locator('.ac-ogpa').innerText(), /口径可能不同/);
  const head = page.locator('button.ac-group-head').first();
  await head.click();
  assert.equal(await head.getAttribute('aria-expanded'), 'true');
  assert.ok(await page.locator('.ac-course').count() > 0);
  await openRecalc(page);
  await page.locator('.dialog-actions button', { hasText: '暂不计算' }).click();
  assert.equal(await page.locator('.ac-job').count(), 0, '取消后不提交');
  await startRecalc(page);
  const bar = page.locator('.ac-job [role="progressbar"]');
  await bar.waitFor();
  await page.waitForFunction(() => Number(document.querySelector('.ac-job [role="progressbar"]')?.getAttribute('aria-valuenow')) > 0, null, { timeout: 15_000 });
  await page.locator('.page.academic .banner', { hasText: '教务已重新计算' }).waitFor({ timeout: 20_000 });
  assert.equal(await page.locator('.ac-job').count(), 0);
  await clean(diag);
  await ctx.close();
});

// 2026-12-22 改版：页标题就在导航栏里，操作按钮在它右侧同一行，两者不重叠
test('学业（iPhone）：标题与刷新/「…」按钮同在导航栏一行且不重叠', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'ios' }, VIEW.iphone);
  await goMobile(page, '学业');
  await page.waitForSelector('.ac-sum');
  const pos = await page.evaluate(() => {
    const h = document.querySelector('.page.academic .page-title').getBoundingClientRect();
    const a = document.querySelector('.page.academic .page-actions').getBoundingClientRect();
    const n = document.querySelector('.page.academic .nav-bar').getBoundingClientRect();
    return { hRight: h.right, hTop: h.top, hBottom: h.bottom, aLeft: a.left, aTop: a.top, aBottom: a.bottom, nTop: n.top, nBottom: n.bottom };
  });
  assert.ok(pos.aTop >= pos.nTop - 1 && pos.aBottom <= pos.nBottom + 1, '操作按钮在导航栏内：' + JSON.stringify(pos));
  assert.ok(pos.hTop >= pos.nTop - 1 && pos.hBottom <= pos.nBottom + 1, '标题在导航栏内：' + JSON.stringify(pos));
  assert.ok(pos.hRight <= pos.aLeft + 1, '标题在操作按钮左侧、不重叠：' + JSON.stringify(pos));
  await clean(diag);
  await ctx.close();
});

test('学业：提交结果未知时先引导去教务核对，再次提交要二次确认；请求失败给重试', async () => {
  {
    const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos', fake: { academic: 'unknown' } });
    await stubHost(page);
    await goDesk(page, 'academic');
    await page.waitForSelector('.ac-sum');
    await startRecalc(page);
    const card = page.locator('.ac-job', { hasText: '提交结果未知' });
    await card.waitFor({ timeout: 20_000 });
    await card.getByRole('button', { name: '打开教务网站核对' }).click();
    await page.waitForFunction(() => window.__mockHost.calls.some(c => c.op === 'open.url'));
    await card.getByRole('button', { name: '仍要重新提交…' }).click();
    assert.match(await page.getByRole('alertdialog').innerText(), /确认要重新提交吗/);
    await page.keyboard.press('Escape');
    await clean(diag);
    await ctx.close();
  }
  {
    // 教务已算完、只是刷新学业数据失败：给「从教务更新」，不给重新提交
    const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos', fake: { academic: 'refresh-fail' } });
    await stubHost(page);
    await goDesk(page, 'academic');
    await page.waitForSelector('.ac-sum');
    await startRecalc(page);
    const b = page.locator('.page.academic .banner', { hasText: '教务已重新计算，但学业数据没有更新' });
    await b.waitFor({ timeout: 20_000 });
    assert.equal(await b.getByRole('button', { name: '从教务更新' }).count(), 1);
    assert.equal(await page.getByRole('button', { name: /重新提交|重试/ }).count(), 0);
    await clean(diag);
    await ctx.close();
  }
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos', fake: { academic: 'fail' } });
  await stubHost(page);
  await goDesk(page, 'academic');
  await page.waitForSelector('.ac-sum');
  await startRecalc(page);
  const card = page.locator('.page.academic .banner', { hasText: '暂时无法请求计算' });
  await card.waitFor({ timeout: 20_000 });
  assert.match(await card.innerText(), /没有提交成功/);
  assert.equal(await card.getByRole('button', { name: /重试/ }).count(), 1);
  await clean(diag);
  await ctx.close();
});

test('学业：未登录时给登录入口；登录过期横幅', async () => {
  {
    const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos', seed: 'empty' });
    await goDesk(page, 'academic');
    const empty = page.locator('.page.academic .empty');
    await empty.waitFor();
    assert.equal(await empty.getByRole('button', { name: '去登录' }).count(), 1);
    await clean(diag);
    await ctx.close();
  }
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos', fake: { errors: { completion: 'session-expired' } } });
  await goDesk(page, 'academic');
  await page.waitForSelector('.ac-sum');
  assert.match(await page.locator('.page.academic .banner').first().innerText(), /登录已过期/);
  await clean(diag);
  await ctx.close();
});

// ---------------- 样式按需加载 / 写盘失败提示 ----------------
test('页面样式按需加载：dist/pages/*.css 独立成文件，主样式不含页面规则，进入页面才插入 <link>', async () => {
  const pages = (await readdir(join(UI, 'dist/pages'))).filter(f => f.endsWith('.css'));
  for (const n of ['grades.css', 'exams.css', 'academic.css']) assert.ok(pages.includes(n), n);
  const mainCss = (await readdir(join(UI, 'dist'))).filter(f => f.endsWith('.css'));
  for (const f of mainCss) assert.doesNotMatch(await readFile(join(UI, 'dist', f), 'utf8'), /\.gr-sum|\.exam-next|\.ac-sum/, f);
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos' });
  const links = () => page.evaluate(() => [...document.querySelectorAll('link[rel=stylesheet]')].map(l => l.getAttribute('href')).filter(h => h.includes('pages/')));
  assert.deepEqual(await links(), []);
  await goDesk(page, 'grades');
  await page.waitForSelector('.gr-sum');
  assert.deepEqual(await links(), ['pages/grades.css']);
  assert.equal(await page.locator('.gr-stats').evaluate(e => getComputedStyle(e).display), 'grid');
  await clean(diag);
  await ctx.close();
});

test('写盘失败（AppState.persistence=error）：外壳顶部挂「修改未保存」提示，不挡操作', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'ios', fake: { persistence: 'error' } }, VIEW.iphone);
  const pill = page.locator('.save-pill');
  await pill.waitFor();
  assert.equal(await page.locator('.save-pill-row').getAttribute('role'), 'status');
  assert.match(await pill.innerText(), /修改未保存/);
  // 外层定位容器不挡操作；胶囊本身是按钮，点开看原因与"请先不要清除应用数据"（FE2 遗留，见 r4.test.mjs）。「更多」页不再另挂一条重复横幅
  assert.equal(await page.locator('.save-pill-row').evaluate(e => getComputedStyle(e).pointerEvents), 'none');
  assert.equal(await pill.evaluate(e => e.tagName), 'BUTTON');
  await page.locator('button[data-tab="grades"]').first().click();
  await page.waitForSelector('.gr-sum');
  await page.locator('button[data-tab="more"]').first().click();
  await page.locator('.tabview[data-tab="more"] .page.more').waitFor();
  assert.equal(await page.locator('.tabview[data-tab="more"] .banner', { hasText: '没有保存成功' }).count(), 0);
  assert.equal(await pill.count(), 1);
  await clean(diag);
  await ctx.close();
  // 与离线、演示胶囊同时出现时逐行排开，不互相盖住（手机三枚都在顶部；桌面演示胶囊在右下角）
  for (const [platform, vp] of [['android', VIEW.pixel], ['macos', VIEW.desktop]]) {
    const o = await open(browser, srv.url, { platform, seed: 'demo', fake: { persistence: 'error', offline: true } }, vp);
    const boxes = await o.page.evaluate(() => ['.offline-pill', '.save-pill', '.demo-pill'].map(s => { const r = document.querySelector(s).getBoundingClientRect(); return [r.top, r.bottom, r.left, r.right]; }));
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) {
      const [a, b] = [boxes[i], boxes[j]];
      const overlap = a[0] < b[1] && b[0] < a[1] && a[2] < b[3] && b[2] < a[3];
      assert.equal(overlap, false, platform + '：第 ' + i + '、' + j + ' 枚胶囊重叠');
    }
    await clean(o.diag);
    await o.ctx.close();
  }
});

// ---------------- 契约 v1.3：本机数据已重置 ----------------
test('storageReset：宿主报告本机数据无法解密并已重置 → AppState.storageReset → ui.ready 之后一次性提示，可直接重新登录，看过即确认；重复事件不重复提示', async () => {
  const TEXT = '本机数据无法解密，已重置，请重新登录';
  // FakeApp 与核心一样把 storageReset 经宿主持久化：'reset' = 置上，'dismissed' = UI 确认后清掉
  const acks = page => page.evaluate(() => window.__mockHost.calls.filter(c => c.op === 'prefs.set' && c.args[0] === 'fake_storage_reset').map(c => (c.args[1] === null ? 'dismissed' : 'reset')));
  for (const b of [browser, wk].filter(Boolean)) {
    const { page, ctx, diag } = await open(b, srv.url, { platform: 'ios', fake: { storageReset: 'key-missing' } }, { ...VIEW.iphone, isMobile: false });
    const t = page.locator('.toast', { hasText: TEXT });
    await t.waitFor();
    assert.equal(await t.getAttribute('role'), 'alert');
    assert.deepEqual(await calls(page, 'ui.ready'), [[]], '宿主把事件缓冲到 ui.ready 之后');
    assert.deepEqual(await acks(page), ['reset']);
    // 宿主重复派发：状态再变一次，但不再提示
    await page.evaluate(() => window.__mockHost.emit({ type: 'storageReset', reason: 'corrupt' }));
    await page.waitForFunction(() => window.__mockHost.calls.filter(c => c.op === 'prefs.set' && c.args[0] === 'fake_storage_reset').length === 2);
    await page.waitForTimeout(100);
    assert.equal(await page.locator('.toast:not(.leaving)').count(), 1);
    // 「重新登录」：打开登录，并确认提示（下次启动不再出现）
    await t.locator('button', { hasText: '重新登录' }).click();
    await page.locator('.panel:has(form.login)').waitFor();
    await page.waitForFunction(() => window.__mockHost.calls.some(c => c.op === 'prefs.set' && c.args[0] === 'fake_storage_reset' && c.args[1] === null));
    assert.deepEqual(await acks(page), ['reset', 'reset', 'dismissed']);
    await clean(diag);
    await ctx.close();
  }
  // 运行中收到（已登录、有数据）：档案被清空，提示显示满 15 秒即算看过
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos', now: '', clock: '2026-10-27T10:20:00+08:00' });
  await page.locator('.gr-sum, .side-item[data-tab="grades"]').first().waitFor();
  await page.evaluate(() => window.__mockHost.emit({ type: 'storageReset', reason: 'corrupt' }));
  const t = page.locator('.toast', { hasText: TEXT });
  await t.waitFor();
  assert.equal(await t.locator('button', { hasText: '重新登录' }).count(), 1, '档案已清空（未登录），给登录按钮');
  await page.clock.runFor(14_000);
  assert.deepEqual(await acks(page), ['reset']);
  await page.clock.runFor(1_500);
  await page.waitForFunction(() => window.__mockHost.calls.some(c => c.op === 'prefs.set' && c.args[0] === 'fake_storage_reset' && c.args[1] === null));
  await t.waitFor({ state: 'detached' });
  await clean(diag);
  await ctx.close();
  // 上次的提示没确认、之后已经重新登录：启动时不再说"请重新登录"，直接确认
  const o = await open(browser, srv.url, { platform: 'macos' });
  await o.page.evaluate(() => window.__mockHost.prefs.set('fake_storage_reset', { reason: 'key-missing', at: '2026-10-27T02:00:00.000Z' }));
  await o.page.reload();
  await o.page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  await o.page.waitForFunction(() => window.__mockHost.calls.some(c => c.op === 'prefs.set' && c.args[0] === 'fake_storage_reset' && c.args[1] === null));
  assert.equal(await o.page.locator('.toast', { hasText: TEXT }).count(), 0);
  await clean(o.diag);
  await o.ctx.close();
});

// ---------------- WebKit ----------------
test('WebKit · iPhone 尺寸：成绩（规则面板）、考试、学业三页都能进入，CSP 零违规', async t => {
  if (!wk) { t.skip('webkit 未安装'); return; }
  const { page, ctx, diag } = await open(wk, srv.url, { platform: 'ios', scheme: 'dark' }, { ...VIEW.iphone, isMobile: false });
  await stubHost(page);
  await page.locator('button[data-tab="grades"]').first().click();
  await page.waitForSelector('.gr-sum');
  await page.locator('.gr-rule-foot').click();
  await page.locator('.gr-rule-sheet').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.gr-rule-sheet').waitFor({ state: 'detached' });
  await goMobile(page, '考试');
  await page.locator('.exam-next').waitFor();
  await page.locator('button[data-tab="more"]').first().click();
  await page.locator('.tabview[data-tab="more"] button', { hasText: '学业' }).first().click();
  await page.waitForSelector('.ac-sum');
  await clean(diag);
  await ctx.close();
});
