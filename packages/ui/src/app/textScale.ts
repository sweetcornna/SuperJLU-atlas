// 字号（UI4-P2-5）：根字号 = 应用内字号档位 × 宿主下发的系统字号倍率。CSS 的字号 / 行高 / 课表格子都用 rem（packages/design 生成），
// 所以只要改 <html> 的 --text-scale，整个界面一起放大，布局按内容重排。
// 宿主倍率：AppInfo.textScale（可选；契约变更请求 v1.4，见 FE-R4 回复）——iOS 取 UIFontMetrics / preferredContentSizeCategory，
// Android 取 Configuration.fontScale（同时应把 WebView 的 textZoom 固定为 100，否则会放大两次），桌面取系统文字缩放。旧宿主不给就是 1。
// 应用内档位存宿主 prefs（键 ui-text-size，只属于界面，不进核心 Prefs），启动时与核心并行读取，首帧前生效。
export const TEXT_SIZES = [
  { id: 'small', label: '小', scale: 0.9 },
  { id: 'standard', label: '标准', scale: 1 },
  { id: 'large', label: '大', scale: 1.2 },
  { id: 'xlarge', label: '特大', scale: 1.4 },
] as const;
export type TextSize = (typeof TEXT_SIZES)[number]['id'];
export const TEXT_SIZE_PREF = 'ui-text-size';
export const SCALE_MIN = 0.8, SCALE_MAX = 3;

export const isTextSize = (v: unknown): v is TextSize => typeof v === 'string' && TEXT_SIZES.some(s => s.id === v);
const clamp = (n: number) => Math.min(SCALE_MAX, Math.max(SCALE_MIN, n));

/** 宿主倍率：只认有限正数，夹在 [SCALE_MIN, SCALE_MAX]；没有或坏值为 1。 */
export function hostScale(info: unknown): number {
  const v = info && typeof info === 'object' ? (info as { textScale?: unknown }).textScale : undefined;
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? clamp(v) : 1;
}

/** 根倍率 = 档位 × 宿主倍率，夹在范围内，保留 3 位小数（避免 CSS 里出现长小数）。 */
export function rootScale(size: TextSize, host: number): number {
  const s = TEXT_SIZES.find(x => x.id === size)?.scale ?? 1;
  return Math.round(clamp(s * host) * 1000) / 1000;
}
