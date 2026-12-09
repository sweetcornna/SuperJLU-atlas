// 更多页：设置持久化（主题、提醒、连接方式、更新开关在刷新后保留）、验证教务会话（ui-B12）、退出登录、
// 校园服务一键直达（票据 / WebVPN / 演示 / 票据失败）、检测连接与切换建议、导出/导入课表修改、iCal、检查更新指向 Atlas（R1）、
// 关于页署名与许可、隐私说明、小组件说明、离线与过期横幅。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, canLaunch, startServer, open, VIEW } from './helpers.mjs';

let browser, srv;
before(async () => { browser = await launch(); srv = await startServer(); });
after(async () => { await browser?.close(); await srv?.close(); });

const calls = (page, op) => page.evaluate(o => window.__mockHost.calls.filter(c => c.op === o).map(c => c.args), op);
const faults = (page, f) => page.evaluate(v => window.__mockHost.prefs.set('fake_faults', v), f);
const toastText = page => page.locator('.toast').last().innerText();
async function more(page) {
  await page.evaluate(() => { window.open = () => null; });
  await page.locator('[data-tab="more"]').first().click();
  await page.waitForSelector('.account-card');
}
async function clean(diag, ctx) {
  assert.deepEqual(await diag.cspNow(), [], 'CSP 零违规');
  assert.deepEqual(diag.external, [], '零外部请求');
  assert.deepEqual(diag.errors, [], '零控制台错误');
  await ctx.close();
}

test('设置持久化：主题、上课提醒、连接方式、更新开关在刷新后保留', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'windows' });
  await more(page);
  await page.getByRole('radio', { name: '深色' }).click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await page.locator('#more-reminder').click();
  await page.getByRole('menuitemradio', { name: '提前 10 分钟' }).or(page.getByRole('menuitem', { name: '提前 10 分钟' })).click();
  await page.waitForFunction(() => document.querySelector('#more-reminder')?.textContent.includes('提前 10 分钟'));
  assert.ok((await calls(page, 'notify.permission')).length >= 1, '开启提醒前先请求通知权限');
  await page.getByRole('radio', { name: '校外 WebVPN' }).first().click();
  await page.getByRole('switch', { name: '自动检查新版本' }).click();
  await page.waitForFunction(() => document.querySelector('[role=switch][aria-label="自动检查新版本"]')?.getAttribute('aria-checked') === 'false');
  await page.reload();
  await more(page);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  assert.match(await page.locator('#more-reminder').innerText(), /提前 10 分钟/);
  assert.equal(await page.getByRole('radio', { name: '校外 WebVPN' }).first().getAttribute('aria-checked'), 'true');
  assert.equal(await page.getByRole('switch', { name: '自动检查新版本' }).getAttribute('aria-checked'), 'false');
  assert.equal(await page.getByRole('button', { name: /检查更新/ }).isDisabled(), true, '关闭后不能手动检查');
  await clean(diag, ctx);
});

test('ui-B12：「验证教务会话」点击后文字不变，结果用提示告知；退出登录可同时删除保存的密码', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos', latency: 200 });
  await more(page);
  await page.locator('.account-card .account-row').click(); // 验证会话与退出登录在「账号」子页
  const btn = page.getByRole('button', { name: '验证教务会话' });
  await btn.click();
  await page.waitForFunction(() => /教务会话有效/.test(document.querySelector('.toast:last-child')?.textContent ?? ''));
  assert.equal(await btn.innerText(), '验证教务会话');
  await btn.click();
  await page.waitForFunction(() => document.querySelectorAll('.toast').length >= 1);
  assert.equal(await page.getByRole('button', { name: '验证教务会话' }).count(), 1, '第二次点击后仍是同一文字');
  await page.getByRole('button', { name: '退出登录' }).first().click();
  await page.getByRole('switch', { name: '同时删除保存的密码' }).click();
  await page.locator('.panel .btn-danger').click();
  await page.waitForFunction(() => document.querySelector('.account-card')?.textContent.includes('未登录'));
  await page.locator('.account-card').getByRole('button', { name: '登录' }).click();
  await page.locator('form.login').waitFor();
  assert.equal(await page.locator('.login-accounts').count(), 0, '保存的账号已删除');
  await clean(diag, ctx);
});

test('校园服务：需要票据的服务经核心跳转；WebVPN 下改写地址；票据失败给「直接打开」；演示模式直接打开原地址', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'android' }, VIEW.pixel);
  await more(page);
  const jwxtRow = page.getByRole('button', { name: /教务系统/ });
  assert.equal(await jwxtRow.locator('.row-sub').innerText(), '校外需 WebVPN', '校外需 WebVPN 是行内副标题（不是徽标），不再显示服务描述');
  await jwxtRow.click();
  await page.waitForFunction(() => window.__mockHost.calls.some(c => c.op === 'open.url'));
  let urls = (await calls(page, 'open.url')).map(a => a[0]);
  assert.match(urls.at(-1), /^https:\/\/iedu\.jlu\.edu\.cn\/.*ticket=ST-fake/);
  await page.getByRole('radio', { name: '校外 WebVPN' }).first().click();
  await page.getByRole('button', { name: /校园网缴费/ }).click();
  await page.waitForFunction(() => window.__mockHost.calls.filter(c => c.op === 'open.url').length === 2);
  urls = (await calls(page, 'open.url')).map(a => a[0]);
  assert.match(urls.at(-1), /^https:\/\/vpn\.jlu\.edu\.cn\//, '校外 WebVPN 时经 VPN 打开');
  assert.match(await toastText(page), /WebVPN/);
  await faults(page, { campusJump: 'session' });
  await page.getByRole('button', { name: /学在吉大/ }).click();
  await page.locator('.toast', { hasText: '没能自动登录' }).waitFor();
  await page.locator('.toast button', { hasText: '直接打开' }).click();
  await page.waitForFunction(() => window.__mockHost.calls.filter(c => c.op === 'open.url').length === 3);
  assert.equal((await calls(page, 'open.url')).at(-1)[0], 'https://ilearntec.jlu.edu.cn/');
  await clean(diag, ctx);
  const d = await open(browser, srv.url, { platform: 'android', seed: 'demo' }, VIEW.pixel);
  await more(d.page);
  assert.match(await d.page.locator('.account-card').innerText(), /演示模式/);
  await d.page.getByRole('button', { name: /教务系统/ }).click();
  await d.page.waitForFunction(() => window.__mockHost.calls.some(c => c.op === 'open.url'));
  assert.equal((await calls(d.page, 'open.url'))[0][0], 'https://iedu.jlu.edu.cn/jwapp/sys/emaphome/portal/index.do', '演示模式不取票据');
  await clean(d.diag, d.ctx);
});

test('检测连接：校外时建议切换到 WebVPN 并生效；检测失败可重试；演示模式说明不联网', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'linux' });
  await more(page);
  await faults(page, { networkCheck: 'fail' });
  await page.getByRole('button', { name: /检测连接/ }).click();
  await page.getByRole('button', { name: '开始检测' }).click();
  await page.locator('.banner', { hasText: '检测没有完成' }).waitFor();
  await faults(page, { networkCheck: 'offcampus' });
  await page.locator('.banner button', { hasText: '重试' }).click();
  await page.locator('.banner', { hasText: '看起来你在校外' }).waitFor();
  assert.equal(await page.locator('.net-list .pill-bad').count(), 2);
  await page.locator('.banner button', { hasText: '切换到 WebVPN' }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('[role=radio][aria-checked=true]')].some(r => r.textContent.includes('校外 WebVPN')));
  assert.equal((await page.evaluate(() => window.__mockHost.calls.filter(c => c.op === 'prefs.set' && c.args[0] === 'fake_prefs').at(-1).args[1].route)), 'webvpn');
  await clean(diag, ctx);
  const d = await open(browser, srv.url, { platform: 'linux', seed: 'demo', hash: '#/more/network' });
  await d.page.locator('.empty', { hasText: '演示模式不联网' }).waitFor();
  await clean(d.diag, d.ctx);
});

// v1（含 Android 旧包 cn.superjlu.app）「我的课表修改」导出的 superjlu-schedule-edits.json：{version, terms: {学期: [ops]}}，ops 为 v1 形状
const V1_BACKUP = JSON.stringify({ version: 2, terms: { '2026-2027-1': [
  { id: 'a1', op: 'add', course: { name: '自习', teacher: '', location: '图书馆', weekday: 7, start: 1, end: 2, weeks: [8, 9] } },
  { id: 'h1', op: 'hide', target: '数据结构|1|1-2', weeks: [8] },
  { id: 'e1', op: 'edit', target: '计算机网络|5|5-6', set: { location: '逸夫楼C301' } },
] } }, null, 1);

test('老用户迁移：v1 备份文件 / 粘贴文本 → 导入前预览条数与冲突处理 → 导入、可撤销；导出走 file.save、复制备份文本；无效内容不能导入', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos' });
  await page.evaluate(() => {
    HTMLAnchorElement.prototype.click = function () {}; // mock 宿主的下载不真的触发
    const save = window.__mockHost.file.save; window.__saved = [];
    window.__mockHost.file.save = f => { window.__saved.push(f); return save(f); };
    const write = window.__mockHost.clipboard.write; window.__clip = [];
    window.__mockHost.clipboard.write = (t, o) => { window.__clip.push(t); return write(t, o); };
  });
  await more(page);
  assert.equal(await page.locator('.page.more .list-foot').count(), 0, '正常态「更多」页无多余分组脚注');
  await page.getByRole('button', { name: /导出课表修改/ }).click();
  await page.locator('.toast', { hasText: '还没有个人课表修改' }).waitFor();
  // 文件选择入口（有 file-pick 能力）
  await page.evaluate(b => { window.__mockHost.file.pick = async () => ({ name: 'superjlu-schedule-edits.json', mime: 'application/json', data: btoa(String.fromCharCode(...new TextEncoder().encode(b))) }); }, V1_BACKUP);
  await page.getByRole('button', { name: /导入课表修改/ }).click();
  assert.match(await page.locator('#more-migrate').innerText(), /支持旧版或本应用导出的课表修改备份.*旧版账号需重新登录/);
  await page.getByRole('button', { name: '选择备份文件', exact: true }).click();
  const pv = page.locator('.panel .banner', { hasText: '将导入 3 项修改' });
  await pv.waitFor();
  assert.match(await pv.innerText(), /新增课程 1 · 修改 1 · 隐藏 1[\s\S]*第一学期（当前学期）：3 项；本机这个学期没有修改，直接加入[\s\S]*其他学期的修改不受影响/);
  await page.getByRole('button', { name: '导入 3 项' }).click();
  await page.locator('.toast', { hasText: '已导入 3 项课表修改' }).waitFor();
  // 再导入一次：预览提示会替换已有修改
  await page.getByRole('button', { name: /导入课表修改/ }).click();
  await page.locator('#import-text').fill(JSON.stringify({ ops: [{ id: 'a2', op: 'add', course: { name: '讨论课', teacher: '', location: '图书馆', weekday: 6, start: 3, end: 4, weeks: [9] } }] }));
  await page.locator('.panel .banner', { hasText: '将导入 1 项修改' }).waitFor();
  assert.match(await page.locator('.panel .banner').innerText(), /本机这个学期已有 3 项修改，导入后以备份为准替换/);
  await page.getByRole('button', { name: '导入 1 项' }).click();
  await page.locator('.toast', { hasText: '已导入 1 项课表修改' }).locator('button', { hasText: '撤销' }).click();
  await page.locator('.toast', { hasText: '已撤销这次导入' }).waitFor();
  // 导出：文件名沿用 v1 前缀，内容是撤销后的 3 项
  await page.getByRole('button', { name: /导出课表修改/ }).click();
  await page.waitForFunction(() => window.__mockHost.calls.some(c => c.op === 'file.save'));
  const [name, mime] = (await calls(page, 'file.save'))[0];
  assert.match(name, /^superjlu-schedule-edits-2026\d{4}\.json$/);
  assert.equal(mime, 'application/json');
  const doc = JSON.parse(Buffer.from(await page.evaluate(() => window.__saved[0].data), 'base64').toString('utf8'));
  assert.equal(doc.terms?.['2026-2027-1']?.length, 3, '撤销后回到第一次导入的 3 项：' + JSON.stringify(doc).slice(0, 300));
  await page.getByRole('button', { name: /复制备份文本/ }).click();
  await page.locator('.toast', { hasText: '备份文本已复制' }).waitFor();
  assert.equal(JSON.parse(await page.evaluate(() => window.__clip.at(-1))).terms['2026-2027-1'].length, 3);
  // 无效内容：预览直接给原因，导入按钮不可用
  await page.getByRole('button', { name: /导入课表修改/ }).click();
  await page.locator('#import-text').fill('not json');
  assert.match(await page.locator('#import-msg').innerText(), /不是有效的 JSON/);
  assert.equal(await page.locator('.panel .btn-primary', { hasText: '导入' }).isDisabled(), true);
  await page.locator('#import-text').fill(JSON.stringify({ format: 'x', ops: [] }));
  assert.match(await page.locator('#import-msg').innerText(), /这不是 SuperJLU 课表修改备份/);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /导出到日历/ }).click();
  await page.waitForFunction(() => window.__mockHost.calls.filter(c => c.op === 'file.save').length === 2);
  const ics = (await calls(page, 'file.save'))[1];
  assert.match(ics[0], /\.ics$/);
  assert.equal(ics[1], 'text/calendar');
  await clean(diag, ctx);
  const e = await open(browser, srv.url, { platform: 'macos', seed: 'empty' });
  await more(e.page);
  await e.page.getByRole('button', { name: /导出到日历/ }).click();
  await e.page.locator('.toast', { hasText: '还没有课表' }).waitFor();
  assert.equal((await calls(e.page, 'file.save')).length, 0);
  await clean(e.diag, e.ctx);
});

test('迁移：没有文件选择能力的平台只给粘贴入口；导入部分失败时列出原因', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'android' }, VIEW.pixel);
  await page.evaluate(() => { window.__mockHost.file.pick = undefined; });
  await more(page);
  await page.getByRole('button', { name: /导入课表修改/ }).click();
  assert.equal(await page.getByRole('button', { name: '选择备份文件', exact: true }).count(), 0);
  await page.locator('#import-text').fill(JSON.stringify({ version: 1, ops: [
    { id: 'h1', op: 'hide', target: '不存在的课|1|1-2' },
    { id: 'a1', op: 'add', course: { name: '自习', teacher: '', location: '图书馆', weekday: 7, start: 1, end: 2, weeks: [8] } },
  ] }));
  await page.getByRole('button', { name: '导入 2 项' }).click();
  // UI9-2（契约 v1.4 written）：两条都写入了备份；UI10-3：核心的 issues 作为提示列出原文（找不到目标课程的原因在原文里）
  const b = page.locator('.panel .banner', { hasText: '已导入 2 项，有 1 条提示' });
  await b.waitFor();
  assert.match(await b.innerText(), /第 1 条课表修改：找不到对应的课程「不存在的课」/);
  await clean(diag, ctx);
});

test('旧版自动迁移结果（核心 v1.2 legacyLoginNeedsConfirmation）：账号卡与「数据与备份」提示重新登录，登录后提示消失；提醒登记覆盖到哪天', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'windows', seed: 'empty' });
  await page.evaluate(() => window.__mockHost.prefs.set('fake_faults', { legacyLogin: true, reminderThrough: '2026-11-09' }));
  await page.reload();
  await page.waitForSelector('html[data-ready]');
  await more(page);
  assert.match(await page.locator('.account-card').textContent(), /已导入旧版资料，请重新登录一次以确认账号/);
  assert.match(await page.locator('#more-legacy').textContent(), /旧版的登录不能沿用/);
  assert.match(await page.locator('#more-reminder').textContent(), /已安排到 11月9日/);
  await page.locator('.account-card').getByRole('button', { name: '登录' }).click();
  await page.locator('#login-user').fill('zhangsan2124');
  await page.locator('#login-pw').fill('pass');
  await page.locator('form.login .login-actions .btn-primary').click();
  await page.locator('#login-code').fill('123456');
  await page.locator('form.login .login-actions .btn-primary').click();
  await page.waitForSelector('.panel:has(form.login)', { state: 'detached' });
  await page.waitForFunction(() => !document.getElementById('more-legacy'));
  assert.match(await page.locator('.account-card').textContent(), /zhangsan2124/);
  await clean(diag, ctx);
});

test('R1：检查更新发现新版本 → 前往 Atlas 发布页；失败只提示；iOS 不显示检查更新', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'windows' });
  await more(page);
  await faults(page, { update: 'fail' });
  await page.getByRole('button', { name: /检查更新/ }).click();
  await page.locator('.toast', { hasText: '暂时无法检查新版本' }).waitFor();
  await faults(page, { update: 'available' });
  await page.getByRole('button', { name: /检查更新/ }).click();
  await page.locator('.banner', { hasText: '发现新版本 1.2.0' }).waitFor();
  await page.locator('.banner button', { hasText: '前往下载' }).click();
  await page.getByRole('button', { name: /发布页/ }).click();
  await page.waitForFunction(() => window.__mockHost.calls.filter(c => c.op === 'open.url').length === 2);
  const urls = (await calls(page, 'open.url')).map(a => a[0]);
  assert.ok(urls.every(u => u.startsWith('https://github.com/sweetcornna/SuperJLU-atlas/releases')), urls.join(' '));
  await clean(diag, ctx);
  const i = await open(browser, srv.url, { platform: 'ios' }, VIEW.iphone);
  await more(i.page);
  assert.equal(await i.page.getByRole('button', { name: /检查更新/ }).count(), 0);
  await clean(i.diag, i.ctx);
});

test('关于：保留原作者署名与原仓库链接、非官方声明、开源许可全文；隐私说明与小组件说明可打开', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'ios' }, VIEW.iphone);
  await more(page);
  await page.getByRole('button', { name: /关于 SuperJLU/ }).click();
  await page.waitForSelector('.stack-page.pushed .about');
  const about = page.locator('.stack-page.pushed .about');
  assert.match(await about.innerText(), /非吉林大学官方应用/);
  await about.getByRole('button', { name: /原作者 Runa-Asahi/ }).click();
  await about.getByRole('button', { name: /SuperJLU Atlas/ }).click();
  await page.waitForFunction(() => window.__mockHost.calls.filter(c => c.op === 'open.url').length === 2);
  assert.deepEqual((await calls(page, 'open.url')).map(a => a[0]), ['https://github.com/Runa-Asahi/SuperJLU', 'https://github.com/sweetcornna/SuperJLU-atlas']);
  await about.getByRole('button', { name: /^SuperJLU 本应用/ }).click();
  assert.match(await page.locator('.license-text').innerText(), /Copyright \(c\) 2026 Runa-Asahi[\s\S]*Permission is hereby granted/);
  await page.keyboard.press('Escape');
  await page.locator('.license-text').waitFor({ state: 'detached' });
  await page.locator('.stack-page.pushed .back-btn').click();
  await page.getByRole('button', { name: /隐私说明/ }).click();
  assert.match(await page.locator('.stack-page.pushed .privacy').innerText(), /不收集、不上传任何个人数据/);
  await page.locator('.stack-page.pushed .back-btn').click();
  await page.getByRole('button', { name: /小组件/ }).click();
  assert.match(await page.locator('.stack-page.pushed .guide').innerText(), /添加小组件/);
  await clean(diag, ctx);
});

test('状态：离线横幅随宿主 network 事件出现/消失；登录过期给出「重新登录」', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'android', seed: 'error' }, VIEW.pixel);
  await more(page);
  await page.evaluate(() => window.__mockHost.emit({ type: 'network', online: false }));
  await page.locator('.more .banner', { hasText: '当前离线' }).waitFor();
  await page.evaluate(() => window.__mockHost.emit({ type: 'network', online: true }));
  await page.locator('.more .banner', { hasText: '当前离线' }).waitFor({ state: 'detached' });
  await page.locator('.more .banner', { hasText: '登录已过期' }).locator('button', { hasText: '重新登录' }).click();
  await page.locator('form.login').waitFor();
  assert.match(await page.locator('form.login .banner').first().innerText(), /登录已过期/);
  await clean(diag, ctx);
});

test('Android：「小组件与后台设置」经 open.url(superjlu://android-settings) 打开原生页，宿主不支持时回退主框导航；通知权限被拒不保存提醒', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'android' }, VIEW.pixel);
  await more(page);
  assert.equal(await page.getByRole('button', { name: /^小组件 / }).count(), 0, 'Android 用原生设置页代替说明页');
  await page.getByRole('button', { name: /小组件与后台设置/ }).click();
  await page.waitForFunction(() => window.__mockHost.calls.some(c => c.op === 'open.url'));
  assert.deepEqual((await calls(page, 'open.url')).map(a => a[0]), ['superjlu://android-settings']);
  // 旧版 Android 宿主：open.url 拒绝非 http(s) → 主框导航到 /android-settings（原生 WebAssets 拦截）
  await page.route('**/android-settings', r => r.fulfill({ status: 200, contentType: 'text/html', body: '<title>android-settings</title>' }));
  await page.evaluate(() => { window.__mockHost.open.url = async () => { throw Object.assign(new Error('外链必须是 HTTP 或 HTTPS'), { code: 'denied' }); }; });
  await Promise.all([page.waitForURL(/\/android-settings$/), page.getByRole('button', { name: /小组件与后台设置/ }).click()]);
  await ctx.close();
  assert.deepEqual(diag.errors, []);
  const p = await open(browser, srv.url, { platform: 'android', seed: 'empty' }, VIEW.pixel);
  await more(p.page);
  await p.page.evaluate(() => { window.__mockHost.notify.permission = async () => 'denied'; });
  const before = await p.page.locator('#more-reminder').innerText();
  await p.page.locator('#more-reminder').click();
  await p.page.getByRole('menuitemradio', { name: '提前 5 分钟' }).or(p.page.getByRole('menuitem', { name: '提前 5 分钟' })).click();
  await p.page.locator('.toast', { hasText: '没有通知权限' }).waitFor();
  assert.equal(await p.page.locator('#more-reminder').innerText(), before, '未授权时不保存');
  // Android 关掉授权框没选会回 'default'：不保存
  await p.page.evaluate(() => { window.__mockHost.notify.permission = async () => 'default'; });
  await p.page.locator('#more-reminder').click();
  await p.page.getByRole('menuitemradio', { name: '提前 5 分钟' }).or(p.page.getByRole('menuitem', { name: '提前 5 分钟' })).click();
  await p.page.locator('.toast', { hasText: '没有通知权限' }).last().waitFor();
  assert.equal(await p.page.locator('#more-reminder').innerText(), before, '安卓回 default 时不保存');
  await clean(p.diag, p.ctx);
  // R7 Linux #2：Flatpak 门户无法查询权限（回 'default'）时照常保存，只给提示
  const lx = await open(browser, srv.url, { platform: 'linux', seed: 'empty' }, VIEW.desktop);
  await more(lx.page);
  await lx.page.evaluate(() => { window.__mockHost.notify.permission = async () => 'default'; });
  await lx.page.locator('#more-reminder').click();
  await lx.page.getByRole('menuitemradio', { name: '提前 5 分钟' }).or(lx.page.getByRole('menuitem', { name: '提前 5 分钟' })).click();
  await lx.page.locator('.toast', { hasText: '无法确认通知权限' }).waitFor();
  await lx.page.waitForFunction(() => document.querySelector('#more-reminder')?.textContent.includes('提前 5 分钟'));
  await clean(lx.diag, lx.ctx);
});

test('WebKit：更多页设置与关于', async t => {
  if (!(await canLaunch('webkit'))) { t.skip('webkit 未安装'); return; }
  const wk = await launch('webkit');
  t.after(() => wk.close());
  const { page, ctx, diag } = await open(wk, srv.url, { platform: 'macos' });
  await more(page);
  await page.getByRole('radio', { name: '深色' }).click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await page.getByRole('button', { name: /关于 SuperJLU/ }).click();
  await page.waitForSelector('.stack-page.pushed .about');
  await clean(diag, ctx);
});
