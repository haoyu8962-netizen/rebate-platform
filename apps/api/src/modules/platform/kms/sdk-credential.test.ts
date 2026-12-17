// What the SDK classes are given (B1-30d). Both packages are replaced, so this alone shows that a
// file that was read is also the credential the client signs with: with the real classes a client
// still built on the role looks the same.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createKmsSdkClient } from './sdk.ts';

const built = vi.hoisted(() => ({
  configs: [] as { readonly fields: unknown }[],
  credentials: [] as { readonly config: unknown }[],
  clients: [] as { readonly options: Readonly<Record<string, unknown>> }[],
}));

// One `.default` deeper, as the real CommonJS packages load under ESM.
vi.mock('@alicloud/credentials', () => {
  class Config {
    readonly fields: unknown;
    constructor(fields: unknown) {
      this.fields = fields;
      built.configs.push(this);
    }
  }
  class Credential {
    readonly config: unknown;
    constructor(config: unknown) {
      this.config = config;
      built.credentials.push(this);
    }
  }
  return { default: { default: Credential, Config } };
});
vi.mock('@alicloud/kms20160120', () => {
  class Client {
    readonly options: Readonly<Record<string, unknown>>;
    constructor(options: Readonly<Record<string, unknown>>) {
      this.options = options;
      built.clients.push(this);
    }
  }
  return { default: { default: Client } };
});

const SHARED = {
  regionId: 'cn-hangzhou',
  endpoint: 'kms-vpc.cn-hangzhou.aliyuncs.com',
  keyId: 'key-unit',
};

let directory: string;
let file: string;
beforeEach(() => {
  built.configs.length = 0;
  built.credentials.length = 0;
  built.clients.length = 0;
  const root = join(process.cwd(), '.tmp');
  mkdirSync(root, { recursive: true });
  directory = mkdtempSync(join(root, 'kms-sdk-credential-'));
  file = join(directory, 'credential.json');
});
afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

/** One Config with exactly `fields`, the credential built from it, the client signing with that. */
function expectOneClientWith(fields: Readonly<Record<string, unknown>>): void {
  expect(built.configs).toHaveLength(1);
  expect(built.configs[0]?.fields).toStrictEqual(fields);
  expect(built.credentials).toHaveLength(1);
  expect(built.credentials[0]?.config).toBe(built.configs[0]);
  expect(built.clients).toHaveLength(1);
  const options: Readonly<Record<string, unknown>> = built.clients[0]?.options ?? {};
  const { credential, ...rest } = options;
  expect(credential).toBe(built.credentials[0]);
  expect(rest).toStrictEqual({
    regionId: SHARED.regionId,
    endpoint: SHARED.endpoint,
    protocol: 'https',
    connectTimeout: 3000,
    readTimeout: 5000,
  });
}

it('[AC-B1-30d-U#7] the RAM role: the client signs with the role, IMDSv2 only', async () => {
  await createKmsSdkClient({ ...SHARED, ramRole: 'role-unit' });
  expectOneClientWith({ type: 'ecs_ram_role', roleName: 'role-unit', disableIMDSv1: true });
});

it('[AC-B1-30d-U#8] the access key file: the client signs with the two values of the file, no role', async () => {
  writeFileSync(
    file,
    JSON.stringify({ access_key_id: 'unit-id', access_key_secret: 'unit-value' }),
  );
  await createKmsSdkClient({ ...SHARED, ramRole: '', accessKeyFile: file });
  expectOneClientWith({
    type: 'access_key',
    accessKeyId: 'unit-id',
    accessKeySecret: 'unit-value',
  });
});

it.each([
  ['missing', undefined, 'KMS_ACCESS_KEY_FILE: cannot be read'],
  [
    'without a secret',
    '{"access_key_id":"unit-id"}',
    'KMS_ACCESS_KEY_FILE: not a valid credential file',
  ],
  [
    'with an empty id',
    '{"access_key_id":"","access_key_secret":"unit-value"}',
    'KMS_ACCESS_KEY_FILE: not a valid credential file',
  ],
] as const)(
  '[AC-B1-30d-U#9] a file %s: rejected as it is, no credential and no client is built',
  async (_label, content, message) => {
    if (content !== undefined) writeFileSync(file, content);
    // A role next to the file must not be used either.
    await expect(
      createKmsSdkClient({ ...SHARED, ramRole: 'role-unit', accessKeyFile: file }),
    ).rejects.toThrow(new Error(message));
    expect(built).toEqual({ configs: [], credentials: [], clients: [] });
  },
);
