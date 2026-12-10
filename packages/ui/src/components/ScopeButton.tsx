import type { ComponentChildren } from 'preact';
import { Icon } from './Icon.tsx';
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
