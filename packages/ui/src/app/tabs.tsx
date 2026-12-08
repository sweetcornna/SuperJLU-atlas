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

const cache = new Map<TabId, PageModule | Promise<PageModule>>();
/** 预取（如悬停侧边栏项时），失败会在下次重试。 */
export function loadTab(id: TabId): PageModule | Promise<PageModule> {
  const hit = cache.get(id);
  if (hit) return hit;
  const p = tabDef(id).load().then(m => { cache.set(id, m); return m; }, e => { cache.delete(id); throw e; });
  cache.set(id, p);
  return p;
}
loadTab('schedule');
