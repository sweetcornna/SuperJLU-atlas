// 成绩页的页面级状态（模块级 signal：切走 tab 再回来保留筛选与编辑中的方案）。
import { signal } from '@preact/signals';
import type { GpaRuleId, Scheme } from '../../types.ts';

export interface Edit { from: Scheme; initial: Scheme; selected: Set<string> }
export const termSel = signal<string>('all');
export const query = signal('');
export const editing = signal<Edit | null>(null);
export const RULE_SHORT: Record<GpaRuleId, string> = { 'jlu-2016': '吉大旧版', 'jlu-new': '吉大新版', reported: '教务单科绩点' };
