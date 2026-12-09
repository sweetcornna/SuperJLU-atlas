import { setTimeout } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { ascQuery, createAscClient, resource } from './asc.mjs';

const bundleId = 'io.github.sweetcornna.superjlu';
const groupName = 'Public Beta';

async function readApp(request) {
  const { data } = await request(ascQuery('/v1/apps', { 'filter[bundleId]': bundleId }));
  if (data.length !== 1) throw new Error(`App Store Connect 找不到唯一应用 ${bundleId}`);
  return data[0];
}

export async function findBuild(request, app, version, number) {
  const { data } = await request(ascQuery('/v1/builds', {
    'filter[app]': app.id, 'filter[version]': number,
    'filter[preReleaseVersion.version]': version, 'filter[preReleaseVersion.platform]': 'IOS',
  }));
  return data[0];
}

export async function configureBuild(request, app, build, usesNonExemptEncryption, declarationId, retryDelayMs = 30000) {
  const relationship = { appEncryptionDeclaration: { data: resource('appEncryptionDeclarations', declarationId) } };
  // 出口合规一经设置（含处理时按 Info.plist 自动设置）就不能再改，重跑时再 PATCH 会 409
  if (build.attributes?.usesNonExemptEncryption == null) await request(`/v1/builds/${build.id}`, {
    method: 'PATCH',
    body: {
      data: {
        ...resource('builds', build.id),
        attributes: { usesNonExemptEncryption },
        ...(usesNonExemptEncryption ? { relationships: relationship } : {}),
      },
    },
  });

  const { data } = await request(ascQuery('/v1/betaGroups', {
    'filter[app]': app.id, 'filter[name]': groupName, 'filter[isInternalGroup]': 'false',
  }));
  let group = data.find((candidate) => candidate.attributes.name === groupName);
  if (!group) {
    ({ data: group } = await request('/v1/betaGroups', {
      method: 'POST',
      body: {
        data: {
          type: 'betaGroups',
          attributes: { name: groupName, isInternalGroup: false },
          relationships: { app: { data: resource('apps', app.id) } },
        },
      },
    }));
  }
  // 构建刚变为 VALID 时，加入测试组的接口会短暂返回 404（v2.0.1 实际遇到）
  for (let attempt = 1; ; attempt++) {
    try {
      await request(`/v1/betaGroups/${group.id}/relationships/builds`, {
        method: 'POST', body: { data: [resource('builds', build.id)] },
      });
      break;
    } catch (error) {
      if (attempt === 10 || !/: 404 /.test(error.message)) throw error;
      await setTimeout(retryDelayMs);
    }
  }
  if (!group.attributes.publicLinkEnabled) {
    ({ data: group } = await request(`/v1/betaGroups/${group.id}`, {
      method: 'PATCH',
      body: { data: { ...resource('betaGroups', group.id), attributes: { publicLinkEnabled: true } } },
    }));
  }
  return group.attributes.publicLink;
}

async function main([mode, version, number]) {
  const exemption = process.env.ASC_USES_NON_EXEMPT_ENCRYPTION;
  const declarationId = process.env.ASC_ENCRYPTION_DECLARATION_ID;
  if (!['true', 'false'].includes(exemption) || (exemption === 'true' && !declarationId)) {
    throw new Error('请填写 ASC_USES_NON_EXEMPT_ENCRYPTION，非豁免加密需另填 ASC_ENCRYPTION_DECLARATION_ID');
  }

  const request = createAscClient();
  const app = await readApp(request);
  let build = await findBuild(request, app, version, number);
  if (mode === 'find') {
    if (build) console.log(build.id);
    return;
  }

  for (;;) {
    const state = build?.attributes.processingState;
    if (state === 'VALID') break;
    if (state && state !== 'PROCESSING') throw new Error(`TestFlight ${version} (${number}) 处理失败：${state}`);
    console.log(`等待 TestFlight 处理 ${version} (${number})`);
    await setTimeout(30000);
    build = await findBuild(request, app, version, number);
  }
  const link = await configureBuild(request, app, build, exemption === 'true', declarationId);
  console.log(`TestFlight 构建 ${build.id} 已加入 ${groupName}`);
  if (link) console.log(`公开测试链接（审核通过后可用）：${link}`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2));
