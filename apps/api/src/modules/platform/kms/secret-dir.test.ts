import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { kmsVariablesSet, readKmsConfig, SECRET_DIR_KEY_ID } from '../config/kms.ts';
import { readLocalKeyProvider } from '../config/keyring-startup.ts';
import { createWrappedKeyring, openFieldCrypto } from '../crypto/index.ts';
import { KMS_SECRETS, kmsAccessOf, type KmsAccess } from './index.ts';

let dir: string;
beforeEach(async () => {
  const base = resolve(import.meta.dirname, '../../../../../../.tmp');
  await mkdir(base, { recursive: true });
  dir = await mkdtemp(join(base, 'secret-dir-'));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const put = async (name: string, text: string): Promise<void> => {
  await mkdir(dirname(join(dir, name)), { recursive: true });
  await writeFile(join(dir, name), text, { mode: 0o400 });
};
const access = (): KmsAccess => {
  const { kms, problems } = readKmsConfig('prod', { KMS_SECRET_DIR: dir });
  expect(problems).toEqual([]);
  const opened = kmsAccessOf({ appEnv: 'prod', kms });
  if (opened === null) throw new Error('no access');
  return opened;
};

it('[AC-B1-26c-U#1] the directory is accepted in prod only, alone and absolute', () => {
  const problems = (appEnv: 'local' | 'staging' | 'prod', env: Record<string, string>) =>
    readKmsConfig(appEnv, env).problems;
  expect(problems('prod', { KMS_SECRET_DIR: '/run/x' })).toEqual([]);
  expect(problems('staging', { KMS_SECRET_DIR: '/run/x' })).toEqual([
    'KMS_SECRET_DIR: is only for APP_ENV=prod',
  ]);
  expect(problems('local', { KMS_SECRET_DIR: '/run/x' })).toHaveLength(1);
  expect(problems('prod', { KMS_SECRET_DIR: 'x' })).toEqual([
    'KMS_SECRET_DIR: must be an absolute path',
  ]);
  expect(problems('prod', { KMS_SECRET_DIR: '/run/x', KMS_RAM_ROLE: 'r' })).toEqual([
    'KMS_SECRET_DIR: must be the only KMS_* variable set',
  ]);
  expect(problems('prod', { KMS_SECRET_DIR: '/run/x', KMS_ACCESS_KEY_ID: 'k' })).toEqual([
    'KMS_SECRET_DIR: must be the only KMS_* variable set',
  ]);
  expect(kmsVariablesSet({ KMS_SECRET_DIR: '/run/x' })).toBe(true);
  expect(kmsVariablesSet({ KMS_SECRET_DIR: '' })).toBe(false);
});

it('[AC-B1-26c-U#2] reads a secret by its logical name; failures carry no path or content', async () => {
  await put('union/pdd/client-secret', 'unit-secret\n');
  await put('union/jd/app-secret', '\n');
  const kms = access();
  await expect(kms.readSecret(KMS_SECRETS.union.pddClientSecret, 64)).resolves.toBe('unit-secret');
  await expect(kms.readSecret(KMS_SECRETS.union.pddClientSecret, 4)).rejects.toMatchObject({
    code: 'secret_invalid',
  });
  await expect(kms.readSecret(KMS_SECRETS.union.jdAppSecret, 64)).rejects.toMatchObject({
    code: 'secret_invalid',
  });
  const missing: unknown = await kms
    .readSecret(KMS_SECRETS.union.taobaoAppSecret, 64)
    .catch((error: unknown) => error);
  expect(missing).toMatchObject({ name: 'KmsError', code: 'kms_read_failed' });
  expect(String(missing)).not.toContain(dir);
  expect((missing as Error).cause).toBeUndefined();
});

it('[AC-B1-26c-U#3] never hands out a payout credential, even when the file is there', async () => {
  const kms = access();
  for (const name of Object.values(KMS_SECRETS.payout)) {
    await put(name, 'unit-secret');
    await expect(kms.readSecret(name, 64)).rejects.toMatchObject({ code: 'kms_read_failed' });
  }
});

it('[AC-B1-26c-U#4] wraps a keyring that opens again, but not with another key or as a staging one', async () => {
  await put('master.key', 'ab'.repeat(32));
  const keyring = await createWrappedKeyring(access().keyProvider);
  expect(keyring.key_id).toBe(SECRET_DIR_KEY_ID);
  const crypto = await openFieldCrypto(keyring, access().keyProvider);
  expect(crypto.currentKeyVersion).toBe(keyring.current_version);
  // The same master key under the staging provider: refused by its key id.
  const staging = await readLocalKeyProvider(join(dir, 'master.key'));
  await expect(openFieldCrypto(keyring, staging)).rejects.toThrow();
  await rm(join(dir, 'master.key'), { force: true });
  await put('master.key', 'cd'.repeat(32));
  await expect(openFieldCrypto(keyring, access().keyProvider)).rejects.toThrow();
});
