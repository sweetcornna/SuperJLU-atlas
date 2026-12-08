// 占位页：后续页面 Agent 用真实实现替换 pages/<tab>/index.tsx，本文件可删。
import type { ComponentChildren } from 'preact';
import type { IconName } from '../../tokens.ts';
import { PageHeader, EmptyState, Card } from '../../components/index.ts';

export function PlaceholderPage({ title, icon, heading, children, facts, actions }: { title: string; icon: IconName; heading: string; children?: ComponentChildren; facts?: [string, ComponentChildren][]; actions?: ComponentChildren }) {
  return (
    <div class="page">
      <PageHeader title={title} />
      <Card class="placeholder-card">
        <EmptyState icon={icon} title={heading} actions={actions}>{children}</EmptyState>
        {facts && facts.length > 0 && (
          <dl class="facts">
            {facts.map(([k, v]) => <div class="fact"><dt class="t-footnote ink2">{k}</dt><dd class="t-title3 num">{v}</dd></div>)}
          </dl>
        )}
      </Card>
    </div>
  );
}
