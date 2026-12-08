// 构建时注入的常量与非 TS 资源声明。
declare const __SJ_DEV__: boolean;
declare const __SJ_VERSION__: string;
/** 构建期发现的按页样式（src/pages/<名>/<名>.css → dist/pages/<名>.css），见 app/tabs.tsx loadPageCss。 */
declare const __SJ_PAGE_CSS__: readonly string[];
declare module '*.css';
