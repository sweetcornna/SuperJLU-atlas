// 调起 v1 Python 驱动（uv run --frozen，不改 uv.lock），解析最后一行 RESULT JSON。
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const DRIVER = join(ROOT, 'bench/v1/driver.py');

export function scratchDir(name) {
  const base = process.env.BENCH_SCRATCH ?? join(ROOT, 'bench/.scratch');
  mkdirSync(base, { recursive: true });
  return mkdtempSync(join(base, name + '-'));
}

/** 运行 driver.py；返回 { result, stdout, stderr, code, ms }。 */
export function runDriver(sim, home, argv, { timeoutMs = 600_000, onLine } = {}) {
  return new Promise((res, rej) => {
    const t0 = performance.now();
    const env = { ...process.env, SIM_HTTP_PORT: String(sim.httpPort), SIM_HTTPS_PORT: String(sim.httpsPort), SIM_CA: sim.caFile, SIM_HOME: home, PYTHONDONTWRITEBYTECODE: '1', PYTHONPATH: join(ROOT, 'bench/v1') };
    const p = spawn('uv', ['run', '--frozen', '--extra', 'captcha', '--project', ROOT, 'python', DRIVER, ...argv], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    const timer = setTimeout(() => { p.kill('SIGKILL'); rej(new Error('driver 超时 ' + argv.join(' '))); }, timeoutMs);
    p.stdout.on('data', d => { out += d; if (onLine) for (const l of String(d).split('\n')) if (l.startsWith('RESULT ')) onLine(JSON.parse(l.slice(7)), p); });
    p.stderr.on('data', d => { err += d; });
    p.on('close', code => {
      clearTimeout(timer);
      const line = out.split('\n').reverse().find(l => l.startsWith('RESULT '));
      res({ code, result: line ? JSON.parse(line.slice(7)) : null, stdout: out, stderr: err, ms: performance.now() - t0 });
    });
  });
}

/** 后台启动 driver（ui 子命令），等第一行 RESULT 后返回 { info, proc }。 */
export function startDriver(sim, home, argv) {
  return new Promise((res, rej) => {
    let done = false;
    const env = { ...process.env, SIM_HTTP_PORT: String(sim.httpPort), SIM_HTTPS_PORT: String(sim.httpsPort), SIM_CA: sim.caFile, SIM_HOME: home, PYTHONDONTWRITEBYTECODE: '1', PYTHONPATH: join(ROOT, 'bench/v1') };
    const p = spawn('uv', ['run', '--frozen', '--extra', 'captcha', '--project', ROOT, 'python', DRIVER, ...argv], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    p.stderr.on('data', d => { err += d; });
    p.stdout.on('data', d => { for (const l of String(d).split('\n')) if (!done && l.startsWith('RESULT ')) { done = true; res({ info: JSON.parse(l.slice(7)), proc: p, stderr: () => err }); } });
    p.on('close', code => { if (!done) rej(new Error(`driver 提前退出 ${code}: ${err.slice(-2000)}`)); });
  });
}
