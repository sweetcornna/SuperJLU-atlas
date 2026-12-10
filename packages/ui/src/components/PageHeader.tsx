import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';

/**
 * 页头 = 吸顶导航栏（操作按钮 + 收起后的小标题）+ 随内容滚走的大标题。
 * 与 iOS UINavigationBar 的大标题行为一致：在顶部时导航栏透明、只显示操作；内容滚到导航栏下面时出现材质底和细线；
 * 大标题完全滚出后小标题淡入。Android / 桌面同一结构，观感由 CSS 的 html[data-platform] / [data-form] 决定。
 * inline：子页用，只有导航栏小标题（没有大标题）。
 */
export function PageHeader({ title, compactTitle, subtitle, actions, leading, children, id, inline }: {
  title: ComponentChildren; compactTitle?: ComponentChildren; subtitle?: ComponentChildren; actions?: ComponentChildren; leading?: ComponentChildren;
  children?: ComponentChildren; id?: string; inline?: boolean;
}) {
  const bar = useRef<HTMLDivElement>(null), big = useRef<HTMLDivElement>(null);
  // 0 = 顶部（透明）；1 = 内容在导航栏下（材质底）；2 = 大标题已滚出（显示小标题）
  const [stage, setStage] = useState(inline ? 2 : 0);
  useEffect(() => {
    const b = bar.current, h = big.current;
    if (inline || !b || !h || typeof IntersectionObserver !== 'function') return;
    // 一次回调可能带着同一目标的多条记录（两帧之间来不及派发时），只有最后一条是当前状态；取第一条会停在过时的「已收起」上
    const io = new IntersectionObserver(es => { const e = es[es.length - 1]; if (e) setStage(e.intersectionRatio >= 0.99 ? 0 : e.isIntersecting ? 1 : 2); },
      { root: b.closest('.stack-page'), rootMargin: `-${b.offsetHeight}px 0px 0px 0px`, threshold: [0, 0.99] });
    io.observe(h);
    return () => io.disconnect();
  }, [inline]);
  return (
    <>
      <div ref={bar} class={'nav-bar' + (stage ? ' scrolled' : '') + (stage === 2 ? ' stuck' : '')}>
        {leading && <div class="nav-leading">{leading}</div>}
        <span class="nav-title" aria-hidden={inline ? undefined : 'true'}>{inline ? <h1 id={id}>{title}</h1> : compactTitle ?? title}</span>
        {actions && <div class="page-actions">{actions}</div>}
      </div>
      {!inline && (
        <header class="page-head" ref={big}>
          <h1 class="page-title" id={id}>{title}</h1>
          {subtitle && <p class="page-sub t-subhead">{subtitle}</p>}
          {children}
        </header>
      )}
      {inline && children && <header class="page-head inline">{children}</header>}
    </>
  );
}
