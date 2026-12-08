// 字号运行时（UI4-P2-5）：读写应用内档位，并把根倍率写到 <html style="--text-scale">。纯计算见 textScale.ts。
import { effect, signal } from '@preact/signals';
import type { HostBridge } from '../types.ts';
import { info, ctx } from './context.ts';
import { hostScale, isTextSize, rootScale, TEXT_SIZE_PREF, type TextSize } from './textScale.ts';
import { toast } from './toast.ts';

export const textSize = signal<TextSize>('standard');

/** 启动时读档位（与核心 init 并行）；读失败或值不认识就用「标准」。 */
export async function loadTextSize(host: HostBridge): Promise<void> {
  try { const v = await host.prefs.get(TEXT_SIZE_PREF); if (isTextSize(v)) textSize.value = v; } catch { /* 用默认 */ }
}

/** 根倍率随档位与宿主倍率（info.textScale，resume 时重读）变化；≥ 1.35 时打 data-big-text，供少数布局切换紧凑写法。 */
export function startTextScale(root: HTMLElement = document.documentElement) {
  return effect(() => {
    const s = rootScale(textSize.value, hostScale(info.value));
    root.style.setProperty('--text-scale', String(s));
    root.toggleAttribute('data-big-text', s >= 1.35);
  });
}

export function setTextSize(v: TextSize) {
  textSize.value = v;
  ctx.host.prefs.set(TEXT_SIZE_PREF, v).catch(() => toast('字号已调整，但没能保存，下次打开会恢复为原来的大小', { kind: 'error' }));
}
