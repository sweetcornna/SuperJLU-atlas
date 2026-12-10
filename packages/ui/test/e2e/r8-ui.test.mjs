// R8 前端审查（UI8-1、UI8-2、UI8-4、UI8-5、UI8-6、⌘+Enter）按用户操作路径的复现与回归。FakeApp + 内存宿主，不联网。
// 真实核心才能复现的（UI8-3 教务成绩的课程类别、C8-6 导出默认闹钟、UI8-4 全部失败）见 r8-ui-real.test.mjs。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, canLaunch, startServer, open, VIEW } from './helpers.mjs';

let browser, srv;
before(async () => { browser = await launch(); srv = await startServer(); });
after(async () => { await browser?.close(); await srv?.close(); });

const faults = (page, f) => page.evaluate(v => window.__mockHost.prefs.set('fake_faults', v), f);
const live = page => page.locator('.toast:not(.leaving)');
const utf8b64 = s => Buffer.from(s, 'utf8').toString('base64');
async function clean(diag, ctx) {
  assert.deepEqual(await diag.cspNow(), [], 'CSP 零违规');
  assert.deepEqual(diag.external, [], '零外部请求');
  assert.deepEqual(diag.errors, [], '零控制台错误');
  await ctx.close();
}

// ---------------- UI8-1 ----------------
test('UI8-1 课表：提交新修改时替换旧提示与撤销按钮，撤销只还原最新的修改', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos' });
  await page.locator('.course', { hasText: '数据结构' }).first().click();
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  await page.getByText('只改第 8 周', { exact: true }).click();
  await page.getByLabel('地点').fill('新甲室');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await live(page).filter({ hasText: '已只修改第 8 周' }).waitFor();
  // 趁提示还在：另一门课「本周不上」
  await page.locator('.course', { hasText: '操作系统' }).first().click();
  await page.getByRole('button', { name: '本周不上' }).click();
  await live(page).filter({ hasText: '「操作系统」已标记为不上' }).waitFor({ timeout: 2000 });
  assert.deepEqual(await live(page).allInnerTexts().then(a => a.map(s => s.replace(/\s+/g, ' ').trim())), ['第 8 周的「操作系统」已标记为不上 撤销'], '屏上只剩新提示');
  assert.equal(await page.getByRole('button', { name: '撤销', exact: true }).count(), 1);
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await page.locator('.course', { hasText: '操作系统' }).first().waitFor();
  assert.match(await page.locator('.course', { hasText: '数据结构' }).first().innerText(), /新甲室/, '前一项修改不受影响');
  await page.waitForTimeout(300);
  assert.equal(await page.getByRole('button', { name: '撤销', exact: true }).count(), 0, '旧的撤销按钮不会再出现');
  await clean(diag, ctx);
});

test('UI8-1（导入）更多页导入课表修改后马上到课表改一项：屏上只剩新提示，撤销只还原新修改', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos' });
  await page.locator('[data-tab="more"]').first().click();
  await page.waitForSelector('.account-card');
  await page.getByRole('button', { name: /导入课表修改/ }).click();
  await page.locator('#import-text').fill(JSON.stringify({ ops: [{ id: 'a2', op: 'add', course: { name: '讨论课', teacher: '', location: '图书馆', weekday: 6, start: 3, end: 4, weeks: [9] } }] }));
  await page.getByRole('button', { name: '导入 1 项' }).click();
  await live(page).filter({ hasText: '已导入 1 项课表修改' }).waitFor();
  await page.locator('[data-tab="schedule"]').first().click();
  await page.locator('.course', { hasText: '操作系统' }).first().click();
  await page.getByRole('button', { name: '本周不上' }).click();
  // 修复前：新提示排在导入提示后面，屏上的「撤销」是导入那条，点下去还原的却是这次「本周不上」
  await live(page).filter({ hasText: '「操作系统」已标记为不上' }).waitFor({ timeout: 2000 });
  assert.equal(await page.getByRole('button', { name: '撤销', exact: true }).count(), 1, '导入的撤销按钮被新提示替换');
  assert.equal(await live(page).filter({ hasText: '已导入' }).count(), 0);
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await page.locator('.course', { hasText: '操作系统' }).first().waitFor();
  await clean(diag, ctx);
});

// ---------------- UI8-2 ----------------
async function loginSaved(page) {
  // 已保存密码的账号：密码留空 → 微信验证码 → 完成登录
  await page.locator('form.login').waitFor();
  await page.locator('#login-user').fill('zhangsan2124');
  await page.locator('form.login .login-actions .btn-primary').click();
  await page.locator('#login-code').fill('123456');
  await page.locator('form.login .login-actions .btn-primary').click();
  await page.locator('form.login').waitFor({ state: 'detached' });
}

test('UI8-2 教室：读取校区遇到会话过期 → 到「更多」退出再登录同一账号 → 回到教室，自动重读并出现查询表单', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos' });
  await faults(page, { roomsMeta: 'session' });
  await page.locator('[data-tab="rooms"]').first().click();
  await page.locator('.rooms .empty', { hasText: '登录已过期' }).waitFor();
  await faults(page, {});
  await page.locator('[data-tab="more"]').first().click();
  await page.locator('.account-card .account-row').click(); // 退出登录在「账号」子页
  await page.locator('.stack-page.pushed').getByRole('button', { name: '退出登录' }).click();
  await page.locator('.panel').getByRole('button', { name: '退出登录' }).click();
  await page.locator('.account-card').getByRole('button', { name: '登录' }).click();
  await loginSaved(page);
  await page.locator('[data-tab="rooms"]').first().click();
  await page.waitForSelector('.rooms-form', { timeout: 3000 });
  assert.equal(await page.locator('.rooms .empty', { hasText: '登录已过期' }).count(), 0);
  await clean(diag, ctx);
});

test('UI8-2 教室：「登录已过期」页可以直接重试；在原地「重新登录」成功后也自动重读', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'windows' });
  await faults(page, { roomsMeta: 'session' });
  await page.locator('[data-tab="rooms"]').first().click();
  const expired = page.locator('.rooms .empty', { hasText: '登录已过期' });
  await expired.waitFor();
  await faults(page, {});
  await expired.getByRole('button', { name: '重试' }).click();
  await page.waitForSelector('.rooms-form', { timeout: 3000 });
  await clean(diag, ctx);
  const o = await open(browser, srv.url, { platform: 'windows' });
  await faults(o.page, { roomsMeta: 'session' });
  await o.page.locator('[data-tab="rooms"]').first().click();
  await o.page.locator('.rooms .empty', { hasText: '登录已过期' }).getByRole('button', { name: '重新登录' }).click();
  await faults(o.page, {});
  await loginSaved(o.page);
  await o.page.waitForSelector('.rooms-form', { timeout: 3000 });
  await clean(o.diag, o.ctx);
});

// ---------------- UI8-4 ----------------
test('UI8-4 离线：侧栏「同步」与 ⌘R 都提示同步失败，侧栏保留最近一次成功的时间', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos', latency: 200 });
  const label = page.locator('.side-sync-btn .side-label');
  assert.equal(await label.innerText(), '已同步 07:42');
  await page.evaluate(() => window.__mockHost.emit({ type: 'network', online: false }));
  await page.locator('.offline-pill').waitFor();
  await page.locator('.side-sync-btn').click();
  await live(page).filter({ hasText: /^同步失败/ }).waitFor({ timeout: 3000 });
  assert.equal(await page.locator('.toast', { hasText: '同步完成' }).count(), 0);
  await page.waitForFunction(() => !document.querySelector('.side-sync-btn')?.disabled);
  assert.equal(await label.innerText(), '已同步 07:42', '失败时刻不当作同步时间');
  await page.keyboard.press('Meta+r');
  await page.locator('.side-sync-btn', { hasText: '正在同步' }).waitFor();
  await page.waitForFunction(() => !document.querySelector('.side-sync-btn')?.disabled);
  await live(page).filter({ hasText: /^同步失败/ }).waitFor({ timeout: 3000 });
  assert.equal(await page.locator('.toast', { hasText: '同步完成' }).count(), 0);
  assert.equal(await label.innerText(), '已同步 07:42');
  await clean(diag, ctx);
});

test('UI8-4 登录后自动同步部分失败：说出哪几项没有更新，不说「同步完成」；之后全部成功才说「同步完成」', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos', seed: 'empty' });
  await page.evaluate(() => { window.open = () => null; });
  await faults(page, { sync: { grades: 'school-down', exams: 'school-down' } });
  await page.getByRole('button', { name: '登录并同步' }).click();
  await page.locator('#login-user').fill('nocode');
  await page.locator('#login-pw').fill('pass');
  await page.locator('form.login .login-actions .btn-primary').click();
  await live(page).filter({ hasText: '成绩、考试' }).waitFor({ timeout: 3000 });
  assert.equal(await page.locator('.toast', { hasText: '同步完成' }).count(), 0);
  await faults(page, {});
  await page.locator('.side-sync-btn').click();
  await live(page).filter({ hasText: '同步完成' }).waitFor({ timeout: 3000 });
  await clean(diag, ctx);
});

test('UI8-4 侧栏：只有失败记录、没有已知成功时间时显示「同步失败」，不把失败时刻当同步时间', async () => {
  const all = Object.fromEntries(['schedule', 'grades', 'exams', 'calendar', 'periods', 'officialGpa', 'completion', 'plan', 'adjustments', 'notices'].map(m => [m, 'offline']));
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'windows', fake: { errors: all } });
  assert.equal(await page.locator('.side-sync-btn .side-label').innerText(), '同步失败');
  await clean(diag, ctx);
});

// ---------------- UI8-5 ----------------
test('UI8-5 成绩：换一份没有所选学期的成绩单后，学期标签、汇总、规则对比统一回到「全部」', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos' });
  const pick = csv => page.evaluate(f => { const h = window.__mockHost; h.file.pick = async () => f; }, { name: '成绩单.csv', data: utf8b64(csv) });
  const importCsv = async csv => {
    await pick(csv);
    await page.getByRole('button', { name: '更多成绩操作' }).click();
    await page.getByRole('menuitem', { name: '导入成绩单…' }).click();
    await page.getByRole('button', { name: '选择成绩单文件' }).click();
    await page.getByRole('button', { name: '查看导入的成绩' }).click();
  };
  await page.locator('.side-item[data-tab="grades"]').click();
  await page.waitForSelector('.gr-sum');
  await importCsv('课程名称,成绩,学分,学期\n计算机图形学,95,2,2026-2027-1\n人工智能,80,3,2026-2027-2\n');
  // 学期在「计算范围」面板里选（方案 · 学期 · 来源合成一个按钮）
  const scope = page.locator('.gr-scope');
  await scope.click();
  await page.getByRole('radio', { name: '2026–2027 第一学期' }).click();
  await page.keyboard.press('Escape');
  assert.match(await scope.innerText(), /· 26–27 第一学期 ·/);
  await importCsv('课程名称,成绩,学分,学期\n高等数学,90,3,2025-2026-1\n线性代数,75,2,2025-2026-2\n');
  await page.waitForFunction(() => document.querySelectorAll('.gr-row').length === 2);
  assert.match(await scope.innerText(), /· 全部学期 ·/, '学期回到全部');
  assert.equal(await page.locator('.gr-stat', { hasText: '加权平均分' }).locator('dd').innerText(), '84.00');
  await page.locator('.gr-rule-foot').click();
  const cmp = page.locator('.gr-compare');
  await cmp.waitFor();
  assert.match(await cmp.locator('p').first().innerText(), /全部学期/, '规则对比按全部学期');
  assert.notEqual(await cmp.locator('tr[aria-current="true"] td').first().innerText(), '—', '当前规则的绩点不是 —');
  await page.keyboard.press('Escape');
  await scope.click();
  assert.equal(await page.getByRole('radio', { name: '全部学期' }).getAttribute('aria-checked'), 'true', '面板里勾的也是全部学期');
  await page.keyboard.press('Escape');
  await clean(diag, ctx);
});

// ---------------- UI8-6 ----------------
test('UI8-6 手机：考试结束后「更多」的待考数随之减少，与考试页一致', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'ios', now: '', clock: '2026-11-03T07:50:00+08:00' }, VIEW.iphone);
  const examsRow = page.locator('.tabview[data-tab="more"] .row', { hasText: '考试' }).first();
  await page.locator('button[data-tab="more"]').first().click();
  assert.equal(await examsRow.locator('.row-value').innerText(), '4');
  await examsRow.click();
  await page.locator('.exam-next', { hasText: '数据结构' }).waitFor(); // 最近一场在页首
  await page.clock.runFor(2 * 3600_000 + 20 * 60_000);
  await page.waitForFunction(() => document.querySelector('.exam-done')?.textContent.includes('数据结构'));
  assert.match(await page.locator('.page.exams .page-head').innerText(), /3 场待考/);
  await page.locator('button[data-tab="more"]').first().click();
  await page.waitForFunction(() => document.querySelector('.tabview[data-tab="more"]:not([hidden])'));
  assert.equal(await examsRow.locator('.row-value').innerText(), '3', '与考试页的「3 场待考」一致');
  await clean(diag, ctx);
});

// ---------------- ⌘+Enter ----------------
for (const [kind, platform, keys] of [['chromium', 'macos', 'Meta+Enter'], ['chromium', 'windows', 'Control+Enter'], ['webkit', 'macos', 'Meta+Enter']]) {
  test(`教室：${keys} 提交查询，浮层打开时不在背后查询（${kind} / ${platform}）`, async t => {
    let b = browser;
    if (kind === 'webkit') {
      if (!(await canLaunch('webkit'))) { t.skip('webkit 未安装'); return; }
      b = await launch('webkit');
      t.after(() => b.close());
    }
    const { page, ctx, diag } = await open(b, srv.url, { platform });
    await page.locator('[data-tab="rooms"]').first().click();
    await page.waitForSelector('.rooms-form');
    await page.getByRole('radio', { name: '前卫南区' }).click();
    await page.keyboard.press(keys);
    await page.waitForSelector('.rooms-sum h2', { timeout: 3000 });
    assert.match(await page.locator('.rooms-sum h2').innerText(), /找到 \d+ 间空教室/);
    // 浮层打开时不在背后查询
    await page.locator('.rooms-results .row').first().waitFor();
    await page.getByRole('button', { name: '收藏楼宇' }).click();
    await page.locator('.panel').waitFor();
    await page.evaluate(() => {
      window.__busy = 0;
      new MutationObserver(() => { if (document.querySelector('.rooms-results[aria-busy="true"]')) window.__busy++; }).observe(document.body, { subtree: true, childList: true, attributes: true });
    });
    await page.keyboard.press(keys);
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => window.__busy), 0, '浮层打开时不在背后查询');
    await clean(diag, ctx);
  });
}
