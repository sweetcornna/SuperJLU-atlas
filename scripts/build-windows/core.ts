// Windows uses the shared core with the design system's native snapshot palette.
import { createSuperJLU as create } from '../../packages/core/src/index.ts';
import type { HostBridge } from '../../packages/core/src/host.ts';
import theme from '../../packages/design/generated/widget-theme.json';
import strings from '../../packages/design/generated/widget-strings.json';

declare const __ATLAS_DEBUG__: boolean;

export function createSuperJLU(host: HostBridge, options?: Parameters<typeof create>[1]) {
  const appOptions = { ...options, widgetStyle: { theme, strings } };
  if (__ATLAS_DEBUG__) {
    const port = new URLSearchParams(location.search).get('atlas-simulator');
    if (port) {
      const app = create(host, { ...appOptions, simulatorBase: `http://127.0.0.1:${port}` });
      Object.assign(window, { __atlasSimulatorApp: app });
      return app;
    }
  }
  return create(host, appOptions);
}
