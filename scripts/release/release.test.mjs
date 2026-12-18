import { deepStrictEqual, match, ok, strictEqual } from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, verify } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { machine, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { createAscClient } from './asc.mjs';
import { configureBuild, findBuild } from './asc-build.mjs';
import { writeRelease } from './release-notes.mjs';

test('R7 Windows #7 / Linux #7: one release-tag grammar gates every platform mapping', async () => {
  const { parseRelease } = await import('../build-common/version.mjs');
  for (const bad of ['2.0.1-preview.1', '2.0.1-beta.10001', '2.0.1-rc-test.1', '0.1.0', '2.0.01', '2.0.1-rc.01', '2.0', '2.0.1+build.1']) {
    let threw = false;
    try { parseRelease(bad); } catch { threw = true; }
    ok(threw, bad + ' must be rejected before any platform build');
  }
  deepStrictEqual(parseRelease('v2.0.1-rc.1'), { version: '2.0.1-rc.1', base: '2.0.1', stage: 'rc', sequence: 1, deb: '2.0.1~rc.1', msix: '2.0.1.20001' });
  deepStrictEqual(parseRelease('2.0.1'), { version: '2.0.1', base: '2.0.1', stage: null, sequence: 0, deb: '2.0.1', msix: '2.0.1.65535' });
  const cli = spawnSync(process.execPath, [new URL('../build-common/version.mjs', import.meta.url).pathname, '2.0.1-beta.2'], { encoding: 'utf8' });
  strictEqual(cli.status, 0);
  strictEqual(cli.stdout, 'version=2.0.1-beta.2\napple_version=2.0.1\ndeb_version=2.0.1~beta.2\nmsix_version=2.0.1.10002\n');
  const badCli = spawnSync(process.execPath, [new URL('../build-common/version.mjs', import.meta.url).pathname, '2.0.1-preview.1'], { encoding: 'utf8' });
  strictEqual(badCli.status, 1);
  const workflow = await readFile(new URL('../../.github/workflows/release.yml', import.meta.url), 'utf8');
  match(workflow, /node scripts\/build-common\/version\.mjs "\$version" >> "\$GITHUB_OUTPUT"/);
  const linux = await readFile(new URL('./build-linux.sh', import.meta.url), 'utf8');
  match(linux, /build-common\/version\.mjs" "\$3"\)/);
  match(linux, /package_version=\$\(sed -n 's\/\^deb_version=\/\/p'/);
  const pack = await readFile(new URL('../../apps/linux/packaging/build.sh', import.meta.url), 'utf8');
  match(pack, /build-common\/version\.mjs" "\$version"\)/);
  match(pack, /package_version=.*s\/\^deb_version=\/\/p/);
});

test('R5W-12 / R6W-8: Windows packages upgrade through alpha, beta and RC to stable', async () => {
  const { msixVersion } = await import('../build-windows/msix-version.mjs');
  const tags = ['v2.0.0-alpha.0', 'v2.0.0-alpha.9999', 'v2.0.0-beta.0',
    'v2.0.0-beta.2', 'v2.0.0-beta.9999', '2.0.0-rc.1', 'v2.0.0-rc.9999',
    'v2.0.0', 'v2.0.1-alpha.1', 'v2.0.1'];
  const versions = tags.map(msixVersion);
  deepStrictEqual(versions, ['2.0.0.0', '2.0.0.9999', '2.0.0.10000', '2.0.0.10002',
    '2.0.0.19999', '2.0.0.20001', '2.0.0.29999', '2.0.0.65535', '2.0.1.1', '2.0.1.65535']);
  for (const [phase, offset] of [['alpha', 0], ['beta', 10000], ['rc', 20000]]) {
    strictEqual(Number(msixVersion(`2.0.0-${phase}`).split('.').at(-1)), offset);
    for (let number = 0; number < 10000; number += 1) {
      strictEqual(Number(msixVersion(`2.0.0-${phase}.${number}`).split('.').at(-1)), offset + number);
    }
  }
  const pack = await readFile(new URL('./build-windows.ps1', import.meta.url), 'utf8');
  match(pack, /node scripts\/build-windows\/msix-version\.mjs \$Version/);
  match(pack, /Version = \$msixVersion/);
});

test('R5W-10: the MSIX manifest shares LocalAppData with the portable executable', async () => {
  const manifest = await readFile(new URL('../../apps/windows/packaging/AppxManifest.xml', import.meta.url), 'utf8');
  match(manifest, /IgnorableNamespaces="[^"]*\bdesktop6\b/);
  match(manifest, /<desktop6:FileSystemWriteVirtualization>disabled<\/desktop6:FileSystemWriteVirtualization>/);
  match(manifest, /<rescap:Capability Name="unvirtualizedResources"\s*\/>/);
});

test('TestFlight selects the exact build and configures an external group without a review submission', async ({ mock }) => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const calls = [];
  const app = { id: 'atlas-app' };
  const build = { id: 'atlas-build' };
  mock.method(globalThis, 'fetch', async (url, options) => {
    strictEqual(url.hostname, 'api.appstoreconnect.apple.com');
    const [header, claims, signature] = options.headers.Authorization.slice(7).split('.');
    deepStrictEqual(JSON.parse(Buffer.from(header, 'base64url')), { alg: 'ES256', kid: 'test-key', typ: 'JWT' });
    strictEqual(JSON.parse(Buffer.from(claims, 'base64url')).aud, 'appstoreconnect-v1');
    ok(verify('sha256', Buffer.from(`${header}.${claims}`),
      { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')));
    calls.push([options.method, url.pathname, options.body && JSON.parse(options.body)]);
    switch (url.pathname) {
      case '/v1/builds':
        deepStrictEqual(Object.fromEntries(url.searchParams), {
          'filter[app]': app.id, 'filter[version]': '42',
          'filter[preReleaseVersion.version]': '2.0.0', 'filter[preReleaseVersion.platform]': 'IOS',
        });
        return Response.json({ data: [build] });
      case '/v1/betaGroups':
        if (options.method === 'GET') return Response.json({ data: [] });
        return Response.json({ data: { id: 'public', attributes: {} } });
      case '/v1/betaGroups/public':
        return Response.json({ data: { attributes: { publicLink: 'https://testflight.apple.com/join/example' } } });
      default:
        return new Response(null, { status: 204 });
    }
  });
  const request = createAscClient({
    ASC_KEY_ID: 'test-key', ASC_ISSUER_ID: 'test-issuer',
    ASC_KEY_P8_BASE64: Buffer.from(privateKey.export({ type: 'pkcs8', format: 'pem' })).toString('base64'),
  });
  deepStrictEqual(await findBuild(request, app, '2.0.0', '42'), build);
  strictEqual(await configureBuild(request, app, build, false), 'https://testflight.apple.com/join/example');
  deepStrictEqual(calls.map(([verb, path]) => [verb, path]), [
    ['GET', '/v1/builds'], ['PATCH', '/v1/builds/atlas-build'], ['GET', '/v1/betaGroups'],
    ['POST', '/v1/betaGroups'], ['POST', '/v1/betaGroups/public/relationships/builds'], ['PATCH', '/v1/betaGroups/public'],
  ]);
  deepStrictEqual(calls[1][2].data.attributes, { usesNonExemptEncryption: false });
  deepStrictEqual(calls[3][2].data.attributes, { name: 'Public Beta', isInternalGroup: false });
  deepStrictEqual(calls[4][2].data, [{ type: 'builds', id: build.id }]);
  deepStrictEqual(calls[5][2].data.attributes, { publicLinkEnabled: true });
});

test('TestFlight 重跑：出口合规已设置时不再修改（否则 409），新构建加入测试组短暂 404 时等待后重试', async ({ mock }) => {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const calls = [];
  let added = 0;
  const app = { id: 'atlas-app' };
  const build = { id: 'atlas-build', attributes: { usesNonExemptEncryption: false } };
  mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([options.method, url.pathname]);
    if (url.pathname === '/v1/builds/atlas-build') return Response.json({ errors: [{ status: '409' }] }, { status: 409 });
    if (url.pathname === '/v1/betaGroups') return Response.json({ data: [{ id: 'public', attributes: { name: 'Public Beta', publicLinkEnabled: true, publicLink: 'https://testflight.apple.com/join/example' } }] });
    if (url.pathname === '/v1/betaGroups/public/relationships/builds' && ++added === 1) {
      return Response.json({ errors: [{ status: '404', code: 'NOT_FOUND' }] }, { status: 404 });
    }
    return new Response(null, { status: 204 });
  });
  const request = createAscClient({
    ASC_KEY_ID: 'test-key', ASC_ISSUER_ID: 'test-issuer',
    ASC_KEY_P8_BASE64: Buffer.from(privateKey.export({ type: 'pkcs8', format: 'pem' })).toString('base64'),
  });
  strictEqual(await configureBuild(request, app, build, false, undefined, 0), 'https://testflight.apple.com/join/example');
  deepStrictEqual(calls, [
    ['GET', '/v1/betaGroups'],
    ['POST', '/v1/betaGroups/public/relationships/builds'],
    ['POST', '/v1/betaGroups/public/relationships/builds'],
  ]);
});

test('release assets have a checksum and a download row for each file', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'atlas-release-test-'));
  try {
    const files = ['mac.dmg', 'win.exe', 'win.msix', 'linux.deb', 'linux.rpm', 'linux.AppImage', 'linux.flatpak', 'android.apk', 'SuperJLU-iOS.ipa'];
    await Promise.all(files.map((name) => writeFile(join(directory, name), name)));
    const notes = join(directory, 'notes.md');
    const env = {
      GITHUB_REPOSITORY: 'atlas/repo', GITHUB_REF_NAME: 'v2.0.0',
      IOS_STATUS: 'TestFlight', MACOS_STATUS: '公证', WINDOWS_STATUS: '未签名，请核对 sha256', ANDROID_STATUS: '签名',
    };
    await writeRelease(directory, notes, env);
    const checksums = await readFile(join(directory, 'SHA256SUMS'), 'utf8');
    const markdown = await readFile(notes, 'utf8');
    for (const file of files) {
      const hash = createHash('sha256').update(file).digest('hex');
      ok(checksums.includes(`${hash}  ${file}\n`));
      if (!file.endsWith('.ipa')) {
        ok(markdown.includes(`https://github.com/atlas/repo/releases/download/v2.0.0/${file}`));
      }
    }
    match(markdown, /未签名，请核对 sha256/);
    match(markdown, /\[TestFlight · Public Beta\]\(https:\/\/testflight\.apple\.com\/join\/6uMPNnpf\)（`SuperJLU-iOS\.ipa`）/);
    match(markdown, /\[TestFlight\]\(https:\/\/testflight\.apple\.com\/join\/6uMPNnpf\)/);
    ok(!markdown.includes('macOS 版暂未经过 Apple 公证'));
    match(markdown, /SmartScreen/);
    match(markdown, /https:\/\/github\.com\/Runa-Asahi\/SuperJLU/);

    await writeRelease(directory, notes, {
      ...env,
      MACOS_STATUS: '未签名、未公证',
      TESTFLIGHT_PUBLIC_LINK: 'https://testflight.apple.com/join/customLink',
    });
    const customMarkdown = await readFile(notes, 'utf8');
    match(customMarkdown, /\[TestFlight · Public Beta\]\(https:\/\/testflight\.apple\.com\/join\/customLink\)（`SuperJLU-iOS\.ipa`）/);
    match(customMarkdown, /macOS 版暂未经过 Apple 公证/);

    await rename(join(directory, 'SuperJLU-iOS.ipa'), join(directory, 'SuperJLU-iOS.xcarchive.zip'));
    await writeRelease(directory, notes, { ...env, DRY_RUN: 'true', IOS_STATUS: '未签名' });
    match(await readFile(notes, 'utf8'), /\[SuperJLU-iOS\.xcarchive\.zip\]\(\.\/SuperJLU-iOS\.xcarchive\.zip\)/);
    match(await readFile(join(directory, 'SHA256SUMS'), 'utf8'), /  SuperJLU-iOS\.xcarchive\.zip\n/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('R5L-10 the release job forwards the tag and verifies the assembled Linux packages', async () => {
  const workflow = await readFile(new URL('../../.github/workflows/release.yml', import.meta.url), 'utf8');
  const linux = workflow.split('\n  linux:')[1].split('\n  assemble:')[0];
  const assemble = workflow.split('\n  assemble:')[1].split('\n  publish:')[0];
  match(linux, /RELEASE_VERSION: \$\{\{ needs\.version\.outputs\.version \}\}/);
  match(assemble, /build-linux\.sh --verify dist\/release "\$RELEASE_VERSION"/);
  match(assemble, /TESTFLIGHT_PUBLIC_LINK: \$\{\{ vars\.TESTFLIGHT_PUBLIC_LINK \}\}/);
});


test('R5L-10 a filename matching the release tag cannot hide a stale Debian version', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'atlas-linux-version-'));
  try {
    const bin = join(directory, 'bin');
    await mkdir(bin);
    await writeFile(join(bin, 'dpkg'), '#!/bin/sh\nprintf amd64\n', { mode: 0o755 });
    await writeFile(join(bin, 'dpkg-deb'), '#!/bin/sh\ncat "$2"\n', { mode: 0o755 });
    const tag = '2.0.1-rc.1';
    const deb = `superjlu-atlas_${tag}_amd64.deb`;
    await Promise.all([
      deb, `superjlu-atlas-${tag}-1.${machine()}.rpm`,
      `SuperJLU-${tag}-${machine()}-system-webkit.AppImage`, `SuperJLU-${tag}-${machine()}.flatpak`,
    ].map(name => writeFile(join(directory, name), '2.0.0')));
    const script = new URL('./build-linux.sh', import.meta.url);
    const result = spawnSync('bash', [decodeURIComponent(script.pathname), '--verify', directory, tag], {
      env: { ...process.env, PATH: bin + delimiter + process.env.PATH },
      encoding: 'utf8',
    });
    strictEqual(result.status, 1, result.stderr);
    match(result.stderr, /package version 2\.0\.0, expected 2\.0\.1~rc\.1/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
