import type { AppEnv } from './app-env.ts';

export interface AgentModelConfig {
  readonly bailianApiKey: string;
  readonly promptDir: string | null;
}

export function readAgentModelConfig(
  appEnv: AppEnv,
  env: Readonly<Record<string, string | undefined>>,
): { readonly agentModel: AgentModelConfig | null; readonly problems: readonly string[] } {
  void appEnv;
  void env;
  throw new Error('NotImplemented: readAgentModelConfig');
}
