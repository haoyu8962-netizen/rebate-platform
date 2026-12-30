// Fed to node inside the api container by smoke.sh (B1-26c). Prints which check failed, never a value.
import { createPublicKey, verify } from 'node:crypto';

const { SMOKE_PUB, SMOKE_KID, APP_ENV } = process.env;
const get = (url, headers = {}) => fetch(url, { headers, signal: AbortSignal.timeout(5000) });
const decode = (part) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
const check = (name, ok) => {
  process.stdout.write(`[smoke] ${ok ? 'ok' : 'FAILED'}: ${name}\n`);
  if (!ok) process.exit(1);
};

for (const [name, origin] of [
  ['api', 'http://127.0.0.1:3200'],
  ['stream', 'http://stream:3201'],
  ['admin', 'http://admin:3202'],
]) {
  check(`${name} /healthz`, (await get(`${origin}/healthz`).catch(() => null))?.ok === true);
}

const response = await get('http://127.0.0.1:3200/v1/config', {
  'x-app-id': 'couli',
  'x-platform': 'ios',
  'x-app-version': '1.0.0',
}).catch(() => null);
const body = await response?.json().catch(() => null);
check(
  '/v1/config answers',
  response?.ok === true && typeof body?.data === 'object' && body.data !== null,
);

const jws = body.data.bridge_origins?.jws;
check('bridge_origins is signed', typeof jws === 'string' && jws.split('.').length === 3);
const [header, payload, signature] = jws.split('.');
const key = createPublicKey(SMOKE_PUB);
check(
  'signed with the configured key id',
  decode(header).kid === SMOKE_KID && decode(header).alg === 'ES256',
);
check(
  'signature verifies with the public key built into the apps',
  verify(
    'sha256',
    Buffer.from(`${header}.${payload}`),
    { key, dsaEncoding: 'ieee-p1363' },
    Buffer.from(signature, 'base64url'),
  ),
);
check(
  'signed for this environment',
  decode(payload).env === APP_ENV && decode(payload).app_id === 'couli',
);
check(
  'no staging address in the configuration',
  APP_ENV !== 'prod' || !/-stg\./.test(JSON.stringify([body.data, decode(payload)])),
);
