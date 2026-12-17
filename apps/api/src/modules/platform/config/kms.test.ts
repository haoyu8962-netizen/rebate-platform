import { expect, it } from 'vitest';
import { kmsVariablesSet, readKmsConfig } from './kms.ts';

const env = (endpoint: string) => ({
  KMS_REGION_ID: 'cn-hangzhou',
  KMS_ENDPOINT: endpoint,
  KMS_KEY_ID: 'key-unit',
  KMS_RAM_ROLE: 'role-unit',
});

// A character before the suffix must not leave another host as the real target.
it.each(['kms.x#.aliyuncs.com', 'kms.x?.aliyuncs.com', 'kms.x\\.aliyuncs.com', '.aliyuncs.com'])(
  '[AC-B1-30a-U#5] endpoint %s is refused',
  (endpoint) => {
    expect(readKmsConfig('prod', env(endpoint))).toEqual({
      kms: null,
      problems: ['KMS_ENDPOINT: must be a host name ending in .aliyuncs.com'],
    });
  },
);

it('[AC-B1-30a-U#6] the documented shared-gateway hosts are accepted', () => {
  for (const endpoint of ['kms.cn-hangzhou.aliyuncs.com', 'kms-vpc.cn-hangzhou.aliyuncs.com']) {
    expect(readKmsConfig('prod', env(endpoint)).problems).toEqual([]);
  }
});

const shared = {
  KMS_REGION_ID: 'cn-hangzhou',
  KMS_ENDPOINT: 'kms-vpc.cn-hangzhou.aliyuncs.com',
  KMS_KEY_ID: 'key-unit',
};

it('[AC-B1-30d-U#1] several things wrong at once give one problem, in the documented order', () => {
  const wrong = {
    ...shared,
    KMS_ENDPOINT: 'kms.example.invalid',
    KMS_ACCESS_KEY_FILE: 'relative/unit',
  };
  const problemsOf = (change: Record<string, string>) =>
    readKmsConfig('prod', { ...wrong, ...change }).problems;
  expect(problemsOf({ KMS_KEY_ID: '', KMS_RAM_ROLE: 'role-unit' })).toEqual([
    'KMS_RAM_ROLE, KMS_ACCESS_KEY_FILE: set only one',
  ]);
  expect(problemsOf({ KMS_KEY_ID: '' })).toEqual([
    'KMS_REGION_ID, KMS_ENDPOINT, KMS_KEY_ID, KMS_ACCESS_KEY_FILE: must be set together',
  ]);
  expect(problemsOf({})).toEqual(['KMS_ENDPOINT: must be a host name ending in .aliyuncs.com']);
  expect(problemsOf({ KMS_ENDPOINT: shared.KMS_ENDPOINT })).toEqual([
    'KMS_ACCESS_KEY_FILE: must be an absolute path',
  ]);
});

it('[AC-B1-30d-U#2] without the file the problem still names the role only', () => {
  expect(readKmsConfig('prod', { ...shared, KMS_ACCESS_KEY_FILE: '' })).toStrictEqual({
    kms: null,
    problems: ['KMS_REGION_ID, KMS_ENDPOINT, KMS_KEY_ID, KMS_RAM_ROLE: must be set together'],
  });
});

it('[AC-B1-30d-U#3] kmsVariablesSet needs the shared variables and a credential source', () => {
  const file = { KMS_ACCESS_KEY_FILE: '/unit/credential' };
  const role = { KMS_RAM_ROLE: 'role-unit' };
  expect(kmsVariablesSet({ ...shared, ...file })).toBe(true);
  expect(kmsVariablesSet({ ...shared, ...role })).toBe(true);
  expect(kmsVariablesSet(shared)).toBe(false);
  for (const name of Object.keys(shared)) {
    expect(kmsVariablesSet({ ...shared, ...file, [name]: '' }), name).toBe(false);
  }
});
