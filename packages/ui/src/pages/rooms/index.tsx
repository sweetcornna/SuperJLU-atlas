// 空教室（占位，由后续页面 Agent 实现）。
import { PlaceholderPage } from '../_shared/Placeholder.tsx';
import type { PageProps } from '../../app/tabs.tsx';

export default function RoomsPage(_: PageProps) {
  return (
    <PlaceholderPage title="教室" icon="rooms" heading="空教室查询即将上线">
      按校区、楼宇、节次查询空教室，收藏常用教室，查看全天占用。
    </PlaceholderPage>
  );
}
