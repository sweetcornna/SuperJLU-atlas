// 成绩（占位，由后续页面 Agent 实现）。
import { PlaceholderPage } from '../_shared/Placeholder.tsx';
import { state, ctx } from '../../app/context.ts';
import type { PageProps } from '../../app/tabs.tsx';

export default function GradesPage(_: PageProps) {
  const s = state.value;
  const t = s.grades.length ? ctx.app.grades.compute({ scheme: s.prefs.defaultScheme }) : null;
  return (
    <PlaceholderPage title="成绩" icon="grades" heading="成绩与绩点页即将上线"
      facts={s.grades.length ? [['已同步课程', s.grades.length + ' 门'], ['加权成绩', t?.weightedScore?.toFixed(2) ?? '—'], ['加权绩点', t?.gpa?.toFixed(3) ?? '—']] : []}>
      加权成绩、绩点规则切换、成绩模板与成绩单导入都会放在这里。
    </PlaceholderPage>
  );
}
