// 成绩页的页面级状态（模块级 signal：切走 tab 再回来保留筛选与编辑中的方案）。
import { signal } from '@preact/signals';
import type { AppState, GpaRuleId, Grade, Scheme } from '../../types.ts';

/** from：编辑的方案（新建时 id 为空）；initial：打开编辑时的勾选（「恢复」用）；owner：账号/演示/数据源，变了就丢弃编辑。 */
export interface Edit { from: Scheme; initial: Set<string>; selected: Set<string>; owner: string }
export const ownerOf = (s: AppState) => (s.demo ? 'demo' : s.account?.username ?? '') + '|' + s.gradeSource;
export const termSel = signal<string>('all');
/** 校验后的学期（UI8-5）：所选学期不在当前成绩里（换了成绩单或数据源）时按「全部」——列表、学期标签、汇总、规则对比都用它。 */
export const termOf = (grades: readonly Grade[], sel = termSel.value) => (sel !== 'all' && !grades.some(g => g.term === sel) ? 'all' : sel);
export const query = signal('');
export const editing = signal<Edit | null>(null);
export const RULE_SHORT: Record<GpaRuleId, string> = { 'jlu-2016': '吉大旧版', 'jlu-new': '吉大新版', reported: '教务单科绩点' };
