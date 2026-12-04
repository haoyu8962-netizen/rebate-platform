import { expect, it, vi } from 'vitest';

import {
  ConfigError,
  loadConfig,
  readAgentModelConfig,
} from '../../../../apps/api/src/modules/platform/config/index.ts';
import {
  findCredentialLikeEnvNames,
  looksLikeRealCredentialEnvName,
} from '../../../../apps/api/src/modules/platform/config/credential-env.ts';
import { exposedText } from '../model-openai-compat/kit.ts';
import { FAKE_KEY, PROMPT_DIR } from './kit.ts';

const KEY_NAME = 'BAILIAN_API_KEY';
const BAD_DIR = 'relative/fixture-dir-do-not-log';
const BAD_DIR_PROBLEM = 'AGENT_PROMPT_DIR: must be an absolute path';
const STAGING = {
  APP_ENV: 'staging',
  FIELD_KEY_PROVIDER: 'kms',
  FIELD_KEYRING_FILE: '/synthetic-field/keyring.json',
  PRIOR_IDENTITY_KEY_PROVIDER: 'kms',
  PRIOR_IDENTITY_KEYRING_FILE: '/synthetic-prior/keyring.json',
  AGENT_USER_HASH_KEY: 'unit-test-agent-user-hash-key',
};

function configError(env: Record<string, string>) {
  try {
    loadConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) return error;
    throw error;
  }
  return expect.fail('设置违规时应拒绝启动');
}

it('[AC-B3-03t#7][BR-AI-14] local 与 test 不读取模型环境变量值', () => {
  const read = vi.fn(() => FAKE_KEY);
  const env = new Proxy({}, { get: read });
  for (const appEnv of ['local', 'test'] as const) {
    expect(readAgentModelConfig(appEnv, env)).toEqual({ agentModel: null, problems: [] });
  }
  expect(read).not.toHaveBeenCalled();
});

it('[AC-B3-03t#7][BR-AI-14][BR-AI-21] staging 与 prod 只接受绝对路径并保留假 Key 原值', () => {
  for (const appEnv of ['staging', 'prod'] as const) {
    const original = ' ' + FAKE_KEY + ' ';
    expect(
      readAgentModelConfig(appEnv, { BAILIAN_API_KEY: original, AGENT_PROMPT_DIR: PROMPT_DIR }),
    ).toEqual({ agentModel: { bailianApiKey: original, promptDir: PROMPT_DIR }, problems: [] });
    expect(readAgentModelConfig(appEnv, { BAILIAN_API_KEY: original })).toEqual({
      agentModel: { bailianApiKey: original, promptDir: null },
      problems: [],
    });
    for (const apiKey of [undefined, '', ' \t']) {
      expect(
        readAgentModelConfig(appEnv, { BAILIAN_API_KEY: apiKey, AGENT_PROMPT_DIR: PROMPT_DIR }),
      ).toEqual({ agentModel: null, problems: [] });
    }
    for (const apiKey of [FAKE_KEY, undefined]) {
      expect(
        readAgentModelConfig(appEnv, { BAILIAN_API_KEY: apiKey, AGENT_PROMPT_DIR: BAD_DIR }),
      ).toEqual({ agentModel: null, problems: [BAD_DIR_PROBLEM] });
    }
  }
});

it('[AC-B3-03t#7][BR-AI-14] 百炼变量进入已声明凭据名单，local 与 test 启动错误只暴露变量名', () => {
  expect(looksLikeRealCredentialEnvName(KEY_NAME)).toBe(true);
  expect(findCredentialLikeEnvNames({ BAILIAN_API_KEY: FAKE_KEY })).toEqual([KEY_NAME]);
  for (const appEnv of ['local', 'test']) {
    const error = configError({ APP_ENV: appEnv, BAILIAN_API_KEY: FAKE_KEY });
    expect(error.problems).toEqual([expect.stringContaining(KEY_NAME)]);
    expect(error.message).toContain(KEY_NAME);
    expect(exposedText(error)).not.toContain(FAKE_KEY);
  }
});

it('[AC-B3-03t#7][BR-AI-14][BR-AI-21] staging 启动配置传递模型设置，违规路径进入启动问题且不携带变量值', () => {
  const env = { ...STAGING, BAILIAN_API_KEY: FAKE_KEY, AGENT_PROMPT_DIR: PROMPT_DIR };
  expect(loadConfig(env).agentModel).toEqual({ bailianApiKey: FAKE_KEY, promptDir: PROMPT_DIR });
  const error = configError({ ...env, AGENT_PROMPT_DIR: BAD_DIR });
  expect(error.problems).toContain(BAD_DIR_PROBLEM);
  expect(error.message).toContain(BAD_DIR_PROBLEM);
  expect(exposedText(error)).not.toContain(BAD_DIR);
  expect(exposedText(error)).not.toContain(FAKE_KEY);
});
