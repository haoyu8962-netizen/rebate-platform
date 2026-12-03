import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createTestDatabase } from '@couli/db/testing';
import { expect, it, vi } from 'vitest';

import type { FetchLike } from '../../../../apps/api/src/modules/agent/model-gateway/index.ts';
import { createAgentStreamRuntime } from '../../../../apps/api/src/modules/agent/stream/mount/index.ts';
import {
  ANSWER,
  MODELS,
  QUERY,
  answer,
  doneView,
  flashPrices,
} from '../daily-budget/stream-kit.ts';
import { entry, FLASH } from '../model-routing/kit.ts';
import { streamResponse } from '../model-openai-compat/kit.ts';
import { fixture, passInput } from '../stream-assembly/kit.ts';
import {
  APP,
  contentReaderFor,
  message,
  newMember,
  openSession,
  send,
  setConfig,
  usePgEach,
} from '../stream-mount/kit.ts';
import { FAKE_KEY, SYSTEM } from './kit.ts';

vi.mock(
  '../../../../apps/api/src/modules/agent/model-gateway/routing/table.ts',
  async (importOriginal) => {
    const original =
      await importOriginal<
        typeof import('../../../../apps/api/src/modules/agent/model-gateway/routing/table.ts')
      >();
    return {
      ...original,
      modelRouteTable: () => ({ entries: [entry('flash')], crossVendor: [] }),
    };
  },
);

vi.mock('../../../../apps/api/src/modules/agent/prompt/index.ts', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('../../../../apps/api/src/modules/agent/prompt/index.ts')>();
  const { promptRef, SYSTEM: system } = await import('./kit.ts');
  const ref = promptRef(new TextEncoder().encode(system));
  return { ...original, agentMainPromptRef: () => ref };
});

const pg = usePgEach(createTestDatabase);
const ROUTE = 'agent.model_route';

function modelResponse(toolCall: boolean) {
  const { chunks } = answer(30, 4, toolCall);
  const frames = toolCall ? chunks.slice(1) : chunks;
  const sse = frames.map((chunk) => 'data: ' + JSON.stringify(chunk) + '\n\n').join('');
  return streamResponse(200, sse + 'data: [DONE]\n\n', []);
}

it('[AC-B3-03t#10][BR-AI-14][BR-AI-21] 运行时按本 run 所属 app 的 agent.model_route 决定是否调模型', async () => {
  const db = pg.db;
  const caller = await newMember(db, { appId: 'synthetic-runtime-selection' });
  const f = await fixture(db, caller);
  const models = { mode: 'models', primary: 'flash', backup: null };
  await setConfig(db, caller.appId, MODELS, flashPrices());
  await setConfig(db, caller.appId, ROUTE, models);
  await setConfig(db, caller.appId, 'agent.model_timeout_ms', 250);

  const fetch = vi
    .fn<FetchLike>()
    .mockResolvedValueOnce(modelResponse(true))
    .mockResolvedValueOnce(modelResponse(false))
    .mockRejectedValue(new Error('unexpected synthetic fetch'));
  const parent = fileURLToPath(new URL('../../../../.tmp/model-wiring/', import.meta.url));
  mkdirSync(parent, { recursive: true });
  const promptDir = mkdtempSync(join(parent, 'runtime-prompt-'));
  try {
    mkdirSync(join(promptDir, 'agent-main'));
    writeFileSync(join(promptDir, 'agent-main', '1.md'), SYSTEM);
    vi.stubGlobal('fetch', fetch);
    const runtime = createAgentStreamRuntime(
      {
        db,
        clock: f.time.clock,
        logger: f.logs.logger,
        contentReader: contentReaderFor(db, f.time.clock),
        consentReader: f.consentReader,
        assembly: () => ({
          ...f.build(),
          safety: { inputCheck: passInput, review: { review: async () => 'pass' } },
        }),
        model: { apiKey: FAKE_KEY, promptDir },
      },
      { schedule: f.time.scheduler },
    );
    const rig = { ...f, runtime };
    async function query(reason: 'stop' | 'fallback') {
      const sessionId = await openSession(rig, caller);
      return doneView(await send(rig, caller, sessionId, message(QUERY)), reason);
    }

    try {
      const live = await query('stop');
      expect(live.text).toBe(ANSWER);
      expect(fetch).toHaveBeenCalled();
      for (const [, init] of fetch.mock.calls) {
        expect(JSON.parse(init.body)).toMatchObject({ model: FLASH });
      }
      const callCount = fetch.mock.calls.length;

      await setConfig(db, caller.appId, ROUTE, null);
      await f.time.by(1_000);
      const off = await query('fallback');
      expect(off.frames).toContainEqual(
        expect.objectContaining({
          event: 'card',
          data: expect.objectContaining({ type: 'product_list' }),
        }),
      );
      expect(fetch).toHaveBeenCalledTimes(callCount);

      await setConfig(db, APP, ROUTE, models);
      await f.time.by(1_000);
      await query('fallback');
      expect(fetch).toHaveBeenCalledTimes(callCount);

      const logged = f.logs.lines.join('');
      expect(logged).not.toContain(FAKE_KEY);
      expect(logged).not.toContain(SYSTEM);
    } finally {
      await runtime.close();
    }
  } finally {
    vi.unstubAllGlobals();
    rmSync(promptDir, { recursive: true, force: true });
  }
}, 60_000);
