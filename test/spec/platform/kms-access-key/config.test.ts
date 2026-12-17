import { expect, it } from 'vitest';
import { loadConfig } from '../../../../apps/api/src/modules/platform/config/config.ts';
import {
  kmsVariablesSet,
  readKmsConfig,
} from '../../../../apps/api/src/modules/platform/config/kms.ts';
import { KMS_ENV, configProblems } from '../kms/kit.ts';
import { KMS_BASE_ENV, KMS_BASE_NAMES, cloudEnv, fileKmsConfig } from './kit.ts';

const FILE_PATH = '/srv/b1-30d-test/credential.json';
const FILE_ENV = { KMS_ACCESS_KEY_FILE: FILE_PATH };
const COMPLETE_ENV = { ...KMS_BASE_ENV, ...FILE_ENV };

it.each(['staging', 'prod'] as const)(
  '[AC-B1-30d#1] %s 用公共三项和绝对文件路径配齐 KMS',
  (appEnv) => {
    const kms = fileKmsConfig(FILE_PATH);
    expect(readKmsConfig(appEnv, COMPLETE_ENV)).toStrictEqual({ kms, problems: [] });
    expect(loadConfig({ ...cloudEnv(appEnv), ...COMPLETE_ENV }, 'payout').kms).toStrictEqual(kms);
    expect(kmsVariablesSet(COMPLETE_ENV)).toBe(true);
  },
);

it('[AC-B1-30d#2] 同时设置文件和实例角色时拒绝配置并隐藏变量值', () => {
  const problem = 'KMS_RAM_ROLE, KMS_ACCESS_KEY_FILE: set only one';
  const env = { ...KMS_ENV, ...FILE_ENV };

  expect(readKmsConfig('prod', env)).toStrictEqual({ kms: null, problems: [problem] });
  const problems = configProblems(() => loadConfig({ ...cloudEnv('prod'), ...env }, 'payout'));
  expect(problems).toEqual([problem]);
  expect(readKmsConfig('prod', { KMS_RAM_ROLE: KMS_ENV['KMS_RAM_ROLE'], ...FILE_ENV })).toEqual({
    kms: null,
    problems: [problem],
  });
});

it('[AC-B1-30d#3] 文件加公共三项的七种真子集都报同一句缺项问题并隐藏路径', () => {
  const problem =
    'KMS_REGION_ID, KMS_ENDPOINT, KMS_KEY_ID, KMS_ACCESS_KEY_FILE: must be set together';
  // 全选的掩码不是本用例的一部分。掩码为零时只设置文件。
  for (let mask = 0; mask < 2 ** KMS_BASE_NAMES.length - 1; mask += 1) {
    const names = KMS_BASE_NAMES.filter((_name, index) => (mask & (1 << index)) !== 0);
    const env = { ...FILE_ENV, ...Object.fromEntries(names.map((name) => [name, KMS_ENV[name]])) };
    const label = names.length === 0 ? '只有文件' : names.join(', ');

    expect(readKmsConfig('prod', env), label).toStrictEqual({ kms: null, problems: [problem] });
    expect(
      configProblems(() => loadConfig({ ...cloudEnv('prod'), ...env }, 'payout')),
      label,
    ).toEqual([problem]);
  }
});

it('[AC-B1-30d#4] 文件形态的路径必须是绝对路径，接入点校验先于路径校验', () => {
  const problem = 'KMS_ACCESS_KEY_FILE: must be an absolute path';
  const env = { ...KMS_BASE_ENV, KMS_ACCESS_KEY_FILE: 'b1-30d-test/credential.json' };
  expect(readKmsConfig('prod', env)).toStrictEqual({ kms: null, problems: [problem] });
  const problems = configProblems(() => loadConfig({ ...cloudEnv('prod'), ...env }, 'payout'));
  expect(problems).toEqual([problem]);
  expect(readKmsConfig('prod', { ...env, KMS_ENDPOINT: 'https://kms.example.invalid' })).toEqual({
    kms: null,
    problems: ['KMS_ENDPOINT: must be a host name ending in .aliyuncs.com'],
  });
});

it.each(['local', 'test'] as const)(
  '[AC-B1-30d#5] %s 只设置文件也沿用 KMS 的拒绝文案',
  (appEnv) => {
    const problem = `KMS_*: must not be set when APP_ENV=${appEnv} (local and test never load real keys)`;
    expect(readKmsConfig(appEnv, FILE_ENV)).toStrictEqual({ kms: null, problems: [problem] });
    const problems = configProblems(() => loadConfig({ APP_ENV: appEnv, ...FILE_ENV }, 'payout'));
    expect(problems).toEqual([problem]);
  },
);
