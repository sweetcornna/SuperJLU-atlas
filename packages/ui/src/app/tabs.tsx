// Tab 注册表：id、文案、图标、移动端位置、懒加载入口。后续页面 Agent 只改 pages/<id>/index.tsx，不必动这里。
import type { ComponentType } from 'preact';
import type { IconName } from '../tokens.ts';
import type { Route, TabId } from './router.ts';
import * as SchedulePage from '../pages/schedule/index.tsx';

export interface PageProps {
  tab: TabId;
  /** 本页是否当前可见（不可见时保留 DOM，但应暂停计时器/动画） */
  active: boolean;
  /** 栈内子页的路由；根页为 undefined */
  route?: Route;
}
export interface PageModule {
  default: ComponentType<PageProps>;
  /** 子路由：push({name}) 时按 name 渲染 */
  routes?: Record<string, ComponentType<PageProps>>;
}
export interface TabDef { id: TabId; label: string; icon: IconName; mobile: 'tab' | 'more'; load(): Promise<PageModule> }

export const TABS: TabDef[] = [
  { id: 'schedule', label: '课表', icon: 'schedule', mobile: 'tab', load: () => Promise.resolve(SchedulePage) },
  { id: 'grades', label: '成绩', icon: 'grades', mobile: 'tab', load: () => import('../pages/grades/index.tsx') },
  { id: 'exams', label: '考试', icon: 'exams', mobile: 'more', load: () => import('../pages/exams/index.tsx') },
  { id: 'academic', label: '学业', icon: 'academic', mobile: 'more', load: () => import('../pages/academic/index.tsx') },
  { id: 'rooms', label: '教室', icon: 'rooms', mobile: 'tab', load: () => import('../pages/rooms/index.tsx') },
  { id: 'notices', label: '通知', icon: 'notices', mobile: 'tab', load: () => import('../pages/notices/index.tsx') },
  { id: 'more', label: '更多', icon: 'more', mobile: 'tab', load: () => import('../pages/more/index.tsx') },
];
export const tabDef = (id: TabId) => TABS.find(t => t.id === id)!;

const PAGE_CSS: readonly string[] = typeof __SJ_PAGE_CSS__ === 'undefined' ? [] : __SJ_PAGE_CSS__;
const cssLoads = new Map<string, Promise<void>>();
/**
 * 按页样式：构建时发现 src/pages/<名>/<名>.css 的页面，首次进入时插入 <link href="pages/<名>.css">（同源，CSP 允许），
 * 等样式就绪再渲染页面，避免无样式闪烁；不在首屏 main.css 里。同一页只插一次；加载失败移除 <link>，下次重试。
 * tab 页由 loadTab 自动调用；非 tab 的页面/浮层（如登录）可自行 await loadPageCss('<名>')。
 */
export function loadPageCss(name: string): Promise<void> {
  if (typeof document !== 'object' || !PAGE_CSS.includes(name)) return Promise.resolve();
  const hit = cssLoads.get(name);
  if (hit) return hit;
  const p = new Promise<void>((resolve, reject) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'pages/' + name + '.css';
    link.dataset.page = name;
    link.onload = () => resolve();
    link.onerror = () => { link.remove(); cssLoads.delete(name); reject(new Error('页面样式加载失败')); };
    document.head.append(link);
  });
  cssLoads.set(name, p);
  return p;
}

const cache = new Map<TabId, PageModule | Promise<PageModule>>();
/** 页面块 + 页面样式一起加载；预取（如悬停侧边栏项时）也走这里，失败会在下次重试。 */
export function loadTab(id: TabId): PageModule | Promise<PageModule> {
  const hit = cache.get(id);
  if (hit) return hit;
  const p = Promise.all([tabDef(id).load(), loadPageCss(id)]).then(([m]) => { cache.set(id, m); return m; }, e => { cache.delete(id); throw e; });
  cache.set(id, p);
  return p;
}
loadTab('schedule');
