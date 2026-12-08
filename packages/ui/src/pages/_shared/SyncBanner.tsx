// 数据页通用的"没有更新"横幅：按错误码区分离线 / 登录过期 / 需要校园网 / 其他失败；没有同步错误但教务会话已过期时也提示。
// 成绩、考试、学业页共用（fe-pages-a 新增；其他页面可直接复用）。
import { state } from '../../app/context.ts';
import { toast, errorText } from '../../app/toast.ts';
import type { UserError } from '../../types.ts';
import { Banner } from '../../components/index.ts';

export function SyncBanner({ errors, what, hasData, retry }: { errors: (UserError | undefined)[]; what: string; hasData: boolean; retry?: () => void }) {
  const st = state.value;
  const errs = errors.filter((e): e is UserError => !!e);
  // UI4-P3-6：和课表、教室页一样直接弹登录（登录页按需加载，不进首屏），不再跳到「更多」让用户自己找入口
  const relogin = { label: '重新登录', run: () => { import('../login/index.tsx').then(m => m.openLogin({ reason: 'expired' }), e => toast(errorText(e, '登录页加载失败，请重试'), { kind: 'error' })); } };
  const kept = hasData ? '下面是上次同步的' + what + '。' : '';
  if (!errs.length) {
    if (st.account && !st.demo && st.session.jwxt === 'expired') return <Banner kind="warn" title="登录已过期" action={relogin}>教务登录已过期，重新登录后才能更新{what}。{kept}</Banner>;
    return null;
  }
  const msg = [...new Set(errs.map(e => e.message.replace(/。$/, '')))].join('；') + '。';
  const has = (c: UserError['code']) => errs.some(e => e.code === c);
  const again = st.account && retry ? { label: '重试', run: retry } : undefined;
  if (has('session-expired')) return <Banner kind="warn" title="登录已过期" action={relogin}>{msg}{kept}</Banner>;
  if (has('need-vpn')) return <Banner kind="warn" title="需要校园网或 WebVPN" {...(again ? { action: again } : {})}>{msg}{kept}</Banner>;
  if (errs.every(e => e.code === 'offline')) return <Banner kind="offline" title="网络不可用" {...(again ? { action: again } : {})}>{msg}{kept}</Banner>;
  return <Banner kind="error" title={what + '没有更新'} {...(again ? { action: again } : {})}>{msg}{kept}</Banner>;
}
