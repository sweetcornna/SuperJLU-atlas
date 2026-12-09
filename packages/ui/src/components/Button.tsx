import type { ComponentChildren, HTMLAttributes } from 'preact';
import type { IconName } from '../tokens.ts';
import { Icon } from './Icon.tsx';
import { Spinner } from './Feedback.tsx';

type Base = Omit<HTMLAttributes<HTMLButtonElement>, 'icon' | 'size' | 'type' | 'role' | 'label'>;
export interface ButtonProps extends Base {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'plain';
  size?: 'sm' | 'md' | 'lg';
  icon?: IconName; iconEnd?: IconName;
  loading?: boolean; block?: boolean; disabled?: boolean; type?: 'button' | 'submit';
  children?: ComponentChildren;
}
/** 按钮：primary（陶土橙填充，全页至多一个）/ secondary（描边）/ ghost（透明）/ danger / plain（纯文字链）。 */
export function Button({ variant = 'secondary', size = 'md', icon, iconEnd, loading, block, children, class: cls, disabled, type = 'button', ...rest }: ButtonProps) {
  return (
    <button {...rest} type={type} disabled={disabled || loading} aria-busy={loading ? 'true' : undefined}
      class={`btn btn-${variant} btn-${size}${block ? ' btn-block' : ''}${cls ? ' ' + cls : ''}`}>
      {loading ? <Spinner size={16} /> : icon ? <Icon name={icon} size="sm" /> : null}
      {children != null && <span class="btn-label">{children}</span>}
      {iconEnd && !loading ? <Icon name={iconEnd} size="sm" /> : null}
    </button>
  );
}

export interface IconButtonProps extends Base { icon: IconName; label: string; variant?: 'ghost' | 'secondary' | 'primary'; size?: 'sm' | 'md'; pressed?: boolean; disabled?: boolean }
/** 图标按钮：必须给 label（读屏 + 桌面悬停提示）。触控区域在移动端不小于 44/48 px。 */
export function IconButton({ icon, label, variant = 'ghost', size = 'md', pressed, class: cls, ...rest }: IconButtonProps) {
  return (
    <button type="button" {...rest} aria-label={label} title={label} aria-pressed={pressed === undefined ? undefined : pressed ? 'true' : 'false'}
      class={`ibtn ibtn-${variant} ibtn-${size}${cls ? ' ' + cls : ''}`}>
      <Icon name={icon} />
    </button>
  );
}

/** 范围按钮：把一排筛选芯片 / 分段控件收成一个“当前范围 ⌄”，点开菜单或 sheet 再选（成绩、学业、通知、教室共用）。 */
export function ScopeButton({ children, label, onClick, disabled, popup = 'dialog', class: cls }: {
  children: ComponentChildren; label: string; onClick(e: MouseEvent): void; disabled?: boolean; popup?: 'dialog' | 'menu'; class?: string;
}) {
  return (
    <button type="button" class={'scope-btn' + (cls ? ' ' + cls : '')} aria-haspopup={popup} aria-label={label} disabled={disabled} onClick={e => onClick(e as unknown as MouseEvent)}>
      <span>{children}</span><Icon name="chevron-down" size="sm" />
    </button>
  );
}
