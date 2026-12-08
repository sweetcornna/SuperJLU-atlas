import type { IconName } from '../tokens.ts';
import { BRAND_MARK_PATH } from '../tokens.ts';

/** 线性图标（1.5px 描边，来自 packages/design/icons 的 sprite）。有 label 时作为图片朗读，否则对读屏隐藏。 */
export function Icon({ name, size, class: cls, label }: { name: IconName; size?: 'sm' | 'lg'; class?: string; label?: string }) {
  return (
    <svg class={'icon' + (size ? ' ' + size : '') + (cls ? ' ' + cls : '')} viewBox="0 0 24 24" aria-hidden={label ? undefined : 'true'} role={label ? 'img' : undefined} aria-label={label}>
      <use href={'#i-' + name} />
    </svg>
  );
}

/** SuperJLU 品牌标志（assets/brand 的简化描摹，currentColor 填充）。 */
export function BrandMark({ size = 24, class: cls }: { size?: number; class?: string }) {
  return (
    <svg class={'brand-mark' + (cls ? ' ' + cls : '')} width={size} height={size} viewBox="0 0 1024 1024" aria-hidden="true">
      <path fill="currentColor" d={BRAND_MARK_PATH} />
    </svg>
  );
}
