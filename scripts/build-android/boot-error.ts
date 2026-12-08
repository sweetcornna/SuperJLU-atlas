import { showBootError as showSharedBootError } from '../../packages/ui/src/app/bootError.ts';

export type { BootPhase } from '../../packages/ui/src/app/bootError.ts';

export function showBootError(options: Parameters<typeof showSharedBootError>[0]) {
  const { host } = options;
  if (!host) return showSharedBootError(options);
  // The shared page lists records only after confirmation. Use the native reset for that action.
  const store = {
    ...host.store,
    async list() {
      await host.store.clearAll!();
      return [];
    },
  };
  return showSharedBootError({ ...options, host: { ...host, store } });
}
