// 构建时注入的常量与非 TS 资源声明。
declare const __SJ_DEV__: boolean;
/** 构建含浏览器 mock 宿主的开发/测试入口（?seed/now/latency、地址栏 hash 同步）：packages/ui 自己的构建为 true，平台发布构建为 false。 */
declare const __SJ_MOCK__: boolean;
declare const __SJ_VERSION__: string;
/** 构建期发现的按页样式（src/pages/<名>/<名>.css → dist/pages/<名>.css），见 app/tabs.tsx loadPageCss。 */
declare const __SJ_PAGE_CSS__: readonly string[];
/** 五端皮肤是否各自成块、运行时按平台加载（只有 packages/ui 自己的 mock 构建为 true），见 scripts/build.mjs 的 SKINS。 */
declare const __SJ_SKINS__: boolean;
declare module '*.css';
declare module '#skin';
