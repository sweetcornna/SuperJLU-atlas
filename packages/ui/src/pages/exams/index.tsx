// 考试（占位，由后续页面 Agent 实现）。
import { PlaceholderPage } from '../_shared/Placeholder.tsx';
import { state } from '../../app/context.ts';
import type { PageProps } from '../../app/tabs.tsx';

export default function ExamsPage(_: PageProps) {
  const ex = state.value.exams;
  const next = ex.find(e => e.status === 'upcoming');
  return (
    <PlaceholderPage title="考试" icon="exams" heading="考试安排页即将上线"
      facts={ex.length ? [['本学期考试', ex.length + ' 场'], ['下一场', next ? next.name : '—'], ['日期', next?.date ?? '—']] : []}>
      考试时间、地点、座位号与倒计时会在这里，并同步到小组件。
    </PlaceholderPage>
  );
}
