import { createSuperJLU as createCore, type CoreOptions, type HostBridge } from '../../packages/core/src/index.ts';
import theme from '../../packages/design/generated/widget-theme.json';
import strings from '../../packages/design/generated/widget-strings.json';

export function createSuperJLU(host: HostBridge, options: CoreOptions = {}) {
  const app = createCore(host, { ...options, widgetStyle: { theme, strings } });
  const { forgetAccount, logout } = app.auth;
  const clearQuarantines = () => host.prefs.set('android-clear-quarantines', true);
  app.auth.forgetAccount = async username => {
    await forgetAccount(username);
    await clearQuarantines();
  };
  app.auth.logout = async opts => {
    await logout(opts);
    if (opts?.forgetPassword) await clearQuarantines();
  };
  let lockscreen: boolean | undefined;
  app.state.subscribe(state => {
    const enabled = state.prefs.lockscreenNextClass;
    if (!state.ready || lockscreen === enabled) return;
    lockscreen = enabled;
    void host.prefs.set('lockscreennextclass', enabled);
  });
  return app;
}
