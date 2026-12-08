// 平台自适应导航：窄屏底部 TabBar（iOS/Android 两种观感，同一视觉语言），宽屏侧边栏（桌面/平板）。
import type { ComponentChildren } from 'preact';
import type { IconName } from '../tokens.ts';
import { Icon, BrandMark } from './Icon.tsx';
import { Badge } from './Feedback.tsx';

export interface NavItem { id: string; label: string; icon: IconName; badge?: number | boolean; shortcut?: string; /** 红点的可访问文本（UI4-P3-10），默认「有新内容」 */ badgeLabel?: string }
/** 红点只是视觉提示：读屏用户靠紧跟在名称后面的隐藏文字知道有新内容（WCAG 1.1.1 / 4.1.2）。 */
const badgeText = (it: NavItem) => (it.badge ? <span class="vh">，{it.badgeLabel ?? '有新内容'}</span> : null);

export function TabBar({ items, active, onSelect }: { items: NavItem[]; active: string; onSelect(id: string): void }) {
  return (
    <nav class="tabbar" aria-label="主导航">
      {items.map(it => (
        <button type="button" class={'tab' + (it.id === active ? ' on' : '')} aria-current={it.id === active ? 'page' : undefined} onClick={() => onSelect(it.id)} data-tab={it.id}>
          <span class="tab-icon"><Icon name={it.icon} />{it.badge ? <Badge tone="accent" dot /> : null}</span>
          <span class="tab-label">{it.label}</span>{badgeText(it)}
        </button>
      ))}
    </nav>
  );
}

export function Sidebar({ items, footerItems, active, onSelect, compact, footer, brand = 'SuperJLU' }: { items: NavItem[]; footerItems?: NavItem[]; active: string; onSelect(id: string): void; compact?: boolean; footer?: ComponentChildren; brand?: string }) {
  const row = (it: NavItem) => (
    <button type="button" class={'side-item' + (it.id === active ? ' on' : '')} aria-current={it.id === active ? 'page' : undefined} onClick={() => onSelect(it.id)} title={compact ? it.label + (it.shortcut ? ' ' + it.shortcut : '') : it.shortcut} data-tab={it.id}>
      <Icon name={it.icon} />
      <span class="side-label">{it.label}</span>{badgeText(it)}
      {it.badge ? <Badge tone="accent" dot /> : null}
      {it.shortcut && !compact ? <kbd class="side-kbd t-caption">{it.shortcut}</kbd> : null}
    </button>
  );
  return (
    <nav class={'sidebar' + (compact ? ' compact' : '')} aria-label="主导航">
      <div class="side-brand"><BrandMark size={22} /><span class="side-brand-name">{brand}</span></div>
      <div class="side-items">{items.map(row)}</div>
      <div class="side-foot">{footerItems?.map(row)}{footer}</div>
    </nav>
  );
}
