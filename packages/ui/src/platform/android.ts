// Android 的部件样式（Material 3）与触摸涟漪。启动时按平台载入，其他平台不下载。
import { adoptCss } from '../pages/login/css.ts';
import css from './android.css' with { type: 'text' };
import { effect } from '@preact/signals';
import type { HostBridge } from '../types.ts';
import { reduced } from '../app/motion.ts';
import { info, hasCap } from '../app/context.ts';
import { nav, navHint } from '../app/nav.ts';
import { navBack } from '../app/router.ts';
import { overlays } from '../app/overlay.ts';

export function start(host: HostBridge) {
  adoptCss('platform', css as string);
  startRipple();
  const root = document.documentElement, t = info.value.tones;
  // 壁纸配色只染容器（导航栏、分组、选中胶囊）；文字、按钮、课程色不变
  if (t?.length === 5 && t.every(c => /^#[0-9a-f]{6}$/i.test(c))) { t.forEach((c, i) => root.style.setProperty('--tone' + i, c)); root.dataset.tones = ''; }
  if (hasCap('predictive-back')) startBack(host);
  // 键盘弹出时页面变矮（adjustResize）：收起底栏，把高度留给内容。只在正在输入时算键盘，分屏变矮不算
  const tall: Record<number, number> = {};
  const fit = () => { const h = tall[innerWidth] = Math.max(tall[innerWidth] ?? 0, innerHeight); root.toggleAttribute('data-kb', innerHeight < h - 120 && !!document.activeElement?.matches('input,textarea')); };
  addEventListener('resize', fit); fit();
}

/** 预测性返回：手势途中把要关掉的那层缩小、露出下面一层；取消就弹回，松手完成则从当前姿态接着播离场动画。 */
function startBack(host: HostBridge) {
  let top: HTMLElement | undefined, under: HTMLElement | null = null;
  const pose = (s: string, x = '', r = '') => { if (top) Object.assign(top.style, { scale: s, translate: x, borderRadius: r, boxShadow: s && 'var(--sh-lg)' }); };
  const reset = () => {
    const el = top, u = under;
    if (!el) return;
    el.style.transition = 'scale .2s,translate .2s';
    pose('');
    top = undefined;
    setTimeout(() => { el.style.transition = ''; if (u && el.isConnected && !el.inert && !top) u.hidden = true; }, 200);
  };
  effect(() => { void host.ui.setBack?.(overlays.value.some(o => !o.closing) || !!navBack(nav.value)).catch(() => {}); });
  host.on(e => {
    if (e.type === 'back') {
      // 界面在同一事件里处理返回：真的关掉了就保持当前姿态离场，没关掉（不可取消的对话框）就弹回
      navHint.peeked = !!under;
      requestAnimationFrame(() => requestAnimationFrame(() => { navHint.peeked = false; if (top?.isConnected && !top.inert && !top.closest('.closing')) reset(); top = undefined; }));
    }
    if (e.type !== 'backProgress' || reduced()) return;
    if (e.progress === null) { reset(); return; }
    if (!top) {
      const open = overlays.value.filter(o => !o.closing).pop();
      under = null;
      if (open) { if (open.kind !== 'menu') top = document.querySelector<HTMLElement>('.layer[data-top] .panel') ?? undefined; }
      else {
        top = document.querySelector<HTMLElement>('.tabview:not([hidden])>.pushed:not([hidden],[inert])') ?? undefined;
        under = top?.parentElement?.querySelector<HTMLElement>(`[data-depth="${+top.dataset.depth! - 1}"]`) ?? null;
        if (under) under.hidden = false;
      }
      if (top) top.style.transition = '';
    }
    const p = 1 - (1 - Math.min(1, Math.max(0, e.progress))) ** 3, sheet = top?.classList.contains('panel-sheet');
    pose(String(1 - p * 0.1), sheet ? '' : `${(e.edge === 'right' ? -1 : 1) * p * 4}%`, sheet ? '' : p * 28 + 'px');
  });
}

/** 按住 70 ms 才出现（先排除滚动），轻点则在抬手时补一次；滚动（pointercancel）或抬手后淡出。画在根部的独立一层，不动页面 DOM。 */
function startRipple() {
  let host: HTMLElement | null = null, cur: HTMLDivElement | null = null, timer = 0, x = 0, y = 0;
  const show = () => {
    clearTimeout(timer); timer = 0;
    if (!host?.isConnected) return;
    const r = host.getBoundingClientRect(), cs = getComputedStyle(host), box = document.createElement('div'), dot = document.createElement('i');
    const px = x - r.left, py = y - r.top, rad = Math.hypot(Math.max(px, r.width - px), Math.max(py, r.height - py));
    box.className = 'ripple';
    Object.assign(box.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px', borderRadius: cs.borderRadius, color: cs.color });
    Object.assign(dot.style, { left: px - rad + 'px', top: py - rad + 'px', width: 2 * rad + 'px', height: 2 * rad + 'px' });
    box.setAttribute('aria-hidden', 'true');
    box.append(dot); document.body.append(box);
    dot.animate([{ transform: 'scale(.2)' }, { transform: 'none' }], { duration: 260, easing: 'cubic-bezier(.2,0,0,1)' });
    cur = box;
  };
  const hide = () => {
    clearTimeout(timer); timer = 0; host = null;
    const b = cur; cur = null;
    if (b) { const a = b.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 220, delay: 60, fill: 'forwards' }); a.onfinish = a.oncancel = () => b.remove(); }
  };
  addEventListener('pointerdown', e => {
    if (e.pointerType === 'mouse' || !e.isPrimary || reduced()) return;
    const t = (e.target as Element).closest?.<HTMLElement>('button:not(:disabled),[role=option]');
    hide();
    if (!t) return;
    host = t.querySelector<HTMLElement>('.tab-icon') ?? t; x = e.clientX; y = e.clientY;
    timer = setTimeout(show, 70) as unknown as number;
  }, { passive: true, capture: true });
  addEventListener('pointerup', () => { if (timer) show(); hide(); }, { passive: true, capture: true });
  addEventListener('pointercancel', hide, { passive: true, capture: true });
}
