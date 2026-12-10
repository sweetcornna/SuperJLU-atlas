// 登录全分支（FakeApp 按账号名模拟核心的每个 LoginStep）：成功、密码错、锁定、网络、学校故障、图形码重试、验证码错、
// 发码限流、流程失效、直连失败 → 改用 WebVPN、WebVPN 分支、无需二次认证、取消立即生效（ui-B18）、会话过期重登、已保存账号切换/删除。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, canLaunch, startServer, open, VIEW } from './helpers.mjs';

let browser, srv;
before(async () => { browser = await launch(); srv = await startServer(); });
after(async () => { await browser?.close(); await srv?.close(); });

const sheet = page => page.locator('.panel:has(form.login)');
const primary = page => page.locator('form.login .login-actions .btn-primary');
const banner = page => page.locator('form.login .banner');
const lastPrefs = async page => (await page.waitForFunction(() => window.__mockHost.calls.filter(c => c.op === 'prefs.set' && c.args[0] === 'fake_prefs').at(-1)?.args[1] ?? null)).jsonValue();
async function openLoginFromEmpty(page) {
  await page.evaluate(() => { window.open = () => null; });
  await page.getByRole('button', { name: '登录并同步' }).click();
  await sheet(page).waitFor();
}
async function fill(page, user, pw = 'pass') {
  await page.locator('#login-user').fill(user);
  await page.locator('#login-pw').fill(pw);
  await primary(page).click();
}
async function clean(diag, ctx) {
  assert.deepEqual(await diag.cspNow(), [], 'CSP 零违规');
  assert.deepEqual(diag.external, [], '零外部请求');
  assert.deepEqual(diag.errors, [], '零控制台错误');
  await ctx.close();
}

test('主路径：账号密码 → 自动识别图形码并发送 → 输入 6 位码 → 成功、关闭、开始同步', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos', seed: 'empty' });
  await openLoginFromEmpty(page);
  assert.equal(await page.locator('#login-user').getAttribute('placeholder'), '邮箱前缀，不是学号');
  // 2.0.1 实机：iOS 默认首字母大写并自动纠错，账号会被改写
  assert.deepEqual(await page.locator('#login-user').evaluate(e => [e.getAttribute('autocapitalize'), e.getAttribute('autocorrect'), e.getAttribute('spellcheck')]), ['none', 'off', 'false']);
  assert.equal(await page.locator('.login-mode-hint').count(), 0, '直连不显示多余说明');
  assert.equal(await page.locator('.login-foot').innerText(), '仅支持本科生教务');
  await fill(page, 'zhangsan2124');
  await page.locator('#login-code').waitFor();
  assert.match(await page.locator('.login-passed').innerText(), /账号密码已通过/);
  assert.match(await page.locator('.login-resend').innerText(), /重新发送（\d+s）/, '发码后 60 秒倒计时');
  assert.equal(await page.locator('.login-resend button').isDisabled(), true);
  assert.equal(await primary(page).innerText(), '完成登录');
  await page.locator('#login-code').fill('１２３４５６'); // 全角也认
  assert.equal(await page.locator('#login-code').inputValue(), '123456');
  await primary(page).click();
  await sheet(page).waitFor({ state: 'detached' });
  await page.waitForSelector('.course', { timeout: 5000 }); // 界面显式 sync.all() 后课表出现
  assert.equal((await lastPrefs(page))?.route, 'direct');
  await clean(diag, ctx);
});

for (const [name, user, pw, re, action] of [
  ['密码错误', 'zhangsan2124', 'wrong', /用户名或密码错误/, null],
  ['账号锁定 → 给出统一身份认证入口', 'locked', 'pass', /锁定/, '打开统一身份认证'],
  ['学校故障', 'down', 'pass', /暂时不可用/, null],
  ['网络不通 → 检测连接', 'offline', 'pass', /连不上/, '检测连接'],
]) {
  test('错误：' + name, async () => {
    const { page, ctx, diag } = await open(browser, srv.url, { platform: 'windows', seed: 'empty' });
    await openLoginFromEmpty(page);
    await fill(page, user, pw);
    await banner(page).waitFor();
    assert.match(await banner(page).innerText(), re);
    assert.equal(await page.locator('#login-user').count(), 1, '仍在账号密码表单');
    if (action) {
      assert.equal(await banner(page).locator('.banner-action').innerText(), action);
      await banner(page).locator('.banner-action').click();
      if (action === '打开统一身份认证') {
        const calls = await page.evaluate(() => window.__mockHost.calls.filter(c => c.op === 'open.url').map(c => c.args[0]));
        assert.deepEqual(calls, ['https://cas.jlu.edu.cn/tpass/login']);
      } else {
        await sheet(page).waitFor({ state: 'detached' });
        await page.waitForSelector('.tabview[data-tab="more"]:not([hidden])');
      }
    }
    await clean(diag, ctx);
  });
}

test('图形码识别失败 → 不自动重发，点「重新发送」后才发；验证码错误停在验证码阶段', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'ios', seed: 'empty' }, VIEW.iphone);
  await openLoginFromEmpty(page);
  await fill(page, 'mycaptcha');
  await page.waitForFunction(() => document.querySelector('form.login .login-actions .btn-primary')?.textContent === '重新发送');
  assert.match(await banner(page).innerText(), /没能自动通过校验/);
  await page.waitForTimeout(150);
  const sends = await page.evaluate(() => document.querySelector('form.login .login-actions .btn-primary').textContent);
  assert.equal(sends, '重新发送', 'retry 状态保持，不会自己再发');
  await primary(page).click();
  await page.waitForFunction(() => document.querySelector('form.login .login-actions .btn-primary')?.textContent === '完成登录');
  await page.locator('#login-code').fill('000000');
  await primary(page).click();
  await banner(page).waitFor();
  assert.match(await banner(page).innerText(), /验证码不正确/);
  assert.equal(await page.locator('#login-code').count(), 1);
  await page.locator('#login-code').fill('12345');
  await primary(page).click();
  assert.match(await page.locator('#login-code-err').innerText(), /6 位/, '不足 6 位先在本地拦下');
  await page.locator('#login-code').fill('654321');
  await primary(page).click();
  await sheet(page).waitFor({ state: 'detached' });
  await clean(diag, ctx);
});

test('手动图形验证码（核心 v1.2 captcha?）：自动识别总失败 →「手动输入图形验证码」→ 填错换新图 → 填对发出微信码 → 登录', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'android', seed: 'empty' }, VIEW.pixel);
  await openLoginFromEmpty(page);
  await fill(page, 'manual01');
  await page.waitForFunction(() => document.querySelector('form.login .login-actions .btn-primary')?.textContent === '重新发送');
  assert.match(await banner(page).innerText(), /手动输入/);
  await page.getByRole('button', { name: '手动输入图形验证码' }).click();
  const img = page.locator('.login-captcha img');
  await img.waitFor();
  assert.equal(await img.getAttribute('alt'), '图形验证码图片（4 位数字）');
  assert.match(await img.getAttribute('src'), /^data:image\/png;base64,/);
  assert.equal(await img.evaluate(i => i.naturalWidth > 0), true, '图能解码（CSP img-src 允许 data:）');
  assert.equal(await primary(page).innerText(), '提交并发送微信验证码');
  assert.equal(await page.locator('#login-code').count(), 0, '填图形码时不出现微信验证码输入框');
  await page.locator('#login-captcha').fill('12');
  await primary(page).click();
  assert.match(await page.locator('#login-captcha-err').innerText(), /4 位/, '不足 4 位先在本地拦下');
  await page.locator('#login-captcha').fill('９９９９x9');
  assert.equal(await page.locator('#login-captcha').inputValue(), '9999', '全角转半角、只留 4 位数字');
  await primary(page).click();
  await page.waitForFunction(() => /图形验证码不正确/.test(document.querySelector('form.login .banner')?.textContent ?? ''));
  await img.waitFor();
  assert.equal(await page.locator('#login-captcha').inputValue(), '', '答错后换了新图，输入框清空');
  await page.locator('#login-captcha').fill('1234');
  await primary(page).click();
  await page.locator('#login-code').waitFor();
  assert.equal(await page.locator('.login-captcha').count(), 0);
  assert.equal(await primary(page).innerText(), '完成登录');
  assert.match(await page.locator('.login-resend').innerText(), /重新发送（\d+s）/, '手动发码成功后同样开始 60 秒倒计时');
  await page.locator('#login-code').fill('123456');
  await primary(page).click();
  await sheet(page).waitFor({ state: 'detached' });
  await clean(diag, ctx);
});

test('手动图形码提交后被限流：旧图作废，之后「重新发送」再失败时不会拿旧图让用户填', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos', seed: 'empty' });
  await openLoginFromEmpty(page);
  await fill(page, 'manualbusy');
  await page.getByRole('button', { name: '手动输入图形验证码' }).click();
  await page.locator('.login-captcha img').waitFor();
  await page.locator('#login-captcha').fill('1234');
  await primary(page).click();
  await page.waitForFunction(() => /太频繁/.test(document.querySelector('form.login .banner')?.textContent ?? ''));
  assert.equal(await page.locator('.login-captcha').count(), 0, '出错后图形码区块消失');
  assert.equal(await primary(page).innerText(), '重新发送');
  await primary(page).click();
  await page.waitForFunction(() => /没能自动通过/.test(document.querySelector('form.login .banner')?.textContent ?? ''));
  assert.equal(await page.locator('.login-captcha').count(), 0, '回到 retry 后不重现旧图，要用户重新点「手动输入」取新图');
  await page.getByRole('button', { name: '手动输入图形验证码' }).waitFor();
  await clean(diag, ctx);
});

test('发码被限流：停在验证码阶段并提示稍后；流程失效：回到账号密码并可重新开始', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'android', seed: 'empty' }, VIEW.pixel);
  await openLoginFromEmpty(page);
  await fill(page, 'busy');
  await banner(page).waitFor();
  assert.match(await banner(page).innerText(), /太频繁/);
  assert.equal(await primary(page).innerText(), '重新发送');
  await page.locator('.panel .sheet-head .ibtn').click(); // 关闭 → 取消
  await sheet(page).waitFor({ state: 'detached' });
  await openLoginFromEmpty(page);
  assert.equal(await banner(page).count(), 0, '重新打开不显示上次残留的错误');
  await fill(page, 'expired');
  await page.waitForFunction(() => /失效/.test(document.querySelector('form.login .banner')?.textContent ?? ''));
  assert.equal(await page.locator('#login-user').count(), 1);
  await banner(page).locator('.banner-action', { hasText: '重新开始' }).click();
  assert.equal(await banner(page).count(), 0);
  await clean(diag, ctx);
});

test('直连：验证码通过但进不了教务（need-vpn）→「改用校外 WebVPN 登录」→ WebVPN 流程完成，路由切到 webvpn', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos', seed: 'empty' });
  await openLoginFromEmpty(page);
  await fill(page, 'direct');
  await page.locator('#login-code').waitFor();
  await page.locator('#login-code').fill('123456');
  await primary(page).click();
  await banner(page).waitFor();
  assert.match(await banner(page).innerText(), /WebVPN/);
  await banner(page).locator('.banner-action', { hasText: '改用校外 WebVPN 登录' }).click();
  assert.equal(await page.locator('form.login [role=radio][aria-checked=true]').innerText(), '校外 WebVPN');
  await page.locator('#login-code').waitFor();
  assert.match(await page.locator('.login-passed').innerText(), /WebVPN/);
  await page.locator('#login-code').fill('123456');
  await primary(page).click();
  await sheet(page).waitFor({ state: 'detached' });
  assert.equal((await lastPrefs(page))?.route, 'webvpn');
  await clean(diag, ctx);
});

test('WebVPN 分支：分段切到「校外 WebVPN」直接登录；无需二次认证的账号直接成功', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'linux', seed: 'empty' });
  await openLoginFromEmpty(page);
  await page.getByRole('radio', { name: '校外 WebVPN' }).click();
  assert.match(await page.locator('.login-mode-hint').innerText(), /WebVPN/);
  await fill(page, 'nocode');
  await sheet(page).waitFor({ state: 'detached' });
  assert.equal((await lastPrefs(page))?.route, 'webvpn');
  await clean(diag, ctx);
});

test('ui-B18：发码进行中点「取消」立即关闭并复位，不等进行中的请求；Esc 关闭同样取消', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'macos', seed: 'empty', latency: 4000 });
  await openLoginFromEmpty(page);
  await fill(page, 'zhangsan2124');
  await page.waitForSelector('form.login[aria-busy=true]');
  const t0 = Date.now();
  await page.locator('form.login .login-actions .btn-secondary').click();
  await sheet(page).waitFor({ state: 'detached' });
  assert.ok(Date.now() - t0 < 1500, '取消立即生效：' + (Date.now() - t0) + 'ms');
  await page.waitForTimeout(4500); // 原请求结束后也不会把步骤写回来、不会弹出浮层
  assert.equal(await sheet(page).count(), 0);
  await openLoginFromEmpty(page);
  assert.equal(await page.locator('form.login[aria-busy=true]').count(), 0, '重新打开是干净的表单');
  await page.locator('#login-user').fill('zhangsan2124');
  await page.locator('#login-pw').fill('pass');
  await primary(page).click();
  await page.waitForSelector('form.login[aria-busy=true]');
  await page.keyboard.press('Escape');
  await sheet(page).waitFor({ state: 'detached' });
  await clean(diag, ctx);
});

test('会话过期重登：课表横幅「重新登录」→ 预填已保存账号、密码可留空；已保存账号可删除', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'windows', seed: 'error' });
  await page.locator('.banner .banner-action', { hasText: '重新登录' }).click();
  await sheet(page).waitFor();
  assert.match(await banner(page).first().innerText(), /登录已过期/);
  assert.equal(await page.locator('#login-user').inputValue(), 'zhangsan2124');
  assert.equal(await page.locator('#login-pw').getAttribute('placeholder'), '已保存，可留空直接登录');
  await primary(page).click(); // 空密码 + 已保存账号
  await page.locator('#login-code').waitFor();
  await page.locator('.panel .sheet-head .ibtn').click();
  await sheet(page).waitFor({ state: 'detached' });
  await page.locator('.banner .banner-action', { hasText: '重新登录' }).click();
  await page.getByRole('button', { name: '删除已保存的账号 zhangsan2124' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '删除' }).click();
  await page.waitForFunction(() => !document.querySelector('.login-accounts'));
  await primary(page).click();
  assert.match(await page.locator('#login-pw-err').innerText(), /请填写密码/, '删除后不能再留空密码');
  await clean(diag, ctx);
});

test('iOS 软键盘：visual viewport 变矮时登录 sheet 抬到键盘上方，账号框与「登录」按钮可见；收起后复位', async () => {
  const { page, ctx, diag } = await open(browser, srv.url, { platform: 'ios', seed: 'empty' });
  // 模拟 WKWebView：键盘只缩小 visualViewport，布局视口（innerHeight）不变
  await page.addInitScript(() => {
    const vv = new EventTarget();
    vv.height = innerHeight; vv.offsetTop = 0; vv.width = innerWidth; vv.offsetLeft = 0; vv.scale = 1; vv.pageTop = 0; vv.pageLeft = 0;
    Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => vv });
    window.__kb = h => { vv.height = innerHeight - h; vv.dispatchEvent(new Event('resize')); };
  });
  await page.reload();
  await openLoginFromEmpty(page);
  const H = await page.evaluate(() => innerHeight), KB = 336;
  // iOS 皮肤的 sheet 四周留 8px 边（悬浮），所以「回到底部」按键盘弹出前的位置比，而不是贴住视口底边
  await page.waitForTimeout(500);
  const rest = await sheet(page).boundingBox();
  assert.ok(H - (rest.y + rest.height) >= 0 && H - (rest.y + rest.height) <= 8 + 1, `sheet 静止时底边 ${rest.y + rest.height} 应在视口底部 8px 以内`);
  await page.evaluate(h => window.__kb(h), KB);
  await page.waitForFunction(() => document.documentElement.hasAttribute('data-kb'));
  await page.waitForTimeout(400);
  const panel = await sheet(page).boundingBox();
  assert.ok(panel.y + panel.height <= H - KB + 1, `sheet 底边 ${panel.y + panel.height} 应在键盘上沿 ${H - KB} 之上`);
  const user = await page.locator('#login-user').boundingBox();
  assert.ok(user.y >= panel.y && user.y + user.height <= H - KB, '账号框在键盘上方');
  await page.evaluate(() => document.querySelector('#login-pw').focus());
  await page.waitForTimeout(400);
  const pw = await page.locator('#login-pw').boundingBox();
  assert.ok(pw.y + pw.height <= H - KB, '聚焦密码框后它在 sheet 内滚到可见处');
  await page.evaluate(() => window.__kb(0));
  await page.waitForFunction(() => !document.documentElement.hasAttribute('data-kb'));
  await page.waitForTimeout(400);
  const back = await sheet(page).boundingBox();
  assert.ok(Math.abs(back.y + back.height - (rest.y + rest.height)) <= 1, '键盘收起后 sheet 回到底部（弹出前的位置）');
  await clean(diag, ctx);
});

test('WebKit：登录主路径', async t => {
  if (!(await canLaunch('webkit'))) { t.skip('webkit 未安装'); return; }
  const wk = await launch('webkit');
  t.after(() => wk.close());
  const { page, ctx, diag } = await open(wk, srv.url, { platform: 'ios', seed: 'empty' }, VIEW.iphone);
  await openLoginFromEmpty(page);
  await fill(page, 'zhangsan2124');
  await page.locator('#login-code').waitFor();
  await page.locator('#login-code').fill('123456');
  await primary(page).click();
  await sheet(page).waitFor({ state: 'detached' });
  await clean(diag, ctx);
});
