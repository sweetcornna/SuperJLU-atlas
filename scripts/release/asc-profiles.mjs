import { X509Certificate } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ascQuery, createAscClient, resource } from './asc.mjs';

const profileType = 'IOS_APP_STORE';
const appId = 'io.github.sweetcornna.superjlu';

async function readProfile(request, target, certificate) {
  const { data: bundles } = await request(ascQuery('/v1/bundleIds', { 'filter[identifier]': target.bundle }));
  const bundle = bundles.find(({ attributes }) => attributes.identifier === target.bundle);
  if (!bundle) throw new Error(`App Store Connect 找不到 ${target.bundle}`);

  const name = `SuperJLU App Store ${target.label} ${certificate.fingerprint}`;
  const { data: profiles } = await request(ascQuery('/v1/profiles', {
    'filter[name]': name, 'filter[profileType]': profileType, include: 'bundleId,certificates',
  }));
  const existing = profiles.find(({ attributes }) => attributes.name === name);
  if (existing) {
    if (existing.attributes.profileState !== 'ACTIVE' ||
        existing.relationships.bundleId.data.id !== bundle.id ||
        existing.relationships.certificates.data[0]?.id !== certificate.id) {
      throw new Error(`App Store Connect 描述文件与当前签名配置不符（${target.label}）`);
    }
    return [existing, '复用'];
  }

  const { data: profile } = await request('/v1/profiles', {
    method: 'POST',
    body: { data: {
      type: 'profiles',
      attributes: { name, profileType },
      relationships: {
        bundleId: { data: resource('bundleIds', bundle.id) },
        certificates: { data: [resource('certificates', certificate.id)] },
      },
    } },
  });
  return [profile, '创建'];
}

const [fingerprint, work] = process.argv.slice(2);
const request = createAscClient();
const { data: certificates } = await request(ascQuery('/v1/certificates', {
  'filter[certificateType]': 'DISTRIBUTION', limit: '200',
}));
const certificate = certificates.find(({ attributes }) =>
  new X509Certificate(Buffer.from(attributes.certificateContent, 'base64')).fingerprint.replaceAll(':', '') === fingerprint);
if (!certificate) throw new Error('App Store Connect 找不到钥匙串中的 Apple Distribution 证书');

const targets = [
  { label: 'App', bundle: appId, xcode: 'SuperJLU_iOS' },
  { label: 'Widget', bundle: `${appId}.widget`, xcode: 'SuperJLUWidget' },
];
const mapping = {};
const config = [
  'CODE_SIGN_STYLE = Manual',
  `CODE_SIGN_IDENTITY = ${fingerprint}`,
  'PROVISIONING_PROFILE = $(ATLAS_PROFILE_$(TARGET_NAME:identifier))',
];
for (const target of targets) {
  const [profile, action] = await readProfile(request, target, { id: certificate.id, fingerprint });
  const { uuid, profileContent } = profile.attributes;
  await writeFile(join(work, `${uuid}.mobileprovision`), Buffer.from(profileContent, 'base64'), { mode: 0o600 });
  config.push(`ATLAS_PROFILE_${target.xcode} = ${uuid}`);
  mapping[target.bundle] = uuid;
  console.log(`${action} ${target.label} 的 App Store 描述文件`);
}
await writeFile(join(work, 'signing.xcconfig'), config.join('\n') + '\n');
await writeFile(join(work, 'profiles.json'), JSON.stringify(mapping));
