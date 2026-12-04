import { readFileSync } from 'node:fs';

import { createTestDatabase } from '@couli/db/testing';
import { expect, it, vi } from 'vitest';

import type {
  FetchLike,
  FetchResponseLike,
} from '../../../../apps/api/src/modules/agent/model-gateway/index.ts';
import {
  createAgentStreamRuntime,
  createProductionModelRouting,
  type AgentStreamModelOptions,
  type AgentStreamSeams,
} from '../../../../apps/api/src/modules/agent/stream/mount/index.ts';
import {
  ANSWER,
  MODELS,
  QUERY,
  answer,
  doneView,
  flashPrices,
} from '../daily-budget/stream-kit.ts';
import { entry, FLASH } from '../model-routing/kit.ts';
import { fakeFetch, streamResponse } from '../model-openai-compat/kit.ts';
import { fixture, passInput } from '../stream-assembly/kit.ts';
import {
  LEVEL,
  contentReaderFor,
  message,
  openSession,
  send,
  setConfig,
  usePgEach,
  type Frame,
} from '../stream-mount/kit.ts';
import { never } from '../stream-run/kit.ts';
import { ENDPOINT, FAKE_KEY, PROMPT_DIR, promptRef, SYSTEM } from './kit.ts';

const pg = usePgEach(createTestDatabase);
const ROUTE = 'agent.model_route';
const MODEL_OPTIONS = { apiKey: FAKE_KEY, promptDir: PROMPT_DIR };
const MODEL_TIMEOUT_MS = 250;

async function setup() {
  const db = pg.db;
  const f = await fixture(db);
  const contentReader = contentReaderFor(db, f.time.clock);
  const review = vi.fn(async () => 'pass' as const);

  function mount(options: {
    model?: AgentStreamModelOptions;
    modelRouting?: AgentStreamSeams['modelRouting'];
  }) {
    const runtime = createAgentStreamRuntime(
      {
        db,
        clock: f.time.clock,
        logger: f.logs.logger,
        contentReader,
        consentReader: f.consentReader,
        assembly: () => ({
          ...f.build(),
          safety: { inputCheck: passInput, review: { review } },
        }),
        ...(options.model === undefined ? {} : { model: options.model }),
      },
      {
        schedule: f.time.scheduler,
        ...(options.modelRouting === undefined ? {} : { modelRouting: options.modelRouting }),
      },
    );
    return { ...f, runtime };
  }

  async function configureModels() {
    await setConfig(db, f.caller.appId, MODELS, flashPrices());
    await setConfig(db, f.caller.appId, ROUTE, { mode: 'models', primary: 'flash', backup: null });
    await setConfig(db, f.caller.appId, 'agent.model_timeout_ms', MODEL_TIMEOUT_MS);
  }

  function modelRouting(fetch: FetchLike) {
    const bytes = new TextEncoder().encode(SYSTEM);
    const routing = createProductionModelRouting({
      options: MODEL_OPTIONS,
      selection: async (appId) => (await contentReader.configValue(appId, ROUTE))?.value ?? null,
      clock: f.time.clock,
      logger: f.logs.logger,
      table: { entries: [entry('flash')], crossVendor: [] },
      consentVendors: ['qwen'],
      endpoints: { qwen: ENDPOINT },
      promptRef: promptRef(bytes),
      readFile: () => bytes,
      fetch,
    });
    expect(routing).toBeDefined();
    return routing!;
  }
  return { f, mount, review, modelRouting, configureModels };
}

function modelResponse(toolCall: boolean) {
  const { chunks } = answer(30, 4, toolCall);
  // 第一次只要求调用工具，第二次才有可下发的说明文字。
  const frames = toolCall ? chunks.slice(1) : chunks;
  const sse = frames.map((chunk) => 'data: ' + JSON.stringify(chunk) + '\n\n').join('');
  return streamResponse(200, sse + 'data: [DONE]\n\n', []);
}

function withoutGeneratedIds(frames: Frame[]) {
  const generated = new Set(['session_id', 'run_id', 'message_id', 'result_set_id', 'link_id']);
  return JSON.parse(
    JSON.stringify(frames, (key, value: unknown) => (generated.has(key) ? undefined : value)),
  ) as unknown;
}

function expectProductCard(frames: Frame[]) {
  expect(frames).toContainEqual(
    expect.objectContaining({
      event: 'card',
      data: expect.objectContaining({
        type: 'product_list',
        data: expect.objectContaining({
          items: [expect.objectContaining({ product_key: 'tb:synthetic-cup' })],
        }),
      }),
    }),
  );
}

it('[AC-B3-03t#10][BR-AI-14][BR-AI-21] 空路由保持无模型帧且零次 fetch', async () => {
  const fetch = vi.fn(async () => {
    throw new Error('unexpected synthetic fetch');
  });
  vi.stubGlobal('fetch', fetch);
  try {
    const baseline = await setup();
    const configured = await setup();
    const old = baseline.mount({});
    try {
      const sessionId = await openSession(old, old.caller);
      const plainReply = await send(old, old.caller, sessionId, message('保温杯'));
      const plain = doneView(plainReply, 'fallback');
      const next = configured.mount({ model: MODEL_OPTIONS });
      try {
        const nextSession = await openSession(next, next.caller);
        const reply = await send(next, next.caller, nextSession, message('保温杯'));
        const gated = doneView(reply, 'fallback');
        expect(next.logs.of('agent_model_path_off')).toEqual([
          expect.objectContaining({ level: LEVEL.info, reason: 'no_route_entries' }),
        ]);
        expect(old.logs.of('agent_model_path_off')).toEqual([]);
        expect(withoutGeneratedIds(gated.frames)).toEqual(withoutGeneratedIds(plain.frames));
        expectProductCard(gated.frames);
        expect(gated.text).toBe('合成文案:agent.degraded');
        expect(fetch).not.toHaveBeenCalled();
      } finally {
        await next.runtime.close();
      }
    } finally {
      await old.runtime.close();
    }
  } finally {
    vi.unstubAllGlobals();
  }
}, 60_000);

it('[AC-B3-03t#10][BR-AI-14][BR-AI-16] 模型在预算内调工具出卡并下发说明', async () => {
  const kit = await setup();
  const fetch = vi
    .fn<FetchLike>()
    .mockResolvedValueOnce(modelResponse(true))
    .mockResolvedValueOnce(modelResponse(false));
  await kit.configureModels();
  const rig = kit.mount({ modelRouting: kit.modelRouting(fetch) });
  try {
    const sessionId = await openSession(rig, rig.caller);
    const view = doneView(await send(rig, rig.caller, sessionId, message(QUERY)), 'stop');
    expectProductCard(view.frames);
    expect(rig.searchProducts).toHaveBeenCalledTimes(1);
    expect(kit.review).toHaveBeenCalledWith(ANSWER);
    expect(view.text).toBe(ANSWER);
    expect(fetch).toHaveBeenCalledTimes(2);

    const allowlist = new URL('../../../../specs/agent-tools.allowlist', import.meta.url);
    const allowed = new Set(readFileSync(allowlist, 'utf8').trim().split(/\s+/u));
    const bodies = fetch.mock.calls.map(
      ([, init]) =>
        JSON.parse(init.body) as {
          readonly max_tokens: number;
          readonly tools: readonly { readonly function: { readonly name: string } }[];
          readonly messages: readonly unknown[];
        },
    );
    for (const body of bodies) {
      expect(body).toMatchObject({ model: FLASH, stream: true, enable_thinking: false });
      expect(Number.isSafeInteger(body.max_tokens)).toBe(true);
      expect(body.max_tokens).toBeGreaterThan(0);
      const names = body.tools.map((tool) => tool.function.name);
      expect(names).toContain('search_products');
      for (const name of names) expect(allowed.has(name), name).toBe(true);
      expect(body.messages[0]).toEqual({ role: 'system', content: SYSTEM });
    }
    expect(bodies[1]!.messages).toContainEqual(
      expect.objectContaining({ role: 'tool', tool_call_id: 'synthetic-tool-call' }),
    );
  } finally {
    await rig.runtime.close();
  }
}, 60_000);

it.each(['rejected', 'timeout'] as const)(
  '[AC-B3-03t#10][BR-AI-14][BR-AI-16] 模型调用 %s 后走无模型降级，仍返回商品卡且没有 error 帧',
  async (failure) => {
    const kit = await setup();
    await kit.configureModels();
    const wire = fakeFetch(async () => {
      if (failure === 'timeout') return never<FetchResponseLike>();
      throw new Error('synthetic fetch failure ' + FAKE_KEY);
    });
    const rig = kit.mount({ modelRouting: kit.modelRouting(wire.fetch) });
    try {
      const sessionId = await openSession(rig, rig.caller);
      const pending = send(rig, rig.caller, sessionId, message(QUERY));
      if (failure === 'timeout') {
        const started = await Promise.race([
          wire.called.then(() => true),
          pending.then(() => false),
        ]);
        expect(started).toBe(true);
        await rig.time.by(MODEL_TIMEOUT_MS);
        expect(wire.calls[0]?.init.signal.aborted).toBe(true);
      }
      const view = doneView(await pending, 'fallback');
      expect(wire.calls).toHaveLength(1);
      expectProductCard(view.frames);
      expect(view.frames.map((frame) => frame.event)).not.toContain('error');
      expect(view.text).toBe('合成文案:agent.degraded');
      expect(rig.logs.lines.join('')).not.toContain(FAKE_KEY);
    } finally {
      await rig.runtime.close();
    }
  },
  60_000,
);
