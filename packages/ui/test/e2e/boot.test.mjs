// 启动失败（核心 init 拒绝，例如本机存储无法解密）：画出可操作的错误页，画完后通知宿主 ui.failed（不发 ui.ready），
// 恢复操作：重新启动、导出诊断信息（经宿主 file.save；没有这项能力时展开诊断文本）、重置本地数据（二次确认后清空 store）。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, startServer, url, VIEW } from './helpers.mjs';

let browser, srv;
before(async () => { browser = await launch(); srv = await startServer(); });
after(async () => { await browser?.close(); await srv?.close(); });

async function openFailing(opts = {}, ctxOpts = VIEW.iphone) {
  const ctx = await browser.newContext({ ...ctxOpts, colorScheme: opts.scheme ?? 'light', reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  await page.addInitScript(() => {
    globalThis.__SJ_FAKE__ = { init: 'fail' };
    window.__csp = [];
    document.addEventListener('securitypolicyviolation', e => window.__csp.push(e.violatedDirective), true);
  });
  await page.goto(url(srv.url, { platform: 'android', ...opts }));
  await page.waitForSelector('.boot-error');
  return { ctx, page, errors };
}
const calls = (page, op) => page.evaluate(op => window.__mockHost.calls.filter(c => c.op === op).map(c => c.args), op);

test('init 失败：错误页 → ui.failed(init, internal)，不发 ui.ready；只有这一条控制台错误、CSP 零违规', async () => {
  const { page, ctx, errors } = await openFailing();
  await page.waitForFunction(() => window.__mockHost.calls.some(c => c.op === 'ui.failed'));
  assert.deepEqual(await calls(page, 'ui.failed'), [['init', 'internal']]);
  assert.deepEqual(await calls(page, 'ui.ready'), []);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.failed), 'init');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.ready), undefined);
  assert.match(await page.locator('.boot-error-what').innerText(), /读取本机保存的数据时出错/);
  assert.deepEqual(await page.locator('.boot-error-actions .btn-label').allInnerTexts(), ['重新启动', '导出诊断信息', '重置本地数据…']);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /无法解密/);
  assert.deepEqual(await page.evaluate(() => window.__csp), []);
  await ctx.close();
});

test('导出诊断：有 file-save 能力走宿主保存；没有时展开诊断文本', async () => {
  {
    const { page, ctx } = await openFailing();
    await page.getByRole('button', { name: '导出诊断信息' }).click();
    await page.waitForFunction(() => window.__mockHost.calls.some(c => c.op === 'file.save'));
    const [[name, mime]] = await calls(page, 'file.save');
    assert.match(name, /^superjlu-diagnostics-\d{8}T\d{4}\.txt$/);
    assert.equal(mime, 'text/plain');
    assert.match(await page.locator('.boot-error-status').innerText(), /已导出/);
    await ctx.close();
  }
  const { page, ctx } = await openFailing({ extra: 'caps=share' });
  await page.getByRole('button', { name: '导出诊断信息' }).click();
  assert.equal(await page.locator('.boot-error-diag').evaluate(d => d.open), true);
  assert.match(await page.locator('.boot-error-diag pre').innerText(), /阶段: init/);
  assert.deepEqual(await calls(page, 'file.save'), []);
  await ctx.close();
});

test('重置本地数据：先二次确认（可取消），确认后清空 store 并重新启动', async () => {
  const { page, ctx } = await openFailing({}, VIEW.desktop);
  await page.evaluate(async () => { await window.__mockHost.store.set('session', { x: 1 }); await window.__mockHost.store.set('grades', [1]); });
  await page.getByRole('button', { name: '重置本地数据…' }).click();
  const confirm = page.getByRole('group', { name: '确认重置本地数据' });
  assert.equal(await confirm.isVisible(), true);
  await confirm.getByRole('button', { name: '取消' }).click();
  assert.equal(await confirm.isVisible(), false);
  assert.deepEqual(await calls(page, 'store.delete'), []);
  await page.getByRole('button', { name: '重置本地数据…' }).click();
  const nav = page.waitForEvent('framenavigated');
  // 档案打不开时 list 会失败：确认重置必须只走整档清理（契约 v1.3 store.clearAll）
  const cleared = page.evaluate(() => new Promise(r => {
    const h = window.__mockHost, clear = h.store.clearAll.bind(h.store), deletes = [];
    h.store.list = async () => { throw Object.assign(new Error('无法解密'), { code: 'crypto' }); };
    h.store.delete = async n => { deletes.push(n); };
    h.store.clearAll = async () => { await clear(); r({ deletes }); };
  }));
  await confirm.getByRole('button', { name: '确认重置' }).click();
  assert.deepEqual((await cleared).deletes, [], '整档清理，不逐键删除');
  await nav; // 重新启动（reload）
  await page.waitForSelector('.boot-error');
  await ctx.close();
});

test('重置本地数据：旧外壳不认识 store.clearAll（unsupported）时退回逐键删除', async () => {
  const { page, ctx } = await openFailing({}, VIEW.desktop);
  await page.evaluate(async () => { await window.__mockHost.store.set('session', { x: 1 }); await window.__mockHost.store.set('grades', [1]); });
  await page.getByRole('button', { name: '重置本地数据…' }).click();
  const confirm = page.getByRole('group', { name: '确认重置本地数据' });
  const nav = page.waitForEvent('framenavigated');
  const deleted = page.evaluate(() => new Promise(r => {
    const h = window.__mockHost, del = h.store.delete.bind(h.store), seen = [];
    h.store.clearAll = async () => { throw Object.assign(new Error('unknown op'), { code: 'unsupported' }); };
    h.store.delete = async n => { seen.push(n); await del(n); if (seen.length === 2) r(seen.sort()); };
  }));
  await confirm.getByRole('button', { name: '确认重置' }).click();
  assert.deepEqual(await deleted, ['grades', 'session']);
  await nav;
  await page.waitForSelector('.boot-error');
  await ctx.close();
});

test('重新启动：重新加载页面', async () => {
  const { page, ctx } = await openFailing({ scheme: 'dark' });
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  await page.evaluate(() => { window.__marker = 1; });
  await Promise.all([page.waitForEvent('framenavigated'), page.getByRole('button', { name: '重新启动' }).click()]);
  await page.waitForSelector('.boot-error');
  assert.equal(await page.evaluate(() => window.__marker), undefined);
  await ctx.close();
});
