// v1 上的复现（对照组）：
//   ui-B1：课表格子没有 data-d/data-p，双击空白格不会打开 #kb-dlg；
//   ui-B9：没有课的周来回翻，renderGrid 每次都追加一段 #noc，叠出多段“还没有课表数据”。
// 需要本机 uv + 仓库 .venv；不在默认 npm test 里跑：npm run test:v1（V1_HOME 指定临时 HOME，缺省用系统临时目录）。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { startV1, guardCheck, realConfigExists } from '../../scripts/v1-server.mjs';

let v1, v1empty, browser, cfgBefore;
before(async () => {
  cfgBefore = realConfigExists();
  const home = process.env.V1_HOME || mkdtempSync(join(tmpdir(), 'sj-v1-'));
  v1 = await startV1({ home, name: 'b1' });
  v1empty = await startV1({ home, name: 'b9', seed: false });
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); await v1?.close(); await v1empty?.close(); });

test('v1：双击空白格无反应（ui-B1 复现）', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  const external = [];
  page.on('request', r => { if (!/^http:\/\/127\.0\.0\.1:/.test(r.url()) && !/^(data|blob|about):/.test(r.url())) external.push(r.url()); });
  await page.clock.setFixedTime(new Date('2026-10-27T10:20:00+08:00'));
  await page.goto(v1.url);
  await page.waitForSelector('#grid .cls');
  const cells = page.locator('#grid .cell');
  assert.ok((await cells.count()) > 50);
  assert.equal(await page.locator('#grid .cell[data-d]').count(), 0, 'v1 的格子没有 data-d/data-p');
  // 找一个没被课程覆盖的格子（第一节周日通常空）：取格子中心点，确认最上层元素就是 .cell
  const target = await page.evaluate(() => {
    for (const c of document.querySelectorAll('#grid .cell')) {
      const r = c.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
      if (document.elementFromPoint(x, y) === c) return { x, y };
    }
    return null;
  });
  assert.ok(target, '存在空白格');
  await page.mouse.dblclick(target.x, target.y);
  await page.waitForTimeout(400);
  assert.equal(await page.evaluate(() => document.querySelector('#kb-dlg')?.open ?? false), false, 'v1 双击空白格没有打开添加课程对话框');
  assert.deepEqual(external, []);
  await ctx.close();
  const g = guardCheck(cfgBefore);
  assert.equal(g.uvLockUnchanged, true, 'uv.lock 未被改动');
  assert.equal(g.realConfigExists, g.realConfigExistedBefore, '真实 ~/.config/jlu-toolkit 未被创建');
});

test('v1：空课表来回翻周，“还没有课表数据”叠出多段且 id 重复（ui-B9 复现）', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: 'Asia/Shanghai' });
  const page = await ctx.newPage();
  await page.goto(v1empty.url);
  await page.waitForSelector('#noc');
  assert.equal(await page.locator('#noc').count(), 1);
  const next = page.locator('#next');
  for (let i = 0; i < 3; i++) { await next.click(); await page.waitForTimeout(80); }
  const n = await page.locator('[id="noc"]').count();
  assert.ok(n > 1, 'v1 叠出了 ' + n + ' 段 #noc');
  await ctx.close();
});
