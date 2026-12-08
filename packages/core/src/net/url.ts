// URL.parse is newer than the WebView baseline; use the standard constructor.
export function parseUrl(input: string, base?: string | URL): URL | null {
  try {
    return new URL(input, base);
  } catch {
    return null;
  }
}
