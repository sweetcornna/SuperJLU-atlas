// 契约 v1.3 宿主事件 storageReset：宿主发现本机主密钥缺失（换机、从备份恢复）或密文损坏，已隔离旧数据并以空状态启动。
// UI 给一次性提示：本次运行只提示一次。宿主按 PROTOCOL §3 把它缓冲到 ui.ready 之后派发；核心以后在 AppState 里给出对应字段时，
// 也调用这里的同一个入口，不会重复提示。
// 用错误提示 + 「重新登录」操作：按 toast.ts 的规则它不会被随后的同步等普通提示顶掉；登录页按需加载（不进首屏包）。
import { toast, errorText } from './toast.ts';

export const STORAGE_RESET_TEXT = '本机数据无法解密，已重置，请重新登录';
const SHOW_MS = 15_000;
let shown = false;

const openLoginLazy = () => { import('../pages/login/index.tsx').then(m => m.openLogin(), e => toast(errorText(e, '登录页加载失败，请重试'), { kind: 'error' })); };

/** 显示"本机数据已重置"提示；本次运行已提示过则什么都不做并返回 false。已登录时（提示到达前已重新登录）不再给登录按钮。 */
export function noticeStorageReset(loggedIn: boolean): boolean {
  if (shown) return false;
  shown = true;
  toast(STORAGE_RESET_TEXT, { kind: 'error', key: 'storage-reset', ms: SHOW_MS, ...(loggedIn ? {} : { action: { label: '重新登录', run: openLoginLazy } }) });
  return true;
}
