// Windows uses the shared core with the design system's native snapshot palette.
import { createSuperJLU as create } from '../../packages/core/src/index.ts';
import type { HostBridge } from '../../packages/core/src/host.ts';
import theme from '../../packages/design/generated/widget-theme.json';
import strings from '../../packages/design/generated/widget-strings.json';
import { runSimulatorFlow, simulatorClock } from './simulator-flow.ts';
import { runLocalFlow } from './local-flow.ts';

declare const __ATLAS_DEBUG__: boolean;

export function createSuperJLU(host: HostBridge, options?: Parameters<typeof create>[1]) {
  const appOptions = { ...options, widgetStyle: { theme, strings } };
  if (__ATLAS_DEBUG__) {
    const params = new URLSearchParams(location.search);
    const local = params.get('atlas-local-test');
    if (local) {
      const app = create(host, appOptions);
      runLocalFlow(app, host, local);
      return app;
    }
    const port = params.get('atlas-simulator');
    if (port) {
      const simulatorBase = `http://127.0.0.1:${port}`;
      if (params.has('atlas-e2e')) {
        const app = create(host, { ...appOptions, simulatorBase, now: simulatorClock });
        runSimulatorFlow(app, host, simulatorBase);
        return app;
      }
      return create(host, { ...appOptions, simulatorBase });
    }
  }
  return create(host, appOptions);
}
