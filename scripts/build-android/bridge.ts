import { createAndroidHost } from '../../packages/ui/src/bridge/android.ts';
import type { AppInfo } from '../../packages/core/src/host.ts';
import './android.css';

export function detectHostKind() { return 'android'; }

export async function createHost(_kind: string, applySafeArea: (insets: AppInfo['safeArea']) => void) {
  return createAndroidHost(window, applySafeArea);
}
