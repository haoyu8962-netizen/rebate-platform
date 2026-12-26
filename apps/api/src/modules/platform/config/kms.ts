// B1-30a (FU-KMS-ADAPTER): where the Aliyun KMS adapter is configured (规划/02 §12.6, BR-PAY-08 ②;
// endpoint format: docs-mirror/aliyun-kms/pages/endpoint.txt). Rule tests:
// test/spec/platform/kms/config.test.ts, test/spec/platform/kms-access-key/config.test.ts. Pure:
// looks only at the given object, reads no file, and a problem never quotes a value.
//
// Variables: KMS_REGION_ID, KMS_ENDPOINT, KMS_KEY_ID and exactly one credential source, KMS_RAM_ROLE
// or KMS_ACCESS_KEY_FILE (B1-30d, BR-WDR-13: a dedicated access key, meant for the prod payout
// process only; which entry gets which is the deployment's job, not checked here); '' counts as
// unset. The file itself is read by ../kms/credential.ts.
// - local / test: any of them set → `KMS_*: must not be set when APP_ENV=<appEnv> (local and test
//   never load real keys)`, kms null.
// - staging / prod: none → kms null, no problem; some → `KMS_REGION_ID, KMS_ENDPOINT, KMS_KEY_ID,
//   KMS_RAM_ROLE: must be set together`, kms null.
// - staging / prod with KMS_ACCESS_KEY_FILE, first match only: KMS_RAM_ROLE set too → `KMS_RAM_ROLE,
//   KMS_ACCESS_KEY_FILE: set only one`; one of the other three missing → `KMS_REGION_ID, KMS_ENDPOINT,
//   KMS_KEY_ID, KMS_ACCESS_KEY_FILE: must be set together`; the endpoint problem below; a path that
//   is not absolute → `KMS_ACCESS_KEY_FILE: must be an absolute path`.
// - KMS_SECRET_DIR (owner's decision of 2026-12-26: no KMS during the closed beta): an absolute path of
//   a directory on the node that stands in for KMS (../kms/secret-dir.ts). prod only and alone; it
//   never provides the payout transfer credentials, so PAYOUT_MODE=live still needs the real KMS.
//   Any other KMS_* set too → `KMS_SECRET_DIR: must be the only KMS_* variable set`; staging →
//   `KMS_SECRET_DIR: is only for APP_ENV=prod`; not absolute → `KMS_SECRET_DIR: must be an absolute path`.
// - KMS_ENDPOINT is a host name only (no scheme, path or port) ending in .aliyuncs.com, otherwise
//   `KMS_ENDPOINT: must be a host name ending in .aliyuncs.com`.
// loadConfig: `AppConfig.kms` is optional and the key is absent when kms is null; these problems
// come before the keyring problems.
import { posix } from 'node:path';
import type { AppEnv } from './app-env.ts';

export interface KmsConfig {
  readonly regionId: string;
  readonly endpoint: string;
  readonly keyId: string;
  /** '' when accessKeyFile is set. */
  readonly ramRole: string;
  /** Absent with the RAM role. */
  readonly accessKeyFile?: string;
  /** The directory that stands in for KMS; the fields above are then '' but for keyId. */
  readonly secretDir?: string;
}

const SHARED_NAMES = ['KMS_REGION_ID', 'KMS_ENDPOINT', 'KMS_KEY_ID'] as const;
const ROLE = 'KMS_RAM_ROLE';
const FILE = 'KMS_ACCESS_KEY_FILE';
const DIR = 'KMS_SECRET_DIR';

/** key_id of the keyrings wrapped with the directory's master key: a staging (`local`) one never opens. */
export const SECRET_DIR_KEY_ID = 'prod-secret-dir';

// Whole labels only, so nothing can sit in front of the suffix (`x#.aliyuncs.com` reaches x).
const ENDPOINT = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+aliyuncs\.com$/i;

const value = (env: Readonly<Record<string, string | undefined>>, name: string): string =>
  env[name] ?? '';

/**
 * The shared variables and a credential source are set: prod then keeps the public ids of the union
 * credentials. Both sources at once count as set, so that readKmsConfig's problem is the only one.
 * The directory that stands in for KMS counts as set by itself.
 */
export function kmsVariablesSet(env: Readonly<Record<string, string | undefined>>): boolean {
  return (
    value(env, DIR) !== '' ||
    (SHARED_NAMES.every((name) => value(env, name) !== '') &&
      (value(env, ROLE) !== '' || value(env, FILE) !== ''))
  );
}

export function readKmsConfig(
  appEnv: AppEnv,
  env: Readonly<Record<string, string | undefined>>,
): { readonly kms: KmsConfig | null; readonly problems: readonly string[] } {
  const secretDir = value(env, DIR);
  const anyKms = [...SHARED_NAMES, ROLE, FILE].some((name) => value(env, name) !== '');
  if (!anyKms && secretDir === '') return { kms: null, problems: [] };
  if (appEnv === 'local' || appEnv === 'test') {
    return {
      kms: null,
      problems: [
        `KMS_*: must not be set when APP_ENV=${appEnv} (local and test never load real keys)`,
      ],
    };
  }
  if (secretDir !== '') {
    if (appEnv !== 'prod') return { kms: null, problems: [`${DIR}: is only for APP_ENV=prod`] };
    // By name, so that a variable this file does not know is refused as well.
    const others = Object.keys(env).filter((name) => name.startsWith('KMS_') && name !== DIR);
    if (others.some((name) => value(env, name) !== '')) {
      return { kms: null, problems: [`${DIR}: must be the only KMS_* variable set`] };
    }
    if (!posix.isAbsolute(secretDir)) {
      return { kms: null, problems: [`${DIR}: must be an absolute path`] };
    }
    const kms: KmsConfig = {
      regionId: '',
      endpoint: '',
      keyId: SECRET_DIR_KEY_ID,
      ramRole: '',
      secretDir,
    };
    return { kms: Object.freeze(kms), problems: [] };
  }
  const ramRole = value(env, ROLE);
  const accessKeyFile = value(env, FILE);
  if (ramRole !== '' && accessKeyFile !== '') {
    return { kms: null, problems: [`${ROLE}, ${FILE}: set only one`] };
  }
  if (!kmsVariablesSet(env)) {
    const names = [...SHARED_NAMES, accessKeyFile === '' ? ROLE : FILE];
    return { kms: null, problems: [`${names.join(', ')}: must be set together`] };
  }
  const endpoint = value(env, 'KMS_ENDPOINT');
  if (!ENDPOINT.test(endpoint)) {
    return { kms: null, problems: ['KMS_ENDPOINT: must be a host name ending in .aliyuncs.com'] };
  }
  if (accessKeyFile !== '' && !posix.isAbsolute(accessKeyFile)) {
    return { kms: null, problems: [`${FILE}: must be an absolute path`] };
  }
  const kms: KmsConfig = {
    regionId: value(env, 'KMS_REGION_ID'),
    endpoint,
    keyId: value(env, 'KMS_KEY_ID'),
    ramRole,
    ...(accessKeyFile === '' ? {} : { accessKeyFile }),
  };
  return { kms: Object.freeze(kms), problems: [] };
}
