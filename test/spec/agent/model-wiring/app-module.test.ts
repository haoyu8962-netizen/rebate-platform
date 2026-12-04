import { expect, it, vi } from 'vitest';

import {
  FixedClock,
  createRootLogger,
  loadConfig,
  type AppConfig,
} from '../../../../apps/api/src/modules/platform/index.ts';
import { FAKE_KEY, PROMPT_DIR } from './kit.ts';

it('[AC-B3-03t#11][BR-AI-14] 只有 staging 或 prod 的 stream 且有模型设置时才传递 model', async () => {
  // Only build the module tree. The URL imports keep Nest decorators out of the test tsconfig.
  const { AppModule } = (await import(
    new URL('../../../../apps/api/src/app.module.ts', import.meta.url).href
  )) as { AppModule: { forEntry(options: object): unknown } };
  const { AgentModule } = (await import(
    new URL('../../../../apps/api/src/modules/agent/index.ts', import.meta.url).href
  )) as { AgentModule: { forStream(options: object): unknown } };
  const forStream = vi.spyOn(AgentModule, 'forStream');
  const base = loadConfig({ APP_ENV: 'test' });
  const agentModel = { bailianApiKey: FAKE_KEY, promptDir: PROMPT_DIR };
  const model = { apiKey: FAKE_KEY, promptDir: PROMPT_DIR };
  const clock = new FixedClock('2026-10-17T02:00:00.000Z');

  function assemble(config: AppConfig) {
    forStream.mockClear();
    AppModule.forEntry({
      entry: 'stream',
      config,
      clock,
      logger: createRootLogger({ level: 'silent', entry: 'stream', appEnv: config.appEnv }),
    });
    expect(forStream, config.appEnv).toHaveBeenCalledTimes(1);
    return forStream.mock.calls[0]![0];
  }

  try {
    for (const appEnv of ['local', 'test', 'staging', 'prod'] as const) {
      expect(assemble({ ...base, appEnv }), appEnv).not.toHaveProperty('model');
      expect(assemble({ ...base, appEnv, agentModel: null }), appEnv).not.toHaveProperty('model');
    }
    for (const appEnv of ['local', 'test'] as const) {
      expect(assemble({ ...base, appEnv, agentModel }), appEnv).not.toHaveProperty('model');
    }
    for (const appEnv of ['staging', 'prod'] as const) {
      expect(assemble({ ...base, appEnv, agentModel }), appEnv).toHaveProperty('model', model);
      expect(
        assemble({ ...base, appEnv, agentModel: { ...agentModel, promptDir: null } }),
        appEnv,
      ).toHaveProperty('model', { ...model, promptDir: null });
    }
  } finally {
    forStream.mockRestore();
  }
}, 60_000);
