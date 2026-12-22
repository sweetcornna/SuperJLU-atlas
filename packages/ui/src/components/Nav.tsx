// 平台自适应导航：窄屏是浮在内容上的底栏胶囊 + 搜索圆钮，宽屏是侧边栏（最上面一行是搜索）。
import type { ComponentChildren } from 'preact';
import type { IconName } from '../tokens.ts';
import { Icon, BrandMark } from './Icon.tsx';
import { Badge } from './Feedback.tsx';

export interface NavItem { id: string; label: string; icon: IconName; badge?: number | boolean; shortcut?: string; /** 红点的可访问文本（UI4-P3-10），默认「有新内容」 */ badgeLabel?: string }
/** 红点只是视觉提示：读屏用户靠紧跟在名称后面的隐藏文字知道有新内容（WCAG 1.1.1 / 4.1.2）。 */
const badgeText = (it: NavItem) => (it.badge ? <span class="vh">，{it.badgeLabel ?? '有新内容'}</span> : null);

export function TabBar({ items, active, onSelect, onAsk }: { items: NavItem[]; active: string; onSelect(id: string): void; onAsk(): void }) {
  return (
    <div class="dock"><nav class="tabbar" aria-label="主导航">
      {items.map(it => (
        <button type="button" class={'tab' + (it.id === active ? ' on' : '')} aria-current={it.id === active ? 'page' : undefined} onClick={() => onSelect(it.id)} data-tab={it.id}>
          <span class="tab-icon"><Icon name={it.icon} />{it.badge ? <Badge tone="accent" dot /> : null}</span>
          <span class="tab-label">{it.label}</span>{badgeText(it)}
        </button>
      ))}
    </nav><button type="button" class="ask-btn" aria-label="搜索" aria-haspopup="dialog" onClick={onAsk}><Icon name="search" /></button></div>
  );
}

export function Sidebar({ items, footerItems, active, onSelect, onAsk, askKey, compact, footer, brand = 'SuperJLU' }: { items: NavItem[]; footerItems?: NavItem[]; active: string; onSelect(id: string): void; onAsk(): void; askKey: string; compact?: boolean; footer?: ComponentChildren; brand?: string }) {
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
      <button type="button" class="side-ask" aria-haspopup="dialog" onClick={onAsk} title={compact ? '搜索 ' + askKey : undefined}><Icon name="search" size="sm" /><span class="side-label">搜索</span><kbd class="t-caption">{askKey}</kbd></button>
      <div class="side-items">{items.map(row)}</div>
      <div class="side-foot">{footerItems?.map(row)}{footer}</div>
    </nav>
  );
}
