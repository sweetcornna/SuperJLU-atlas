// 通知（占位，由后续页面 Agent 实现）。正文渲染请用 components/SafeHtml。
import { PlaceholderPage } from '../_shared/Placeholder.tsx';
import { state } from '../../app/context.ts';
import type { PageProps } from '../../app/tabs.tsx';

export default function NoticesPage(_: PageProps) {
  const n = state.value.notices;
  return (
    <PlaceholderPage title="通知" icon="notices" heading="通知页即将上线"
      facts={n.length ? [['最近通知', n.length + ' 条'], ['未读', n.filter(x => !x.read).length + ' 条'], ['订阅', state.value.subscriptions.length + ' 个关键词']] : []}>
      学校 OA 与学院官网通知、关键词订阅提醒会在这里；正文在沙箱中安全显示。
    </PlaceholderPage>
  );
}
