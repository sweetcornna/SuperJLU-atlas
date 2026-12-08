// 学业页纯逻辑：重算任务状态分类（"提交结果未知"不能当成普通可重试失败）、课组进度与课程筛选。
import type { CompletionGroup } from '../../types.ts';

export type JobPhase = 'starting' | 'running' | 'done' | 'calculated' | 'unknown' | 'failed';
export interface JobResult { state: 'running' | 'done' | 'error'; progress?: number; message?: string }

/** 核心在"还没提交到教务"时的失败文案（academic/index.ts）：只有这些才是可以直接重试的普通失败。 */
const NOT_SUBMITTED = /暂时无法请求计算|请检查登录与网络|请先登录|退出演示模式|请确认请求教务/;
/** 已提交、结果无法确认（超时、轮询中断、账号切换…）的文案特征。 */
const UNCONFIRMED = /尚未确认|未确认|结果未知|教务网站查看|不要重复提交/;
/** 教务已确认算完、但随后刷新学业数据失败（核心：state=error，文案以「教务已重新计算。」开头）：不要再提交，只需从教务更新。 */
const CALCULATED = /^教务已重新计算/;
/** 进行中的文案里表明"已经提交给教务"的特征（核心先发"正在请求"，提交成功后才是"教务正在重新计算"）。 */
const SUBMITTED = /教务正在|已完成计算|正在更新学业/;

/**
 * 把 academic.job 的结果分类。api.ts 的 job 只有 running/done/error 三态，没有"是否已提交"字段（见契约变更请求），
 * 所以这里保守处理：error 只有在文案明确是"提交前失败"且从没观察到已提交时才算 failed（可直接重试），其余一律 unknown
 * （提示用户先去教务核对，再决定是否重新提交）。submittedSeen = 之前的轮询里是否已看到提交后的进度。
 */
export function classifyJob(j: JobResult, submittedSeen: boolean): JobPhase {
  if (j.state === 'running') return 'running';
  if (j.state === 'done') return 'done';
  const m = j.message ?? '';
  if (CALCULATED.test(m)) return 'calculated';
  if (UNCONFIRMED.test(m)) return 'unknown';
  if (!submittedSeen && NOT_SUBMITTED.test(m)) return 'failed';
  return 'unknown';
}
/** 这次轮询是否表明已经提交到教务（之后的任何失败都按"结果未知"处理）。 */
export const showsSubmitted = (j: JobResult) => j.state === 'done' || (j.state === 'running' && ((j.progress !== undefined && j.progress > 0) || SUBMITTED.test(j.message ?? '')));
/** 进度：核心给 0–100 的百分数；缺失时为 null（不确定进度条）。 */
export const progressOf = (j: JobResult): number | null => (typeof j.progress === 'number' && Number.isFinite(j.progress) ? Math.max(0, Math.min(1, j.progress / 100)) : null);

export const ratio = (earned: number, required: number) => (required > 0 ? Math.max(0, Math.min(1, earned / required)) : earned > 0 ? 1 : 0);
/** 学分数显示：整数不带小数，其余保留到 0.5 精度的原样（最多 2 位）。 */
export const credit = (n: number) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100));

export type CourseFilter = 'all' | '已修' | '在修' | '未修' | '未通过';
/** 课组（含子课组）里符合筛选的课程数。 */
export function countCourses(g: CompletionGroup, f: CourseFilter): number {
  let n = 0;
  for (const c of g.courses) if (f === 'all' || c.status === f) n++;
  for (const ch of g.children) n += countCourses(ch, f);
  return n;
}
/** 全部课组的状态统计（用于筛选器上的数字）。 */
export function statusCounts(groups: CompletionGroup[]): Record<CourseFilter, number> {
  const out: Record<CourseFilter, number> = { all: 0, 已修: 0, 在修: 0, 未修: 0, 未通过: 0 };
  const walk = (g: CompletionGroup) => {
    for (const c of g.courses) { out.all++; if (c.status in out) out[c.status as CourseFilter]++; }
    g.children.forEach(walk);
  };
  groups.forEach(walk);
  return out;
}
/** 全部课组（含子课组）的 code。 */
export function allCodes(groups: CompletionGroup[]): string[] {
  const out: string[] = [];
  const walk = (g: CompletionGroup) => { out.push(g.code); g.children.forEach(walk); };
  groups.forEach(walk);
  return out;
}
/** 课组还差的学分（已满足为 0）。 */
export const remaining = (g: Pick<CompletionGroup, 'required' | 'earned'>) => Math.max(0, Math.round((g.required - g.earned) * 100) / 100);
