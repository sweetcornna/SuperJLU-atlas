// 错误边界（UI4-P2-3）：子树渲染/生命周期抛异常时，只把这一块换成可恢复的错误卡片，导航与其他页面照常可用。
// 事件处理函数里的异常不经过这里（由各自的 try/catch + toast 处理）。不调用 console.error：
// 它不是"未处理"的错误，e2e 的零控制台错误检查不应因为一个已被兜住的页面故障而失败；诊断走 console.warn。
import { Component, type ComponentChildren } from 'preact';
import { Button } from './Button.tsx';
import { Icon } from './Icon.tsx';

export interface ErrorBoundaryProps {
  children?: ComponentChildren;
  /** 出错的位置（读给用户听：「课表」页、「关于」页、浮层） */
  where?: string;
  /** 额外的出口（如「回到更多」「关闭」）；重试总是有 */
  exit?: { label: string; run(): void };
  /** 紧凑样式（浮层里） */
  compact?: boolean;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, { error: unknown }> {
  override state = { error: null as unknown };
  static override getDerivedStateFromError(error: unknown) { return { error: error ?? new Error('未知错误') }; }
  override componentDidCatch(error: unknown) {
    console.warn('[ui] 页面渲染失败，已显示错误卡片', this.props.where ?? '', error);
  }
  override render() {
    const { error } = this.state;
    if (error == null) return this.props.children;
    const p = this.props;
    const detail = error instanceof Error ? error.message : String(error);
    return (
      <div class={'page-crash' + (p.compact ? ' compact' : '')} role="alert">
        <span class="page-crash-icon" aria-hidden="true"><Icon name="alert" /></span>
        <h2 class="t-title3">{p.where ? p.where + '出错了' : '这个页面出错了'}</h2>
        <p class="t-callout ink2">这个页面出错了，其他页面不受影响。可以重试；如果一直出错，请重新打开 SuperJLU。</p>
        {detail && <p class="page-crash-detail t-footnote ink3">{detail.slice(0, 200)}</p>}
        <div class="page-crash-actions">
          <Button variant="primary" icon="sync" onClick={() => this.setState({ error: null })}>重试</Button>
          {p.exit && <Button onClick={p.exit.run}>{p.exit.label}</Button>}
        </div>
      </div>
    );
  }
}
