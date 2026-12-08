import type { Grade } from '../api.ts';
import type { PlanCourse } from './plan.ts';

type NamedCourse = Pick<Grade, 'name' | 'code'>;
type PlanGrade = NamedCourse & Pick<Grade, 'credit' | 'scoreText' | 'term'>;

export function displayedPlanStatus(raw: string) {
  if (/在修|修读中|正在修读/.test(raw)) return '在修';
  if (/未通过|不通过|不及格|未合格|不合格/.test(raw)) return '未通过';
  if (/未修|未完成/.test(raw)) return '未修';
  if (/已修|已完成/.test(raw) || /^(是|完成|合格)$/.test(raw) || raw.includes('通过') && !raw.includes('未')) return '已修';
}

function courseStatus(course: PlanCourse, score: string, scheduled: boolean): string {
  const status = displayedPlanStatus(course.statusRaw);
  // 「未修」文字只说明尚未完成：与 v1 一致，有成绩按成绩、本学期已选按在修（v1 plan.merge 的 未修→在修）
  if (status && status !== '未修') return status;
  // 旧缓存的否定标记曾与明确的状态文字共用 flagStatus。
  if (course.flagStatus === '已修' || course.flagStatus === '在修') return course.flagStatus;
  if (score) {
    const passed = /^(通过|合格|优秀|良好|中等|及格)$/.test(score) ||
      /^(?:\d+\.?\d*|\.\d+)$/.test(score) && Number(score) >= 60;
    return passed ? '已修' : '未通过';
  }
  return /^(1|是|true)$/.test(course.selected) || scheduled ? '在修' : '未修';
}

function byName<T extends NamedCourse>(courses: T[]) {
  const names = new Map<string, { first: T; codes: Map<string, T> }>();
  for (const course of courses) {
    let group = names.get(course.name);
    if (!group) {
      group = { first: course, codes: new Map() };
      names.set(course.name, group);
    }
    if (course.code && !group.codes.has(course.code)) group.codes.set(course.code, course);
  }
  return names;
}

export function resolvePlanCourses(courses: PlanCourse[], grades: PlanGrade[], slots: NamedCourse[]) {
  const planByName = byName(courses);
  const gradesByName = byName(grades.filter(grade => grade.credit > 0 && grade.scoreText));
  const slotsByName = byName(slots);
  return courses.map(course => {
    const planCodes = planByName.get(course.name)!.codes;
    const sameName = gradesByName.get(course.name);
    const selected = slotsByName.get(course.name);
    // 仅当同一侧出现两个不同课程号时才用课程号消除歧义。换号、重修、多时段仍按 v1 的课名判断。
    let grade = sameName?.first;
    if (sameName && (planCodes.size > 1 || sameName.codes.size > 1)) {
      grade = sameName.codes.get(course.code);
      for (const code of [course.substituteFrom, course.substituteTo]) {
        if (!grade && !planCodes.has(code)) grade = sameName.codes.get(code);
      }
    }
    const scheduled = !!selected && (selected.codes.has(course.code) || planCodes.size < 2 && selected.codes.size < 2);
    const score = course.score || grade?.scoreText || '';
    return { course, score, term: course.term || grade?.term || '', status: courseStatus(course, score, scheduled) };
  });
}
