import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { readKmsCredential } from './credential.ts';

const INVALID = 'KMS_ACCESS_KEY_FILE: not a valid credential file';

let directory: string;
let file: string;
beforeEach(() => {
  const root = join(process.cwd(), '.tmp');
  mkdirSync(root, { recursive: true });
  directory = mkdtempSync(join(root, 'kms-credential-'));
  file = join(directory, 'credential.json');
});
afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

const read = () =>
  readKmsCredential({
    regionId: 'cn-hangzhou',
    endpoint: 'kms-vpc.cn-hangzhou.aliyuncs.com',
    keyId: 'key-unit',
    ramRole: '',
    accessKeyFile: file,
  });

it('[AC-B1-30d-U#4] only the two fields are taken: the file cannot choose another credential type', async () => {
  writeFileSync(
    file,
    JSON.stringify({
      type: 'ecs_ram_role',
      roleName: 'role-unit',
      access_key_id: 'unit-id',
      access_key_secret: 'unit-value',
    }),
  );
  expect(await read()).toStrictEqual({
    type: 'access_key',
    accessKeyId: 'unit-id',
    accessKeySecret: 'unit-value',
  });
});

it('[AC-B1-30d-U#5] bytes that are not UTF-8 are an invalid file', async () => {
  writeFileSync(
    file,
    Buffer.concat([
      Buffer.from('{"access_key_id":"unit-id","access_key_secret":"unit-'),
      Buffer.from([0xff]),
      Buffer.from('"}'),
    ]),
  );
  await expect(read()).rejects.toThrow(new Error(INVALID));
});

it('[AC-B1-30d-U#6] a refusal is a plain Error with nothing attached to it', async () => {
  writeFileSync(file, '{"access_key_id":"unit-id",');
  const error: unknown = await read().catch((reason: unknown) => reason);
  expect(error).toBeInstanceOf(Error);
  expect(
    Reflect.ownKeys(error as Error)
      .filter((key) => key !== 'stack')
      .map((key) => [key, Reflect.get(error as Error, key)]),
  ).toEqual([['message', INVALID]]);
});
