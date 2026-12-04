// B3-03t · BR-AI-14: the Bailian key and the prompt directory (agent-model.ts). Fake values only.
import { expect, it } from 'vitest';

import { readAgentModelConfig } from './agent-model.ts';
import { looksLikeRealCredentialEnvName } from './credential-env.ts';

const FAKE_KEY = 'unit-test-bailian-key-not-real';

it('[AC-B3-03t#7][BR-AI-14] an empty AGENT_PROMPT_DIR is set and not an absolute path', () => {
  for (const apiKey of [FAKE_KEY, undefined]) {
    expect(
      readAgentModelConfig('staging', { BAILIAN_API_KEY: apiKey, AGENT_PROMPT_DIR: '' }),
    ).toEqual({ agentModel: null, problems: ['AGENT_PROMPT_DIR: must be an absolute path'] });
  }
  expect(readAgentModelConfig('staging', { BAILIAN_API_KEY: FAKE_KEY })).toEqual({
    agentModel: { bailianApiKey: FAKE_KEY, promptDir: null },
    problems: [],
  });
});

it('[AC-B3-03t#7][BR-AI-14] a blank AGENT_PROMPT_DIR is not an absolute path', () => {
  expect(
    readAgentModelConfig('prod', { BAILIAN_API_KEY: FAKE_KEY, AGENT_PROMPT_DIR: ' ' }),
  ).toEqual({ agentModel: null, problems: ['AGENT_PROMPT_DIR: must be an absolute path'] });
});

it('[AC-B3-03t#7][BR-AI-14] the key name is declared whatever its case', () => {
  expect(looksLikeRealCredentialEnvName('bailian_api_key')).toBe(true);
  expect(looksLikeRealCredentialEnvName('AGENT_PROMPT_DIR')).toBe(false);
});
