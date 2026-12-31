import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { expect, it, vi } from 'vitest';
import { readKeyringConfig } from '../../../../apps/api/src/modules/platform/config/keyring.ts';
import {
  kmsVariablesSet,
  readKmsConfig,
} from '../../../../apps/api/src/modules/platform/config/kms.ts';
import {
  createWrappedKeyring,
  LocalKeyProvider,
  openFieldCrypto,
} from '../../../../apps/api/src/modules/platform/crypto/index.ts';
import { KMS_SECRETS, kmsAccessOf } from '../../../../apps/api/src/modules/platform/kms/index.ts';
import { kmsNames, marker, master, other, put, temporary } from './kit.ts';

const directory = { KMS_SECRET_DIR: `/run/${marker}` };

function access(dir: string) {
  const { kms, problems } = readKmsConfig('prod', { KMS_SECRET_DIR: dir });
  expect(problems).toEqual([]);
  expect(kms?.secretDir).toBe(dir);
  const result = kmsAccessOf({ appEnv: 'prod', kms });
  if (!result) throw new Error('missing directory access');
  return result;
}

it('[AC-B1-26c#1] D4 accepts an absolute secret directory alone in prod', () => {
  expect(kmsVariablesSet(directory)).toBe(true);
  expect(access(directory.KMS_SECRET_DIR).keyProvider.keyId).not.toBe('local');
  const local = readKeyringConfig('prod', {
    ...directory,
    FIELD_KEY_PROVIDER: 'local',
    FIELD_KEYRING_FILE: '/run/fields.json',
    FIELD_MASTER_KEY_FILE: '/run/master.key',
  });
  expect(local.problems.join()).toContain('FIELD_KEY_PROVIDER');
});

it('[AC-B1-26c#2] D4/D7 rejects non-prod and relative paths without echoing them', () => {
  for (const stage of ['local', 'test', 'staging', 'prod'] as const) {
    const config = readKmsConfig(stage, stage === 'prod' ? { KMS_SECRET_DIR: marker } : directory);
    expect(config.kms).toBeNull();
    expect(config.problems.length).toBeGreaterThan(0);
    expect(config.problems.join()).not.toContain(marker);
  }
});

it.each(kmsNames)('[AC-B1-26c#3] D4/D7 directory excludes %s', (name) => {
  const config = readKmsConfig('prod', { ...directory, [name]: marker });
  expect(config.kms).toBeNull();
  expect(config.problems.join()).toContain('KMS_SECRET_DIR');
  expect(config.problems.join()).not.toContain(marker);
});

it('[AC-B1-26c#4] D4 plain KMS retains both credential choices and rejects mixed ones', () => {
  const shared = {
    KMS_REGION_ID: 'cn-example',
    KMS_ENDPOINT: 'kms.cn-example.aliyuncs.com',
    KMS_KEY_ID: marker,
  };
  const role = { KMS_RAM_ROLE: 'fixture-role' };
  const file = { KMS_ACCESS_KEY_FILE: '/run/fixture' };
  for (const appEnv of ['prod', 'staging'] as const) {
    expect(readKmsConfig(appEnv, {})).toEqual({ kms: null, problems: [] });
    expect(kmsVariablesSet(shared)).toBe(false);
    for (const credentials of [role, file]) {
      const env = { ...shared, ...credentials };
      expect(kmsVariablesSet(env)).toBe(true);
      expect(readKmsConfig(appEnv, env)).toEqual({
        problems: [],
        kms: {
          regionId: shared.KMS_REGION_ID,
          endpoint: shared.KMS_ENDPOINT,
          keyId: marker,
          ...(credentials === role
            ? { ramRole: role.KMS_RAM_ROLE }
            : { ramRole: '', accessKeyFile: file.KMS_ACCESS_KEY_FILE }),
        },
      });
    }
    for (const env of [
      shared,
      { ...shared, ...role, ...file },
      { ...shared, ...role, ...directory },
    ]) {
      const config = readKmsConfig(appEnv, env);
      expect(config.kms).toBeNull();
      expect(config.problems.length).toBeGreaterThan(0);
    }
  }
});

async function refused(operation: Promise<unknown>, dir: string) {
  const error: unknown = await operation.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(Error);
  expect(error).not.toHaveProperty('cause');
  expect(error).not.toHaveProperty('path');
  const details = inspect(error, { showHidden: true, depth: null });
  for (const text of [dir, marker, master, other]) expect(details.includes(text)).toBe(false);
  return error;
}

const name = KMS_SECRETS.union.pddClientSecret;

it('[AC-B1-26c#5] D1 reads the requested file and removes one trailing line ending', async () => {
  const dir = temporary();
  put(join(dir, name), marker + '\r\n');
  expect(await access(dir).readSecret(name, 64)).toBe(marker);
});

it.each(['missing', 'empty', 'oversize', 'directory'])(
  '[AC-B1-26c#6] D7 rejects %s without a path, secret or cause',
  async (kind) => {
    const dir = temporary();
    const file = join(dir, name);
    if (kind === 'empty') put(file, '');
    if (kind === 'oversize') put(file, marker + '界');
    if (kind === 'directory') mkdirSync(file, { recursive: true });
    const error = await refused(access(dir).readSecret(name, marker.length + 1), dir);
    expect(error).toHaveProperty('name', 'KmsError');
    expect(inspect(error)).not.toContain(name);
  },
);

it('[AC-B1-26c#7] D3/D7 BR-WDR-13 refuses every payout secret even if present', async () => {
  const dir = temporary();
  const kms = access(dir);
  const names = Object.values(KMS_SECRETS.payout);
  expect(names.length).toBeGreaterThan(0);
  for (const key of names) {
    expect(key).toMatch(/^payout\//);
    put(join(dir, key), marker);
    expect(await refused(kms.readSecret(key, 128), dir)).toHaveProperty('code', 'kms_read_failed');
  }
});

it('[AC-B1-26c#8] D3/D7 payout defaults to dry_run and refuses live before parsing', async () => {
  const dir = temporary();
  for (const key of Object.values(KMS_SECRETS.payout)) put(join(dir, key), marker);
  const parse = vi.fn(() => 'unused');
  const warn = vi.fn();
  const input = {
    entry: 'payout',
    appEnv: 'prod',
    kms: () => access(dir),
    certs: { certSn: parse, rootCertSn: parse, publicKeyFromCert: parse },
    logger: { warn },
  };
  // Like platform/kms-access-key/payout.test.ts, keep Nest decorators out of test/tsconfig.
  const url = new URL(
    '../../../../apps/api/src/modules/payout/payout-mode-kms.ts',
    import.meta.url,
  );
  const { resolvePayoutDecision } = (await import(/* @vite-ignore */ url.href)) as {
    resolvePayoutDecision(args: typeof input & { env: Record<string, string> }): Promise<unknown>;
  };
  const env = {
    KMS_SECRET_DIR: dir,
    ALIPAY_APP_ID: 'fixture',
    ALIPAY_GATEWAY_URL: 'https://fixture.invalid',
    ALIPAY_APP_PRIVATE_KEY: marker,
  };
  expect(await resolvePayoutDecision({ ...input, env })).toEqual({ mode: 'dry_run' });
  const live = resolvePayoutDecision({ ...input, env: { ...env, PAYOUT_MODE: 'live' } });
  expect(await refused(live, dir)).toHaveProperty('reason', 'kms_read_failed');
  expect(parse).not.toHaveBeenCalled();
  expect(inspect(warn.mock.calls)).not.toContain(marker);
});

it('[AC-B1-26c#9] D1/D7 only the matching prod master opens the keyring', async () => {
  const dir = temporary();
  put(join(dir, 'master.key'), master + '\n');
  const ring = await createWrappedKeyring(access(dir).keyProvider);
  expect(await openFieldCrypto(ring, access(dir).keyProvider)).toBeDefined();
  const staging = new LocalKeyProvider(Buffer.from(master, 'hex'));
  await refused(openFieldCrypto(ring, staging), dir);
  put(join(dir, 'master.key'), other + '\n');
  await refused(openFieldCrypto(ring, access(dir).keyProvider), dir);
  put(join(dir, 'master.key'), marker);
  await refused(access(dir).keyProvider.wrapKey(Buffer.alloc(32, 1)), dir);
});
