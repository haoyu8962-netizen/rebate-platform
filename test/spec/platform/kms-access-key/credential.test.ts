import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import {
  readKmsConfig,
  type KmsConfig,
} from '../../../../apps/api/src/modules/platform/config/kms.ts';
import { createKmsSdkClient } from '../../../../apps/api/src/modules/platform/kms/sdk.ts';
import { KMS, KMS_ENV, makeDir, removeDir, settled, visible } from '../kms/kit.ts';
import { CREDENTIAL_JSON, FAKE_KEY_ID, FAKE_KEY_SECRET, fileKmsConfig } from './kit.ts';

type ReadKmsCredential = (config: KmsConfig) => unknown;
const CREDENTIAL_MODULE = '../../../../apps/api/src/modules/platform/kms/credential.ts';

async function credentialReader(): Promise<ReadKmsCredential> {
  const url = new URL(CREDENTIAL_MODULE, import.meta.url);
  // 先红时模块尚未创建，缺少公开函数由断言报告。文件已存在时，加载错误照常抛出。
  const module: { readKmsCredential?: unknown } | undefined = existsSync(url)
    ? await import(/* @vite-ignore */ url.href)
    : undefined;
  expect(typeof module?.readKmsCredential).toBe('function');
  return module?.readKmsCredential as ReadKmsCredential;
}

it('[AC-B1-30d#6] 空文件变量保持实例角色形态，凭据逐字段等于现有角色凭据', async () => {
  const read = await credentialReader();
  const result = readKmsConfig('prod', { ...KMS_ENV, KMS_ACCESS_KEY_FILE: '' });
  expect(result).toStrictEqual({ kms: KMS, problems: [] });
  expect(await read(result.kms as KmsConfig)).toStrictEqual({
    type: 'ecs_ram_role',
    roleName: KMS.ramRole,
    disableIMDSv1: true,
  });
});

it.each([
  ['普通 JSON', CREDENTIAL_JSON],
  ['末尾一个换行', `${CREDENTIAL_JSON}\n`],
  ['刚好 4096 字节', CREDENTIAL_JSON.padEnd(4096)],
] as const)('[AC-B1-30d#7] %s 的文件原样提供访问密钥两项', async (_label, content) => {
  const read = await credentialReader();
  const dir = makeDir('b1-30d-valid-key');
  try {
    const file = join(dir, 'credential.json');
    writeFileSync(file, content);
    expect(await read(fileKmsConfig(file))).toStrictEqual({
      type: 'access_key',
      accessKeyId: FAKE_KEY_ID,
      accessKeySecret: FAKE_KEY_SECRET,
    });
  } finally {
    removeDir(dir);
  }
});

const UNREADABLE = 'KMS_ACCESS_KEY_FILE: cannot be read';
const INVALID = 'KMS_ACCESS_KEY_FILE: not a valid credential file';
const ENV_KEY_ID = 'fake-env-id';
const ENV_KEY_SECRET = 'fake-env-secret';

it.each([
  ['文件不存在', undefined, UNREADABLE],
  ['路径是目录', undefined, UNREADABLE],
  ['空文件', '', INVALID],
  ['只有空白', ' \t\n', INVALID],
  ['超长的合法 JSON', CREDENTIAL_JSON.padEnd(4097), INVALID],
  ['非 JSON', `${CREDENTIAL_JSON}!`, INVALID],
  ['JSON 数组', `[${CREDENTIAL_JSON}]`, INVALID],
  ['JSON 字符串', JSON.stringify(FAKE_KEY_SECRET), INVALID],
  ['JSON null', 'null', INVALID],
  ['缺少访问密钥 ID', JSON.stringify({ access_key_secret: FAKE_KEY_SECRET }), INVALID],
  ['缺少访问密钥 secret', JSON.stringify({ access_key_id: FAKE_KEY_ID }), INVALID],
  ['ID 是数字', `{"access_key_id":1,"access_key_secret":"${FAKE_KEY_SECRET}"}`, INVALID],
  ['secret 是布尔值', `{"access_key_id":"${FAKE_KEY_ID}","access_key_secret":false}`, INVALID],
  ['ID 是空串', `{"access_key_id":"","access_key_secret":"${FAKE_KEY_SECRET}"}`, INVALID],
  ['secret 是空串', `{"access_key_id":"${FAKE_KEY_ID}","access_key_secret":""}`, INVALID],
  ['ID 只有空白', `{"access_key_id":"  ","access_key_secret":"${FAKE_KEY_SECRET}"}`, INVALID],
  ['secret 只有空白', `{"access_key_id":"${FAKE_KEY_ID}","access_key_secret":" \\t "}`, INVALID],
] as const)(
  '[AC-B1-30d#8] %s 时即使 SDK 环境变量齐全也拒绝，错误不暴露凭据文件信息',
  async (label, content, problem) => {
    const read = await credentialReader();
    const dir = makeDir('b1-30d-invalid-key');
    const filename = 'credential-file-marker.json';
    const file = join(dir, filename);
    try {
      if (label === '路径是目录') mkdirSync(file);
      if (content !== undefined) writeFileSync(file, content);
      vi.stubEnv('ALIBABA_CLOUD_ACCESS_KEY_ID', ENV_KEY_ID);
      vi.stubEnv('ALIBABA_CLOUD_ACCESS_KEY_SECRET', ENV_KEY_SECRET);

      const outcome = await settled(() => read(fileKmsConfig(file)));
      const error = outcome.ok ? undefined : outcome.error;
      expect(error).toBeInstanceOf(Error);
      expect(error).toHaveProperty('message', problem);
      expect(error).not.toHaveProperty('cause');
      const printed = visible(error);
      const markers = [dir, filename, FAKE_KEY_ID, FAKE_KEY_SECRET, ENV_KEY_ID, ENV_KEY_SECRET];
      for (const marker of markers) {
        expect(printed).not.toContain(marker);
      }
      expect(printed).not.toMatch(/\bcause\b/i);
      const raw = content?.trim();
      if (raw) expect(printed).not.toContain(raw);
    } finally {
      vi.unstubAllEnvs();
      removeDir(dir);
    }
  },
);

it('[AC-B1-30d#8] 真的 createKmsSdkClient 遇到坏凭据文件就拒绝、不退回实例角色；好文件建出三个调用', async () => {
  const dir = makeDir('b1-30d-sdk-credential');
  try {
    const missing = join(dir, 'missing.json');
    const missingOutcome = await settled(() => createKmsSdkClient(fileKmsConfig(missing)));
    const missingError = missingOutcome.ok ? undefined : missingOutcome.error;
    expect(missingError).toBeInstanceOf(Error);
    expect(missingError).toHaveProperty('message', UNREADABLE);

    const invalid = join(dir, 'invalid.json');
    writeFileSync(invalid, JSON.stringify({ access_key_id: FAKE_KEY_ID }));
    const invalidOutcome = await settled(() => createKmsSdkClient(fileKmsConfig(invalid)));
    const invalidError = invalidOutcome.ok ? undefined : invalidOutcome.error;
    expect(invalidError).toBeInstanceOf(Error);
    expect(invalidError).toHaveProperty('message', INVALID);

    const valid = join(dir, 'valid.json');
    writeFileSync(valid, CREDENTIAL_JSON);
    const client = await createKmsSdkClient(fileKmsConfig(valid));
    expect(typeof client.getSecretValue).toBe('function');
    expect(typeof client.encrypt).toBe('function');
    expect(typeof client.decrypt).toBe('function');
  } finally {
    removeDir(dir);
  }
});
