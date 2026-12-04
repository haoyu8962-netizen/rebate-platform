// Agent model path settings (B3-03t; BR-AI-14, BR-AI-21): the Bailian (Qwen) API key and the
// directory of the private prompt files of the stream entry. Pure: only looks at the given object,
// never echoes a value in a problem.
//
// - local / test: nothing is read (no real model there; 规划/11 §8「真实密钥被本地栈加载」); setting
//   BAILIAN_API_KEY is refused by startupViolations (./credential-env.ts lists the name).
// - staging / prod: AGENT_PROMPT_DIR set but not an absolute path → problem; BAILIAN_API_KEY unset
//   or blank → null (the stream keeps the no-model path; not a problem); otherwise the key as set
//   and the directory (null when unset; an empty value is set and refused).
import { posix } from 'node:path';
import type { AppEnv } from './app-env.ts';
import { BAILIAN_API_KEY_ENV } from './credential-env.ts';

export const AGENT_PROMPT_DIR_ENV = 'AGENT_PROMPT_DIR';

export interface AgentModelConfig {
  readonly bailianApiKey: string;
  readonly promptDir: string | null;
}

export function readAgentModelConfig(
  appEnv: AppEnv,
  env: Readonly<Record<string, string | undefined>>,
): { readonly agentModel: AgentModelConfig | null; readonly problems: readonly string[] } {
  if (appEnv !== 'staging' && appEnv !== 'prod') return { agentModel: null, problems: [] };
  const dir = env[AGENT_PROMPT_DIR_ENV];
  // Set means present, also empty (`AGENT_PROMPT_DIR=` rendered by a template): only an absolute
  // path is accepted, so an empty value is refused like any other relative one (B3-03t money r1).
  const promptDir = dir === undefined ? null : dir;
  if (promptDir !== null && !posix.isAbsolute(promptDir)) {
    return { agentModel: null, problems: [`${AGENT_PROMPT_DIR_ENV}: must be an absolute path`] };
  }
  const apiKey = env[BAILIAN_API_KEY_ENV];
  if (typeof apiKey !== 'string' || apiKey.trim() === '') return { agentModel: null, problems: [] };
  return { agentModel: Object.freeze({ bailianApiKey: apiKey, promptDir }), problems: [] };
}
