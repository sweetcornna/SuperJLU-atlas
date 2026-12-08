import More, { routes } from '../../packages/ui/src/pages/more/index.tsx';
import type { PageProps } from '../../packages/ui/src/app/tabs.tsx';
import { ctx, state } from '../../packages/ui/src/app/context.ts';
import { toast } from '../../packages/ui/src/app/toast.ts';
import { ListGroup, ListRow, openMenu } from '../../packages/ui/src/components/index.ts';

export { routes };

const minutes = [0, 5, 10, 15, 30];

async function chooseReminder() {
  const lead = await openMenu(null, minutes.map(value => ({ value, label: value ? `提前 ${value} 分钟` : '关闭' })), '上课提醒');
  if (lead === undefined) return;
  if (lead !== 0 && await ctx.host.notify.permission(true) !== 'granted') {
    toast('请在系统设置中允许 SuperJLU 发送通知');
    return;
  }
  await ctx.app.settings.set('classReminderMinutes', lead === 0 ? null : lead);
}

export default function AndroidMore(props: PageProps) {
  const lead = state.value.prefs.classReminderMinutes;
  return <div class="android-more">
    <More {...props} />
    <div class="page">
      <ListGroup header="Android">
        <ListRow icon="clock" title="上课提醒" value={lead == null ? '关闭' : `提前 ${lead} 分钟`} chevron
          onClick={() => void chooseReminder()} />
        <ListRow icon="sliders" title="小组件与后台设置" chevron onClick={() => { location.href = '/android-settings'; }} />
      </ListGroup>
    </div>
  </div>;
}
