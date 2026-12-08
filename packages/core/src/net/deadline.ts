import { NetworkError } from '../internal.ts';

export function timeoutError(): NetworkError {
  return new NetworkError('timeout', '连接或响应超时，请稍后重试。');
}

export async function within<T>(operation: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(timeoutError()), ms); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
