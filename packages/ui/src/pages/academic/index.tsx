// 学业（占位，由后续页面 Agent 实现）。
import { PlaceholderPage } from '../_shared/Placeholder.tsx';
import { state } from '../../app/context.ts';
import type { PageProps } from '../../app/tabs.tsx';

export default function AcademicPage(_: PageProps) {
  const c = state.value.completion;
  return (
    <PlaceholderPage title="学业" icon="academic" heading="学业完成情况页即将上线"
      facts={c ? [['培养方案', c.plan], ['已获学分', c.totalEarned + ' / ' + c.totalRequired]] : []}>
      培养方案、课组完成进度与官方绩点会在这里。
    </PlaceholderPage>
  );
}
