// Read-only instrumentation for the Windows WebView2 UI acceptance run.
import type { SuperJLU } from '../../packages/core/src/api.ts';
import { setNowSource } from '../../packages/ui/src/app/context.ts';

export const simulatorClock = () => new Date('2026-12-08T02:20:00Z');

export function observeSimulatorSync(app: SuperJLU) {
  setNowSource(simulatorClock);
  app.state.subscribe(state => {
    document.documentElement.dataset.atlasSync = JSON.stringify(
      Object.fromEntries(Object.entries(state.sync).map(([name, value]) => [name, value.status])),
    );
  });
}
