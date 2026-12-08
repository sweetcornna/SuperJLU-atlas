// 构建时注入的常量与非 TS 资源声明。
declare const __SJ_DEV__: boolean;
declare const __SJ_VERSION__: string;
declare module '*.css';
declare module '#core' {
  export { createSuperJLU } from './fake/index.ts';
}
