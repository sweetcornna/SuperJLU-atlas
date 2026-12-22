// macOS：侧栏用系统材质；页面占了标题栏的位置，顶部空白处按下时请宿主拖动窗口、双击缩放。
import type { HostBridge } from '../types.ts';
import { adoptCss } from '../pages/login/css.ts';
import css from './macos.css' with { type: 'text' };

export function start(host: HostBridge) {
  adoptCss('platform', css as string);
  addEventListener('mousedown', e => {
    const t = e.target as Element;
    if (e.button || e.clientY > 64 || !t.closest('.sidebar,.nav-bar') || t.closest('button,a,input,select,[role=radiogroup]')) return;
    e.preventDefault();
    host.ui.dragWindow?.(e.detail === 2 ? 'zoom' : 'move').catch(() => {});
  });
}
