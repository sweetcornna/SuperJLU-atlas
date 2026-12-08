// 证明模拟器足以驱动 v1：用 v1 Python 核心（uv run --frozen，隔离 HOME/钥匙串，学校主机全部解析到模拟器）
// 跑一遍完整登录（密码 + 图形码自动识别 + 微信码）与 sync 全部模块，直连与 WebVPN 两条路由。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createSim, REPO_ROOT } from '../src/server.ts';
// @ts-ignore — bench 是 .mjs
import { runDriver } from '../../../bench/lib/v1.mjs';

const hasUv = spawnSync('uv', ['--version']).status === 0;
const EXPECT = { schedule: 35, grades: 79, exams: 12, periods: 11, completionGroups: 10, planCourses: 60, adjustments: 3, oa: 75 };
const DISCOVERY = /\?\*json=1|kzkccx\.do|cxxspjjdxx|cxzxfaxfjd|explore/;

for (const route of ['direct', 'webvpn'] as const) {
  test(`v1 完整登录 + sync 全部模块（${route}）`, { skip: hasUv ? false : '未安装 uv，跳过 v1 端到端', timeout: 240_000 }, async () => {
    const base = process.env.SIM_TEST_TMP ?? join(tmpdir(), 'superjlu-sim');
    mkdirSync(base, { recursive: true });
    const dir = mkdtempSync(join(base, 'v1-'));
    const sim = await createSim({ rttMs: 0, vpnRttMs: 0, certDir: join(dir, 'certs') });
    try {
      const r = await runDriver(sim, join(dir, 'home'), ['e2e', '--route', route]);
      assert.equal(r.code, 0, r.stderr.slice(-3000));
      const { login, sync, blocked } = r.result;
      assert.deepEqual(blocked, [], '不得解析任何非模拟器主机');
      assert.equal(login.two_factor, true);
      assert.equal(login.result.step, 'success');
      assert.equal(login.result.jwxt_ready, true);
      assert.equal(login.result.mode, route);
      assert.equal(login.phases.send_code.captcha_attempts >= 1, true);
      assert.equal(sync.error, null);
      const s = sync.result;
      for (const [k, v] of Object.entries(s)) if (k !== 'term') { assert.equal((v as { ok: boolean }).ok, true, k + ' ' + JSON.stringify(v)); assert.notEqual((v as { available?: boolean }).available, false, k); }
      assert.equal(s.term, '2026-2027-1');
      assert.equal(s.schedule.count, EXPECT.schedule);
      assert.equal(s.grades.count, EXPECT.grades);        // 80 行中 1 门 0 学分被 v1 丢弃
      assert.equal(s.exams.count, EXPECT.exams);
      assert.equal(s.periods.count, EXPECT.periods);
      assert.equal(s.calendar.first_monday, '2026-09-07');
      assert.equal(s.official_gpa.source, 'official');
      assert.equal(s.completion.groups, EXPECT.completionGroups);
      assert.equal(s.plan_courses.count, EXPECT.planCourses);
      assert.deepEqual([s.schedule_adjustments.rows, s.schedule_adjustments.applied], [EXPECT.adjustments, EXPECT.adjustments]);
      assert.equal(s.oa_notices.count, EXPECT.oa);
      assert.deepEqual(sim.stats.unrouted, []);
      const paths = Object.keys(sim.stats.byPath).filter(p => DISCOVERY.test(p) && !p.includes('rxylgpacx.do'));
      assert.deepEqual(paths, [], '应走已知接口，不应触发发现/回退');
      if (route === 'webvpn') assert.ok(sim.stats.viaVpn > 30, 'webvpn 路由下教务请求应经 vpn 前缀');
    } finally {
      await sim.close();
      if (!process.env.SIM_KEEP_TMP) rmSync(dir, { recursive: true, force: true });
    }
  });
}

async function withV1(name: string, fn: (sim: Awaited<ReturnType<typeof createSim>>, home: string) => Promise<void>) {
  const base = process.env.SIM_TEST_TMP ?? join(tmpdir(), 'superjlu-sim');
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, name + '-'));
  const sim = await createSim({ rttMs: 0, vpnRttMs: 0, certDir: join(dir, 'certs') });
  try { await fn(sim, join(dir, 'home')); } finally {
    await sim.close();
    if (!process.env.SIM_KEEP_TMP) rmSync(dir, { recursive: true, force: true });
  }
}
const okRun = (r: { code: number; result: any; stderr: string }) => { assert.equal(r.code, 0, r.stderr.slice(-3000)); return r.result; };

test('v1 官方绩点回退：主路径 500 时改走另一种 rxylgpacx 路径，仍取到官方绩点', { skip: hasUv ? false : '未安装 uv', timeout: 240_000 }, async () => {
  await withV1('gpa', async (sim, home) => {
    okRun(await runDriver(sim, home, ['login']));
    const enc = 'iedu.jlu.edu.cn/jwapp/sys/cjcx/modules%2Acjcx/rxylgpacx/rxylgpacxcx.do';
    const star = 'iedu.jlu.edu.cn/jwapp/sys/cjcx/modules*cjcx/rxylgpacx/rxylgpacxcx.do';
    // 先看 v1 默认先打哪条，再让那条失败
    sim.reset(false);
    let s = okRun(await runDriver(sim, home, ['sync']));
    const first = sim.stats.byPath['POST ' + enc] ? enc : star;
    const other = first === enc ? star : enc;
    assert.equal(s.result.official_gpa.source, 'official');
    sim.opts.failPaths = [first];
    sim.reset(false);
    s = okRun(await runDriver(sim, home, ['sync']));
    assert.equal(s.result.official_gpa.ok, true, JSON.stringify(s.result.official_gpa));
    assert.equal(s.result.official_gpa.source, 'official');
    assert.ok(sim.stats.byPath['POST ' + first] >= 1, '应先尝试主路径');
    assert.ok(sim.stats.byPath['POST ' + other] >= 1, '主路径失败后应回退到另一条路径');
  });
});

test('v1 学业重算：bysc.do 提交、byscjd.do 进度轮询到 100%、CZSJ 更新后重新同步学业', { skip: hasUv ? false : '未安装 uv', timeout: 240_000 }, async () => {
  await withV1('bysc', async (sim, home) => {
    sim.opts.bysc = { durationMs: 800 };
    okRun(await runDriver(sim, home, ['login']));
    okRun(await runDriver(sim, home, ['sync']));
    sim.reset(false);
    const r = okRun(await runDriver(sim, home, ['recalc']));
    assert.equal(r.job.state, 'success', JSON.stringify(r.job));
    assert.equal(sim.stats.byPath['POST iedu.jlu.edu.cn/jwapp/sys/xywccx/modules/xywccx/bysc.do'], 1, '写操作只能提交一次');
    assert.ok(sim.stats.byPath['POST iedu.jlu.edu.cn/jwapp/sys/xywccx/modules/xywccx/byscjd.do'] >= 2, '应轮询进度');
    assert.ok(sim.state.completionCzsj.get('simstu'), 'CZSJ 应被更新');
  });
});
void REPO_ROOT;
