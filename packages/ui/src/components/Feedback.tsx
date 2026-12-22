import type { ComponentChildren } from 'preact';
import type { IconName } from '../tokens.ts';
import { Icon } from './Icon.tsx';

/** 空状态：图标 + 标题 + 说明 + 至多两个操作。 */
export function EmptyState({ icon, title, children, actions, compact }: { icon: IconName; title: ComponentChildren; children?: ComponentChildren; actions?: ComponentChildren; compact?: boolean }) {
  return (
    <div class={'empty' + (compact ? ' empty-compact' : '')} role="status">
      <span class="empty-icon"><Icon name={icon} size="lg" /></span>
      <h2 class="t-title2 empty-title">{title}</h2>
      {children && <p class="empty-desc t-callout">{children}</p>}
      {actions && <div class="empty-actions">{actions}</div>}
    </div>
  );
}

/** 骨架屏块：加载中占位（reduce motion 时不闪动）。 */
export function Skeleton({ w, h = 14, r, class: cls }: { w?: number | string; h?: number | string; r?: number; class?: string }) {
  return <span class={'skel' + (cls ? ' ' + cls : '')} aria-hidden="true" style={{ width: typeof w === 'number' ? w + 'px' : w ?? '100%', height: typeof h === 'number' ? h + 'px' : h, ...(r != null ? { borderRadius: r + 'px' } : {}) }} />;
}

/** 行内横幅：error / warn / info / offline；可带一个操作与关闭。 */
export function Banner({ kind = 'error', title, children, action, onDismiss }: { kind?: 'error' | 'warn' | 'info' | 'offline'; title?: ComponentChildren; children?: ComponentChildren; action?: { label: string; run(): void }; onDismiss?: () => void }) {
  const icon: IconName = kind === 'error' ? 'alert' : kind === 'warn' ? 'alert' : kind === 'offline' ? 'wifi-off' : 'info';
  return (
    <div class={'banner banner-' + kind} role={kind === 'error' ? 'alert' : 'status'}>
      <Icon name={icon} size="sm" class="banner-icon" />
      <div class="banner-text">{title && <strong>{title}</strong>}{children && <span>{children}</span>}</div>
      {action && <button type="button" class="banner-action" onClick={action.run}>{action.label}</button>}
      {onDismiss && <button type="button" class="banner-x" aria-label="关闭" onClick={onDismiss}><Icon name="close" size="sm" /></button>}
    </div>
  );
}
export const ErrorBanner = Banner;

/** 徽标：中性 / 强调 / 成功 / 警告 / 危险；dot 为小圆点（未读等）。 */
export function Badge({ tone = 'neutral', children, dot, title }: { tone?: 'neutral' | 'accent' | 'ok' | 'warn' | 'bad'; children?: ComponentChildren; dot?: boolean; title?: string }) {
  return <span class={'badge badge-' + tone + (dot ? ' badge-dot' : '')} title={title}>{dot ? null : children}</span>;
}

/** 线性进度：value 0–1；null = 不确定进度。more：主段之后较浅的第二段（如在修学分），0–1。 */
export function Progress({ value, more, label }: { value: number | null; more?: number; label?: string }) {
  return (
    <div class={'progress' + (value == null ? ' progress-indet' : '')} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value == null ? undefined : Math.round(value * 100)}>
      {more ? <span class="progress-bar progress-more" style={{ transform: `scaleX(${Math.min(1, (value ?? 0) + more)})` }} /> : null}
      <span class="progress-bar" style={value == null ? undefined : { transform: `scaleX(${Math.max(0, Math.min(1, value))})` }} />
    </div>
  );
}

export function Spinner({ size = 20, label }: { size?: number; label?: string }) {
  return (
    <svg class="spinner" width={size} height={size} viewBox="0 0 24 24" role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : 'true'}>
      <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2" opacity=".2" />
      <path d="M21 12a9 9 0 0 0-9-9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
    </svg>
  );
}
