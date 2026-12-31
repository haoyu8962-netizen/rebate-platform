import { writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { credential, csv, document, get, link, put, reads, remove, setup, sign } from './kit.ts';
import {
  createPrivateFiles,
  PrivateFilesError,
} from '../../../../apps/api/src/modules/platform/private-files/index.ts';
import { memoryLogger } from '../media/kit.ts';

const key = `exports/${csv.key}`;
const object = { ...csv, key };

it('[AC-B1-30e#11] 每次操作只读一次凭据，接受 4096 字节，换钥匙后沿用同一存储实例', async () => {
  const oss = setup(document.padEnd(4096));
  const { logger, lines } = memoryLogger('prod');
  const files = createPrivateFiles(oss, logger);
  expect(reads(oss.accessKeyFile)).toBe(0);
  const next = { accessKeyId: 'rotated-id', accessKeySecret: 'rotated-secret' };
  const rotated = JSON.stringify({
    access_key_id: next.accessKeyId,
    access_key_secret: next.accessKeySecret,
  });
  await expect(files.put(object)).resolves.toBeUndefined();
  expect(put).toHaveBeenCalledExactlyOnceWith(oss, credential, object);
  writeFileSync(oss.accessKeyFile, rotated);
  get.mockResolvedValueOnce(csv.bytes);
  await expect(files.get(key)).resolves.toEqual(csv.bytes);
  expect(get).toHaveBeenCalledExactlyOnceWith(oss, next, key);
  writeFileSync(oss.accessKeyFile, document);
  await expect(files.signedUrl(key, 87)).resolves.toBe(link);
  expect(sign).toHaveBeenCalledExactlyOnceWith(oss, credential, key, 87);
  writeFileSync(oss.accessKeyFile, rotated);
  await expect(files.delete(key)).resolves.toBeUndefined();
  expect(remove).toHaveBeenCalledExactlyOnceWith(oss, next, key);
  expect(reads(oss.accessKeyFile)).toBe(4);
  checkPrivacy(lines.join(''));
});

function checkPrivacy(text: string) {
  for (const marker of [
    credential.accessKeyId,
    credential.accessKeySecret,
    'rotated-secret',
    'synthetic-key.json',
    'spec-private-oss-',
    'private-export-marker',
    Buffer.from(csv.bytes).toString('base64'),
    Buffer.from(csv.bytes).toString('hex'),
    csv.bytes.join(','),
    'files.example.invalid',
    'spec-private-signature',
    'raw-sdk-detail',
  ]) {
    expect(text).not.toContain(marker);
  }
}

async function expectFailure(
  operation: 'put' | 'get' | 'delete' | 'sign',
  request: Promise<unknown>,
  lines: string[],
  reason: 'credential' | 'request',
  code?: string,
) {
  const error = await request.catch((cause: unknown) => cause);
  expect(error).toBeInstanceOf(PrivateFilesError);
  expect(error).not.toHaveProperty('cause');
  checkPrivacy(lines.join('') + String(error) + JSON.stringify(error));
  const warnings = lines.splice(0).map((line) => JSON.parse(line) as Record<string, unknown>);
  const failures = warnings.filter((entry) => entry['level'] === 40);
  expect(failures).toHaveLength(1);
  const fields = failures[0]!;
  for (const name of ['time', 'pid', 'entry', 'env', 'msg']) delete fields[name];
  expect(fields).toStrictEqual({
    level: 40,
    event: 'private_files_failed',
    operation,
    key,
    reason,
    ...(code === undefined ? {} : { code }),
  });
}

it('[AC-B1-30e#12] 缺文件、格式不对或超过 4096 字节时四种操作均拒绝，不调用 SDK', async () => {
  const oss = setup(null);
  const { logger, lines } = memoryLogger('staging');
  const files = createPrivateFiles(oss, logger);
  await expectFailure('get', files.get(key), lines, 'credential');
  await expectFailure('delete', files.delete(key), lines, 'credential');
  await expectFailure('sign', files.signedUrl(key, 60), lines, 'credential');
  const valid = {
    access_key_id: credential.accessKeyId,
    access_key_secret: credential.accessKeySecret,
  };
  for (const invalid of [
    'synthetic-oss-secret {',
    'null',
    '[]',
    JSON.stringify({ access_key_id: credential.accessKeyId }),
    JSON.stringify({ access_key_secret: credential.accessKeySecret }),
    JSON.stringify({ ...valid, access_key_id: ' ' }),
    JSON.stringify({ ...valid, access_key_secret: '\t' }),
    JSON.stringify({ ...valid, access_key_id: 11 }),
    JSON.stringify({ ...valid, access_key_secret: false }),
    // 两个汉字比等长 ASCII 多占四字节。
    document.replace('synthetic', '样例').padEnd(4093),
  ]) {
    writeFileSync(oss.accessKeyFile, invalid);
    await expectFailure('put', files.put(object), lines, 'credential');
  }
  for (const method of [put, get, remove, sign]) expect(method).not.toHaveBeenCalled();
});

it('[AC-B1-30e#13] 请求失败只记一次警告，错误码只接受 1 至 64 个英文字母', async () => {
  const oss = setup();
  const { logger, lines } = memoryLogger('prod');
  const files = createPrivateFiles(oss, logger);
  const failure = (code: unknown) =>
    Object.assign(new Error(`raw-sdk-detail ${credential.accessKeySecret} ${link}`), { code });
  const codes = ['AccessDenied', 'X', 'A'.repeat(64), 'B'.repeat(65), 'Bad-1', '', 403, undefined];
  for (const code of codes) {
    put.mockRejectedValueOnce(failure(code));
    const safe = typeof code === 'string' && /^[A-Za-z]{1,64}$/.test(code);
    await expectFailure('put', files.put(object), lines, 'request', safe ? code : undefined);
  }
  get.mockRejectedValueOnce(failure('NoSuchBucket'));
  await expectFailure('get', files.get(key), lines, 'request', 'NoSuchBucket');
  remove.mockRejectedValueOnce(failure('Denied'));
  await expectFailure('delete', files.delete(key), lines, 'request', 'Denied');
  sign.mockRejectedValueOnce(failure(link));
  await expectFailure('sign', files.signedUrl(key, 31), lines, 'request');
});
