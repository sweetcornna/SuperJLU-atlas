import manifest from '../package.json' with { type: 'json' };

declare const __SUPERJLU_RELEASE_VERSION__: string;
export const releaseVersion = typeof __SUPERJLU_RELEASE_VERSION__ === 'undefined' ? manifest.version : __SUPERJLU_RELEASE_VERSION__;
