// 契约 v1.3：宿主发现本机主密钥缺失（换机、从备份恢复）或密文损坏，已隔离旧密文并以空存储启动，发 storageReset 事件；
// 核心据此清空本地档案并置 AppState.storageReset = { reason, at }（持久化，等待用户确认），notices.dismissStorageReset() 清掉它。
// UI 给一次性提示：本次运行只提示一次；提示显示满 15 秒或用户点了「重新登录」即算看过，调用 seen（main.tsx 里是 dismissStorageReset），
// 下次启动不再提示；没看完就退出的，下次启动再提示一次。
// 用错误提示 + 「重新登录」：按 toast.ts 的规则它不会被随后的同步等普通提示顶掉；登录页按需加载（不进首屏包）。
import { toast, errorText } from './toast.ts';

export const STORAGE_RESET_TEXT = '本机数据无法解密，已重置，请重新登录';
export const STORAGE_RESET_MS = 15_000;
let shown = false;

const openLoginLazy = () => { import('../pages/login/index.tsx').then(m => m.openLogin(), e => toast(errorText(e, '登录页加载失败，请重试'), { kind: 'error' })); };

/** 显示"本机数据已重置"提示；本次运行已提示过则什么都不做并返回 false。看过后调用 seen 一次。已登录时不给登录按钮。 */
export function noticeStorageReset(loggedIn: boolean, seen: () => unknown = () => {}): boolean {
  if (shown) return false;
  shown = true;
  let done = false;
  const ack = () => {
    if (done) return;
    done = true;
    try { void Promise.resolve(seen()).catch(() => {}); } catch { /* 确认没写进去：下次启动再提示一次 */ }
  };
  toast(STORAGE_RESET_TEXT, { kind: 'error', key: 'storage-reset', ms: STORAGE_RESET_MS, ...(loggedIn ? {} : { action: { label: '重新登录', run: () => { ack(); openLoginLazy(); } } }) });
  setTimeout(ack, STORAGE_RESET_MS);
  return true;
}
