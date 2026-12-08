// 主题：prefs.theme（system/light/dark）+ 宿主/系统外观 → <html data-theme>，并同步原生窗口/状态栏颜色。
import { computed, effect, signal } from '@preact/signals';
import { ctx, info, state } from './context.ts';
import { background } from '../tokens.ts';

export const systemScheme = signal<'light' | 'dark'>('light');
export const scheme = computed<'light' | 'dark'>(() => {
  const t = state.value?.prefs.theme ?? 'system';
  return t === 'system' ? systemScheme.value : t;
});

export function startTheme() {
  systemScheme.value = info.value.colorScheme;
  let last = '';
  return effect(() => {
    const s = scheme.value, root = document.documentElement;
    root.dataset.theme = s;
    const bg = background[s];
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', bg);
    const key = s + bg;
    if (key === last) return;
    last = key;
    ctx.host.ui.setChrome({ colorScheme: s, background: bg, statusBar: s === 'dark' ? 'light' : 'dark' }).catch(() => {});
  });
}
