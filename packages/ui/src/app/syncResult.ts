// 全量同步的结果（UI8-4）：核心把各模块的失败放在 sync.all() 的返回值里而不是抛错——按模块判定全部成功 / 部分成功 / 失败；
// 侧栏「已同步 HH:MM」只认成功的模块（失败模块的 at 是失败时刻），全部失败时保留上一次成功的时间。
// 快捷键、侧栏按钮（keys.ts runCommand）与登录后的自动同步（login）共用，提示与「正在同步…」同一个 key 原位替换。
import type { ModuleId, ModuleStatus } from '../types.ts';
import { ctx, profileOf, state } from './context.ts';
import { toast } from './toast.ts';

type SyncMap = Record<ModuleId, ModuleStatus>;
const NAMES: Record<ModuleId, string> = { schedule: '课表', grades: '成绩', exams: '考试', calendar: '校历', periods: '作息时间', officialGpa: '教务绩点', completion: '学业进度', plan: '培养方案', adjustments: '调课', notices: '通知' };

/** stale（学期未确认、换账号中途）不算失败；只要有 error 就说出来。全部 stale = 整批作废（同步途中换了档案，UI9-3）：返回 null，不提示。 */
export function syncOutcome(res: SyncMap): { kind: 'ok' | 'partial' | 'error'; text: string } | null {
  const all = Object.entries(res) as [ModuleId, ModuleStatus][];
  if (all.every(([, s]) => s.status === 'stale')) return null;
  const bad = all.filter(([, s]) => s.status === 'error');
  if (!bad.length) return { kind: 'ok', text: '同步完成' };
  const why = [...new Set(bad.map(([, s]) => (s.error?.message ?? '').replace(/。$/, '')).filter(Boolean))].join('；');
  if (bad.length === all.length) return { kind: 'error', text: '同步失败' + (why && '：' + why) };
  return { kind: 'partial', text: '部分内容没有更新：' + bad.map(([m]) => NAMES[m] ?? m).join('、') + (why && '（' + why + '）') };
}

export const SYNC_TOAST = 'sync';
/** 同步结果提示；login：登录后的自动同步（失败时说明登录本身已成功）。 */
export function syncToast(res: SyncMap, login = false) {
  const o = syncOutcome(res);
  if (o) toast(o.kind === 'ok' ? o.text : (login ? (o.kind === 'error' ? '登录成功，但' : '登录成功，') : '') + o.text, { kind: o.kind === 'ok' ? 'ok' : 'error', key: SYNC_TOAST });
}

/**
 * 全量同步并提示结果（侧栏、⌘R、宿主命令与登录后的自动同步共用）。UI9-3：记下发起时的档案（登录后传登录的账号），
 * 结果或错误回来时档案已换（退出登录、换账号、进出演示）就不提示——那是旧档案的任务，它的提示已随档案切换收起（main.tsx）。
 */
export function syncAll(failText: (e: unknown) => string, login = false, owner = profileOf(state.peek())) {
  const mine = () => owner === profileOf(state.peek());
  return ctx.app.sync.all().then(r => { if (mine()) syncToast(r, login); }, e => { if (mine()) toast(failText(e), { kind: 'error', key: SYNC_TOAST }); });
}

export interface OkMemo { owner: string; at: string | null }
/** 最近一次成功同步的时间：owner（账号 / 演示）变了就重新算。 */
export function lastSuccess(prev: OkMemo | null, owner: string, sync: SyncMap): OkMemo {
  let at = prev && prev.owner === owner ? prev.at : null;
  for (const s of Object.values(sync)) if (s.status === 'ok' && s.at && (!at || s.at > at)) at = s.at;
  return { owner, at };
}
