import type { ComponentChildren } from 'preact';

/**
 * 页头：iOS 为左对齐大标题（衬线），Android 为标准标题，桌面为工具栏行（标题 + 右侧操作）。
 * 观感差异全部由 CSS 的 html[data-platform] / [data-form] 决定，组件不分叉。
 */
export function PageHeader({ title, subtitle, actions, children, id }: { title: ComponentChildren; subtitle?: ComponentChildren; actions?: ComponentChildren; children?: ComponentChildren; id?: string }) {
  return (
    <header class="page-head">
      <div class="page-head-row">
        <div class="page-titles">
          <h1 class="page-title" id={id}>{title}</h1>
          {subtitle && <p class="page-sub t-subhead">{subtitle}</p>}
        </div>
        {actions && <div class="page-actions">{actions}</div>}
      </div>
      {children}
    </header>
  );
}
