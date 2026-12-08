// 更多（占位 + 外观设置；账号、校园服务、连接检测等由后续页面 Agent 实现）。
import { PageHeader, ListGroup, ListRow, Segmented, Card, BrandMark } from '../../components/index.ts';
import { state, ctx, navMode, info } from '../../app/context.ts';
import { goTab, push } from '../../app/nav.ts';
import type { PageProps } from '../../app/tabs.tsx';

function MorePage(_: PageProps) {
  const s = state.value;
  const mobile = navMode.value === 'tabs';
  return (
    <div class="page">
      <PageHeader title="更多" />
      <Card class="account-card">
        <span class="avatar" aria-hidden="true">{s.account?.name?.slice(-2) ?? '未'}</span>
        <div class="account-text">
          <strong class="t-title3">{s.account ? s.account.name ?? s.account.username : '未登录'}</strong>
          <span class="t-footnote ink2">{s.account ? `${s.account.username} · 教务会话${s.session.jwxt === 'ok' ? '有效' : '已过期'}` : '登录后同步课表、成绩与考试'}</span>
        </div>
      </Card>
      {mobile && (
        <ListGroup header="学习">
          <ListRow icon="exams" title="考试" value={s.exams.filter(e => e.status === 'upcoming').length || undefined} chevron onClick={() => goTab('exams')} />
          <ListRow icon="academic" title="学业" chevron onClick={() => goTab('academic')} />
        </ListGroup>
      )}
      <ListGroup header="外观" footer="跟随系统时，会随系统的浅色/深色自动切换。">
        <div class="row row-pad">
          <Segmented label="外观" value={s.prefs.theme} onChange={v => ctx.app.settings.set('theme', v)}
            options={[{ value: 'system', label: '跟随系统', icon: 'monitor' }, { value: 'light', label: '浅色', icon: 'sun' }, { value: 'dark', label: '深色', icon: 'moon' }]} />
        </div>
      </ListGroup>
      <ListGroup header="其他" footer="账号、校园服务、连接检测、课表修改备份等即将上线。">
        <ListRow icon="info" title="关于 SuperJLU" chevron onClick={() => push({ name: 'about' })} />
      </ListGroup>
    </div>
  );
}

function AboutPage(_: PageProps) {
  const i = info.value;
  return (
    <div class="page about">
      <div class="about-hero">
        <BrandMark size={64} />
        <h1 class="t-title1">SuperJLU</h1>
        <p class="t-callout ink2">吉大人的一站式服务 · 非官方</p>
      </div>
      <ListGroup>
        <ListRow title="版本" value={i.appVersion || '开发版'} />
        <ListRow title="平台" value={i.platform} />
      </ListGroup>
    </div>
  );
}

export default MorePage;
export const routes = { about: AboutPage };
