import { flatMap } from '../compat.ts';
import type { Completion, CompletionGroup, Grade, PlanCourseQuery, PlanCourseView } from '../api.ts';
import { parseScore } from '../grades/index.ts';
import type { TimetableSlot } from '../timetable/index.ts';
import type { CompletionData, PlanData, PlanNode } from './plan.ts';

const passed = (score: string) => /^(通过|合格)$/.test(score) || (parseScore(score) ?? 0) >= 60;
export function renderCompletion(meta: CompletionData | null, plan: PlanData | null, grades: Grade[],
  slots: TimetableSlot[], includeScheduleOnly = true): Completion | null {
  if (!meta && !plan) return null;
  const known = new Map<string, PlanNode>();
  for (const node of plan?.nodes ?? []) known.set(node.code, node);
  for (const node of meta?.groups ?? []) {
    const existing = known.get(node.code);
    known.set(node.code, existing ? {
      ...existing, required: existing.required ?? node.required, earned: node.earned || existing.earned, parent: existing.parent || node.parent,
    } : node);
  }

  const groups = new Map<string, CompletionGroup>();
  for (const node of known.values()) groups.set(node.code, {
    code: node.code, name: node.name, required: node.required ?? 0, earned: node.earned ?? 0, inProgress: 0, children: [], courses: [],
  });
  const groupsByName = new Map<string, CompletionGroup | null>();
  for (const group of groups.values()) groupsByName.set(group.name, groupsByName.has(group.name) ? null : group);
  const roots: CompletionGroup[] = [];
  const linked = new Map<string, string>();
  for (const node of known.values()) {
    const group = groups.get(node.code)!;
    const parent = groups.get(node.parent);
    let ancestor = parent?.code;
    while (ancestor && ancestor !== node.code) ancestor = linked.get(ancestor);
    if (parent && ancestor !== node.code) {
      parent.children.push(group);
      linked.set(node.code, parent.code);
    } else roots.push(group);
  }
  const gradeByName = new Map<string, Grade>(), gradeByCode = new Map<string, Grade>();
  for (const grade of grades) {
    if (!gradeByName.has(grade.name)) gradeByName.set(grade.name, grade);
    if (grade.code && !gradeByCode.has(grade.code)) gradeByCode.set(grade.code, grade);
  }
  const selected = new Set(slots.map(slot => slot.name));
  const extras: CompletionGroup = { code: 'unmatched', name: '其他课程', required: 0, earned: 0, inProgress: 0, courses: [], children: [] };
  const names = new Set<string>(), codes = new Set<string>();
  for (const course of plan?.courses ?? []) {
    names.add(course.name);
    if (course.code) codes.add(course.code);
    const grade = gradeByCode.get(course.code) ?? gradeByName.get(course.name);
    const score = course.score || grade?.scoreText || '';
    const raw = course.statusRaw;
    const status = /在修|修读中/.test(raw) ? '在修' :
      /未通过|不通过|不及格|未合格|不合格/.test(raw) ? '未通过' :
        /^(?:已修|已修读|是|完成|已完成|通过|已通过|合格)$/.test(raw) ? '已修' :
        score ? passed(score) ? '已修' : '未通过' :
          /^(?:1|是|true)$/i.test(course.selected) || selected.has(course.name) ? '在修' : '未修';
    const group = groups.get(course.groupCode) ?? groupsByName.get(course.group) ?? extras;
    group.courses.push({ code: course.code, name: course.name, credit: course.credit, status,
      score: score || undefined, term: course.term || grade?.term || undefined,
      nature: course.nature, category: course.category, hours: course.hours, examType: course.examType,
      dept: course.dept, substituteFrom: course.substituteFrom, substituteTo: course.substituteTo });
  }
  if (plan && includeScheduleOnly) for (const slot of slots) {
    if (names.has(slot.name) || slot.code && codes.has(slot.code)) continue;
    extras.courses.push({ code: slot.code ?? '', name: slot.name, credit: 0, status: '在修' });
    names.add(slot.name);
    if (slot.code) codes.add(slot.code);
  }
  if (extras.courses.length) roots.push(extras);

  function roll(group: CompletionGroup): number {
    let done = 0;
    for (const child of group.children) {
      done += roll(child);
      group.inProgress += child.inProgress;
    }
    for (const course of group.courses) {
      if (course.status === '已修') done += course.credit;
      if (course.status === '在修') group.inProgress += course.credit;
    }
    group.earned = Math.max(group.earned, Math.round(done * 100) / 100);
    return done;
  }
  for (const group of roots) roll(group);
  return { plan: meta?.plan ?? '', totalRequired: meta?.totalRequired ?? roots.reduce((total, group) => total + group.required, 0),
    totalEarned: meta?.totalEarned ?? roots.reduce((total, group) => total + group.earned, 0),
    groups: roots, fetchedAt: meta?.fetchedAt ?? plan!.fetchedAt };
}

export function selectPlanCourses(groups: CompletionGroup[], query: PlanCourseQuery = {}): PlanCourseView[] {
  const { status, term, nature, group: name } = query;
  return flatMap(groups, group => [
    ...group.courses.filter(course => (!status || course.status === status) && (!term || course.term?.includes(term)) &&
      (!nature || course.nature?.includes(nature) || course.category?.includes(nature)) &&
      (!name || group.name.includes(name)))
      .map(course => ({ ...course, group: group.name, groupCode: group.code })),
    ...selectPlanCourses(group.children, query),
  ]);
}
