import { parseUrl } from './net/url.ts';

// A wildcard matches subdomains only. Native generators also add their debug loopback rule.
export const HOST_ALLOWLIST = [
  'jlu.edu.cn', '*.jlu.edu.cn',
  'jdyy.cn', '*.jdyy.cn', 'jdey.com.cn', '*.jdey.com.cn', 'zrlyyy.com', '*.zrlyyy.com',
  'api.github.com', 'github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com',
] as const;

export function isSchoolHost(host: string): boolean {
  return /(?:^|\.)(?:jlu\.edu\.cn|jdyy\.cn|jdey\.com\.cn|zrlyyy\.com)$/.test(host);
}

export function upgradeSchoolUrl(url: URL): URL {
  return url.protocol === 'http:' && isSchoolHost(url.hostname) ? new URL('https:' + url.href.slice(5)) : url;
}

export function isAllowed(url: string | URL): boolean {
  const target = typeof url === 'string' ? parseUrl(url) : url;
  return target != null && (target.protocol === 'https:' || target.protocol === 'http:') &&
    !target.username && !target.password &&
    HOST_ALLOWLIST.some(pattern => pattern.startsWith('*.')
      ? target.hostname.endsWith(pattern.slice(1))
      : target.hostname === pattern);
}
