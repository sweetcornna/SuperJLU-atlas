// iOS WKWebView 弹出软键盘时只缩小 visual viewport，position:fixed 的底部 sheet 不会跟着上移；
// 浮层自动聚焦又带 preventScroll，系统也不会平移页面——登录 sheet 的输入框和「登录」按钮整片被键盘挡住（2.0.1 实机反馈）。
// 这里按 visualViewport 算出键盘遮挡高度写入 --kb，CSS 把 sheet 抬到键盘上方；聚焦的输入框在 sheet 内部滚到可见处。
// Android（adjustResize）与桌面上 visual viewport 与布局视口等高，--kb 恒为 0，不受影响。

/** 布局视口底部被键盘（或其他系统浮层）遮住的高度，像素，取整、不小于 0。 */
export function keyboardInset(layoutHeight: number, viewportHeight: number, viewportTop: number): number {
  const v = layoutHeight - viewportHeight - viewportTop;
  return Number.isFinite(v) && v > 0 ? Math.round(v) : 0;
}

/** 小于这个高度的差值视为地址栏/安全区抖动，不当作键盘。 */
export const KEYBOARD_MIN = 80;

interface ViewportLike extends EventTarget { height: number; offsetTop: number }
interface WindowLike extends EventTarget { innerHeight: number; visualViewport?: ViewportLike | null; setTimeout(fn: () => void, ms: number): unknown }

export function startKeyboardInset(w: WindowLike, root: HTMLElement): () => void {
  const vv = w.visualViewport;
  if (!vv) return () => {};
  let last = -1;
  const update = () => {
    const raw = keyboardInset(w.innerHeight, vv.height, vv.offsetTop);
    const kb = raw >= KEYBOARD_MIN ? raw : 0;
    if (kb === last) return;
    last = kb;
    root.style.setProperty('--kb', kb + 'px');
    root.toggleAttribute('data-kb', kb > 0);
    if (kb > 0) reveal();
  };
  // 聚焦的输入框若在 sheet 的滚动区里被挡住，只滚动 sheet 内部（不动整页，避免 iOS 再次平移视口）
  const reveal = () => {
    const el = (root.ownerDocument ?? document).activeElement as HTMLElement | null;
    const body = el?.closest?.('.sheet-body') as HTMLElement | null;
    if (!el || !body || !/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return;
    const b = body.getBoundingClientRect(), r = el.getBoundingClientRect(), pad = 16;
    if (r.bottom + pad > b.bottom) body.scrollTop += r.bottom + pad - b.bottom;
    else if (r.top - pad < b.top) body.scrollTop -= b.top - (r.top - pad);
  };
  const onFocus = () => { w.setTimeout(() => { if (last > 0) reveal(); }, 260); };
  vv.addEventListener('resize', update);
  vv.addEventListener('scroll', update);
  w.addEventListener('focusin', onFocus);
  update();
  return () => { vv.removeEventListener('resize', update); vv.removeEventListener('scroll', update); w.removeEventListener('focusin', onFocus); };
}
