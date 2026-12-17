import { KMS, KMS_ENV, PROD_AGENT_KEY } from '../kms/kit.ts';

export const KMS_BASE_NAMES = ['KMS_REGION_ID', 'KMS_ENDPOINT', 'KMS_KEY_ID'] as const;

export const KMS_BASE_ENV = Object.fromEntries(KMS_BASE_NAMES.map((name) => [name, KMS_ENV[name]]));

export const FAKE_KEY_ID = 'fake-file-id';
export const FAKE_KEY_SECRET = 'fake-file-secret';
export const CREDENTIAL_JSON = JSON.stringify({
  access_key_id: FAKE_KEY_ID,
  access_key_secret: FAKE_KEY_SECRET,
});

export function fileKmsConfig(accessKeyFile: string) {
  return { ...KMS, ramRole: '', accessKeyFile };
}

export function cloudEnv(appEnv: 'staging' | 'prod') {
  return {
    APP_ENV: appEnv,
    FIELD_KEY_PROVIDER: 'kms',
    FIELD_KEYRING_FILE: '/srv/b1-30d-test/fields.json',
    PRIOR_IDENTITY_KEY_PROVIDER: 'kms',
    PRIOR_IDENTITY_KEYRING_FILE: '/srv/b1-30d-test/prior-identity.json',
    ...(appEnv === 'prod' ? PROD_AGENT_KEY : {}),
  };
}
