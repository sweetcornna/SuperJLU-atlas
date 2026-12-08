import type { SuperJLU } from '../api.ts';
import { NetworkError, ParseError, SessionExpiredError } from '../internal.ts';
import type { Clock, SchoolClient } from '../internal.ts';
import { fieldString, requireRows } from '../rooms/emap.ts';
import type { Row } from '../rooms/emap.ts';

const app = 'xywccx';
const root = 'https://iedu.jlu.edu.cn/jwapp/sys/xywccx/';
const path = 'modules/xywccx/';
const pollMs = 2_000;
const timeoutMs = 120_000;
const unconfirmed = '尚未确认教务计算完成。请稍后从教务更新，或到教务网站查看。';

type Job = Awaited<ReturnType<SuperJLU['academic']['job']>>;
export interface AcademicSession { epoch: number | undefined; studentId: string }
interface Context {
  client: SchoolClient; clock: Clock;
  /** Integrator refreshes completion and plan for the active account. */
  onCalculated?: (session: AcademicSession) => Promise<void>;
  sessionEpoch?: () => number;
}

export function createAcademicModule({ client, clock, onCalculated, sessionEpoch }: Context): SuperJLU['academic'] {
  const jobs = new Map<string, Job>();
  let active: string | undefined;
  let seq = 0;

  async function summary(): Promise<Row> {
    const r = await client.emap(app, path + 'cxxsscfa.do', { SCLBDM: '04', '*order': '-CZSJ' });
    return requireRows(r, 'cxxsscfa').rows[0] ?? {};
  }

  function finish(id: string, result: Job) {
    jobs.set(id, result);
    if (active === id) active = undefined;
  }

  async function post(endpoint: 'bysc' | 'byscjd', form: Record<string, string>, timeout: number): Promise<unknown> {
    const write = endpoint === 'bysc';
    const r = await client.request('POST', root + path + endpoint + '.do', {
      site: 'jwxt', headers: {
        'X-Requested-With': 'XMLHttpRequest', Origin: 'https://iedu.jlu.edu.cn', Referer: root + '*default/index.do',
      }, form, idempotent: false, ...(write ? { followRedirects: false } : {}), timeoutMs: timeout,
    });
    if (r.status !== 200) throw new NetworkError('http', '教务学业重算请求失败', r.status);
    try { return r.json(); } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      throw new ParseError('academic-response', '教务学业重算返回的内容不是 JSON。');
    }
  }

  async function run(id: string) {
    let submitted = false;
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    const epoch = sessionEpoch?.();
    function requireSameSession() {
      if (sessionEpoch?.() !== epoch) throw new SessionExpiredError('jwxt', '账号或连接方式已切换');
    }
    try {
      const before = await summary();
      let target = before;
      if (!fieldString(target, 'XH') || !fieldString(target, 'PYFADM')) {
        requireSameSession();
        const r = await client.emap(app, path + 'grpyfacx.do');
        const { rows } = requireRows(r, 'grpyfacx');
        const majors = rows.filter(row => fieldString(row, 'XDLXDM') === '01');
        const candidates = majors.length ? majors : rows;
        if (candidates.length !== 1) throw new ParseError('academic', '无法确定培养方案，请在教务网页选择方案');
        target = candidates[0]!;
      }
      const XH = fieldString(target, 'XH'), PYFADM = fieldString(target, 'PYFADM');
      if (!XH || !PYFADM) throw new ParseError('academic', '缺少当前账号的培养方案信息');
      requireSameSession();
      submitted = true;
      const reply = await post('bysc', { XH, PYFADM, BYNJDM: '-', SCLBDM: '04' }, 12_000) as { code?: unknown };
      if (String(reply.code) !== '0') throw new ParseError('academic', '教务未接受重算请求');

      const deadline = clock.now().getTime() + timeoutMs;
      deadlineTimer = setTimeout(() => {
        finish(id, { ...jobs.get(id), state: 'error', message: unconfirmed });
      }, timeoutMs);
      jobs.set(id, { state: 'running', message: '教务正在重新计算，请稍候。' });
      while (active === id) {
        await new Promise<void>(resolve => setTimeout(resolve, pollMs));
        const remaining = deadline - clock.now().getTime();
        if (active !== id || remaining <= 0) break;
        requireSameSession();
        const r = await post('byscjd', { ZXJDKEY: 'BYSC_' + XH }, remaining);
        if (active !== id) break;
        requireSameSession();
        const row = requireRows(r, 'byscjd').rows[0];
        if (!row) continue;
        const totalRaw = fieldString(row, 'ZS'), doneRaw = fieldString(row, 'YWCS');
        const total = Number(totalRaw), done = Number(doneRaw);
        if (!totalRaw || !doneRaw || !Number.isFinite(total) || !Number.isFinite(done) || total < 0 || done < 0) continue;
        if (done < total) {
          jobs.set(id, { state: 'running', progress: Math.floor(done * 100 / total), message: '教务正在重新计算，请稍候。' });
          continue;
        }
        const latest = await summary();
        if (active !== id) break;
        requireSameSession();
        const stamp = fieldString(latest, 'CZSJ');
        if (fieldString(latest, 'XH') !== XH) throw new SessionExpiredError('jwxt', '账号已切换');
        if (fieldString(latest, 'PYFADM') !== PYFADM || !stamp || stamp === fieldString(before, 'CZSJ')) continue;
        clearTimeout(deadlineTimer);
        jobs.set(id, { state: 'running', progress: 100, message: '教务已完成计算，正在更新学业数据。' });
        await onCalculated?.({ epoch, studentId: XH });
        requireSameSession();
        finish(id, { state: 'done', progress: 100, message: '教务已重新计算。' });
        return;
      }
    } catch (error) {
      if (active === id) finish(id, {
        ...jobs.get(id), state: 'error', message: submitted
          ? (error instanceof ParseError && error.where === 'academic-response' ? error.message + unconfirmed : unconfirmed)
          : '暂时无法请求计算，请检查登录与网络。',
      });
    } finally {
      clearTimeout(deadlineTimer);
      if (active === id) finish(id, { ...jobs.get(id), state: 'error', message: unconfirmed });
    }
  }

  return {
    async recalculate(confirm) {
      if (confirm !== true) throw new ParseError('academic', '请确认请求教务重新计算学业');
      if (active) return { jobId: active };
      const id = String(++seq);
      active = id;
      jobs.set(id, { state: 'running', message: '正在请求教务重新计算。' });
      void run(id);
      return { jobId: id };
    },
    async job(id) {
      return jobs.get(id) ?? { state: 'error', message: '本地没有这次重算任务' };
    },
  };
}
