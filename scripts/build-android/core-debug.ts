import type { CoreOptions, HostBridge } from '../../packages/core/src/index.ts';
import { createSuperJLU as createAndroidCore } from './core.ts';

export function createSuperJLU(host: HostBridge, options: CoreOptions = {}) {
  const port = new URLSearchParams(location.search).get('androidSimulatorPort');
  if (!port) return createAndroidCore(host, options);
  const app = createAndroidCore(host, { ...options, simulatorBase: `http://127.0.0.1:${port}` });
  Object.assign(window, { __androidE2E: { app, host } });
  return app;
}
