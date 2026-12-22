import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { platform } from '../app/context.ts';
import { openAsk } from '../app/keys.ts';
import { IconButton } from './Button.tsx';

/**
 * 页头：标题就在吸顶导航栏里（左对齐），右侧是本页操作；副标题一行小字。根页与子页同一结构，子页标题小一档（CSS）。
 * 内容滚到栏下面时栏底出现一段渐隐（.scrolled），没有分隔线。children 放在栏下、随内容滚动。
 */
export function PageHeader({ title, subtitle, actions, children, id }: {
  title: ComponentChildren; subtitle?: ComponentChildren; actions?: ComponentChildren; children?: ComponentChildren; id?: string;
}) {
  const mark = useRef<HTMLSpanElement>(null);
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const m = mark.current;
    if (!m || typeof IntersectionObserver !== 'function') return;
    // 一次回调可能带着同一目标的多条记录，只有最后一条是当前状态
    const io = new IntersectionObserver(es => { const e = es[es.length - 1]; if (e) setScrolled(!e.isIntersecting); }, { root: m.closest('.stack-page') });
    io.observe(m);
    return () => io.disconnect();
  }, []);
  // Android 的搜索在顶部应用栏里（Material 3 的位置）；子页不显示（CSS）
  const find = platform.value === 'android' && <IconButton icon="search" label="搜索" class="bar-ask" aria-haspopup="dialog" onClick={openAsk} />;
  return (
    <>
      <span ref={mark} class="nav-mark" aria-hidden="true" />
      <div class={'nav-bar' + (scrolled ? ' scrolled' : '')}>
        <header class="page-head">
          <h1 class="page-title" id={id}>{title}</h1>
          {subtitle && <p class="page-sub t-footnote">{subtitle}</p>}
        </header>
        {(actions || find) && <div class="page-actions">{find}{actions}</div>}
      </div>
      {children}
    </>
  );
}
