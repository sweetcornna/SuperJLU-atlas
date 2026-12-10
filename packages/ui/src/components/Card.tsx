import type { ComponentChildren } from 'preact';
import type { IconName } from '../tokens.ts';
import { Icon } from './Icon.tsx';

/** 卡片：纸面底 + 1px 细边，不用阴影。 */
export function Card({ children, class: cls, padded = true, id, label }: { children?: ComponentChildren; class?: string; padded?: boolean; id?: string; label?: string }) {
  return <div id={id} aria-label={label} class={'card' + (padded ? ' card-pad' : '') + (cls ? ' ' + cls : '')}>{children}</div>;
}

/** 分组列表（iOS inset grouped / 桌面设置页样式）。header/footer 为组标题与说明。 */
export function ListGroup({ header, footer, children, class: cls }: { header?: ComponentChildren; footer?: ComponentChildren; children: ComponentChildren; class?: string }) {
  return (
    <div class={'list-group' + (cls ? ' ' + cls : '')}>
      {header && <div class="list-head t-footnote">{header}</div>}
      <div class="list">{children}</div>
      {footer && <div class="list-foot t-footnote">{footer}</div>}
    </div>
  );
}

export interface ListRowProps {
  icon?: IconName; title: ComponentChildren; subtitle?: ComponentChildren; value?: ComponentChildren; trailing?: ComponentChildren;
  chevron?: boolean; onClick?: () => void; danger?: boolean; disabled?: boolean; id?: string;
  /** 单选列表行：给了就是 role=radio，选中时右侧打勾（iOS 设置式单选） */
  checked?: boolean;
}
/** 列表行：有 onClick 时是按钮（整行可点）；trailing 可放开关、徽标等。 */
export function ListRow({ icon, title, subtitle, value, trailing, chevron, onClick, danger, disabled, id, checked }: ListRowProps) {
  const body = (
    <>
      {icon && <span class="row-icon"><Icon name={icon} /></span>}
      <span class="row-text"><span class="row-title">{title}</span>{subtitle && <span class="row-sub t-footnote">{subtitle}</span>}</span>
      {/* 值和箭头放在一起：大字号下整行折行时箭头不会单独掉到下一行 */}
      {value != null && <span class={'row-value t-callout' + (chevron && !trailing && checked === undefined ? ' row-value-chev' : '')}>{value}{chevron && !trailing && checked === undefined && <Icon name="chevron-right" size="sm" class="row-chev" />}</span>}
      {trailing}
      {checked && <Icon name="check" class="row-tick" />}
      {chevron && (value == null || !!trailing || checked !== undefined) && <Icon name="chevron-right" size="sm" class="row-chev" />}
    </>
  );
  return onClick
    ? <button type="button" id={id} class={'row row-btn' + (danger ? ' row-danger' : '')} onClick={onClick} disabled={disabled} {...(checked !== undefined ? { role: 'radio', 'aria-checked': checked } : {})}>{body}</button>
    : <div id={id} class="row">{body}</div>;
}
