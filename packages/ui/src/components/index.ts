// 组件库出口。用法与约定见 packages/ui/README.md。
export { Icon, BrandMark } from './Icon.tsx';
export { Button, IconButton } from './Button.tsx';
export { ScopeButton } from './ScopeButton.tsx'; // 只有懒加载页面用：单独成文件，不进首屏共享块
export { Card, ListGroup, ListRow } from './Card.tsx';
export { Segmented, Switch, TextField, SearchField } from './Controls.tsx';
export { EmptyState, Skeleton, Banner, ErrorBanner, Badge, Progress, Spinner } from './Feedback.tsx';
export { OverlayHost, openSheet, confirmDialog, openMenu, type MenuItem } from './Overlay.tsx';
export { ToastHost } from './Toast.tsx';
export { TabBar, Sidebar, type NavItem } from './Nav.tsx';
export { PageHeader } from './PageHeader.tsx';
export { ErrorBoundary } from './ErrorBoundary.tsx';
// SafeHtml 只在懒加载页面（通知详情）用：请直接 import from './SafeHtml.tsx'。经这里再导出会被 esbuild 放进首屏共享块（约 +2 KB brotli）。
export type { SafeHtmlProps } from './SafeHtml.tsx';
