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
void REPO_ROOT;
