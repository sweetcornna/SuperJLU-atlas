import { createPrivateKey, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';

const base = 'https://api.appstoreconnect.apple.com';
const encode = (data) => Buffer.from(JSON.stringify(data)).toString('base64url');

export function createAscClient({ ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_P8_BASE64, ASC_KEY_PATH } = process.env) {
  if (!ASC_KEY_ID || !ASC_ISSUER_ID || !(ASC_KEY_PATH || ASC_KEY_P8_BASE64)) {
    throw new Error('请提供 ASC_KEY_ID、ASC_ISSUER_ID 和 API 私钥');
  }
  const key = createPrivateKey(ASC_KEY_PATH ? readFileSync(ASC_KEY_PATH) : Buffer.from(ASC_KEY_P8_BASE64, 'base64'));
  const header = encode({ alg: 'ES256', kid: ASC_KEY_ID, typ: 'JWT' });
  return async (path, { method = 'GET', body } = {}) => {
    const now = Math.floor(Date.now() / 1000);
    const claims = encode({ iss: ASC_ISSUER_ID, iat: now, exp: now + 600, aud: 'appstoreconnect-v1' });
    const unsigned = `${header}.${claims}`;
    const signature = sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' });
    const response = await fetch(new URL(path, base), {
      method,
      headers: {
        Authorization: `Bearer ${unsigned}.${signature.toString('base64url')}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      throw new Error(`App Store Connect ${method} ${path}: ${response.status} ${await response.text()}`);
    }
    return response.status === 204 ? null : response.json();
  };
}

export function ascQuery(path, params) {
  return `${path}?${new URLSearchParams(params)}`;
}

export function resource(type, id) {
  return { type, id };
}
