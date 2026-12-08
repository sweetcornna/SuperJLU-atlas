import { toasts, dismissToast } from '../app/toast.ts';
import { Icon } from './Icon.tsx';

/** 轻提示宿主：屏幕底部居中（移动端在 tab bar 之上），aria-live 朗读。 */
export function ToastHost() {
  return (
    <div class="toasts" aria-live="polite" aria-atomic="false">
      {toasts.value.map(t => (
        <div key={t.id} class={'toast toast-' + t.kind + (t.leaving ? ' leaving' : '')} role={t.kind === 'error' ? 'alert' : 'status'}>
          {t.kind !== 'info' && <Icon name={t.kind === 'ok' ? 'check' : 'alert'} size="sm" />}
          <span class="toast-text">{t.text}</span>
          {t.action && <button type="button" class="toast-action" onClick={() => { t.action!.run(); dismissToast(t.id); }}>{t.action.label}</button>}
        </div>
      ))}
    </div>
  );
}
