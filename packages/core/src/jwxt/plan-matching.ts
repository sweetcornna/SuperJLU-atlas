import type { Grade } from '../api.ts';
import { parseScore } from '../grades/index.ts';
import type { PlanCourse } from './plan.ts';

type PlanGrade = Pick<Grade, 'code' | 'name' | 'scoreText' | 'term'>;
type SelectedCourse = Pick<PlanGrade, 'name' | 'code'>;

export function displayedPlanStatus(raw: string) {
  if (/在修|修读中/.test(raw)) return '在修';
  if (/未通过|不通过|不及格|未合格|不合格/.test(raw)) return '未通过';
  if (/未修|未完成/.test(raw)) return '未修';
  if (/^(已修|已修读|是|完成|已完成|通过|已通过|合格)$/.test(raw)) return '已修';
}

function courseStatus(course: PlanCourse, score: string, scheduled: boolean): string {
  const status = displayedPlanStatus(course.statusRaw) ?? course.flagStatus;
  if (status) return status;
  if (score) return /^(通过|合格)$/.test(score) || (parseScore(score) ?? 0) >= 60 ? '已修' : '未通过';
  return /^(1|是|true)$/i.test(course.selected) || scheduled ? '在修' : '未修';
}

export function resolvePlanCourses(courses: PlanCourse[], grades: PlanGrade[], slots: SelectedCourse[]) {
  const byCode = new Map<string, PlanGrade>();
  const byName = new Map<string, PlanGrade | null>();
  for (const grade of grades) {
    if (grade.code && !byCode.has(grade.code)) byCode.set(grade.code, grade);
    byName.set(grade.name, byName.has(grade.name) ? null : grade);
  }
  const used = new Set<PlanGrade>();
  function take(grade: PlanGrade | undefined) {
    if (!grade || used.has(grade)) return undefined;
    used.add(grade);
    return grade;
  }
  // Match exact codes across the whole plan before assigning any substitute or name match.
  const names = new Set<string>(), repeated = new Set<string>();
  const matches = courses.map(course => {
    if (names.has(course.name)) repeated.add(course.name);
    names.add(course.name);
    return take(byCode.get(course.code));
  });
  for (const [index, course] of courses.entries()) {
    matches[index] ??= take(byCode.get(course.substituteFrom)) ?? take(byCode.get(course.substituteTo));
  }
  const selectedCodes = new Set<string>();
  const selectedByName = new Map<string, string | null>();
  for (const { code, name } of slots) {
    if (code) selectedCodes.add(code);
    const prior = selectedByName.get(name);
    // 同一课程号的多个上课时段仍是一门课；无法区分的同名条目不给方案补号。
    selectedByName.set(name, prior === undefined || code && code === prior ? code ?? '' : null);
  }
  return courses.map((course, index) => {
    const sameName = course.name && !repeated.has(course.name) ? byName.get(course.name) : undefined;
    // 课名在方案与成绩两侧都唯一时才按课名补齐（课程号随培养方案修订变化时与 v1 一致）；同名多门不借用。
    const grade = matches[index] ?? (sameName ? take(sameName) : undefined);
    const score = course.score || grade?.scoreText || '';
    const slotCode = selectedByName.get(course.name);
    const scheduled = selectedCodes.has(course.code) || !!course.name && !repeated.has(course.name) &&
      typeof slotCode === 'string' && (!course.code || !slotCode);
    return { course, score, term: course.term || grade?.term || '', status: courseStatus(course, score, scheduled) };
  });
}
