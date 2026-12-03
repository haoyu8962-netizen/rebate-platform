import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it, vi } from 'vitest';

import {
  buildModelRequest,
  quirksFor,
  toVendorRequest,
  type FetchLike,
} from '../../../../apps/api/src/modules/agent/model-gateway/index.ts';
import type { PromptLoadFailure } from '../../../../apps/api/src/modules/agent/prompt/index.ts';
import { createProductionModelRouting } from '../../../../apps/api/src/modules/agent/stream/mount/index.ts';
import { entry, fixedClock, FLASH, PLUS } from '../model-routing/kit.ts';
import { sseText, streamResponse } from '../model-openai-compat/kit.ts';
import { LEVEL, Logs } from '../stream-mount/kit.ts';
import { ENDPOINT, FAKE_KEY, PROMPT_DIR, promptRef, SYSTEM } from './kit.ts';

const bodyBytes = new TextEncoder().encode(SYSTEM);

function setup() {
  const logs = new Logs();
  const fetch = vi.fn<FetchLike>(async () => streamResponse(200, sseText(), []));
  const readFile = vi.fn<(path: string) => Uint8Array>(() => bodyBytes);
  return {
    logs,
    deps: {
      options: { apiKey: FAKE_KEY, promptDir: PROMPT_DIR },
      clock: fixedClock,
      logger: logs.logger,
      table: { entries: [entry('flash'), entry('plus')], crossVendor: [] },
      consentVendors: ['qwen'],
      endpoints: { qwen: ENDPOINT },
      promptRef: promptRef(bodyBytes),
      selection: vi.fn<(appId: string) => Promise<unknown>>(async () => null),
      readFile,
      fetch,
    },
  };
}

function expectPrivateLogs(logs: Logs, ...sentinels: string[]) {
  for (const value of [FAKE_KEY, SYSTEM, ...sentinels]) {
    expect(logs.lines.join('')).not.toContain(value);
  }
}

it('[AC-B3-03t#8][BR-AI-14][BR-AI-21] 无可用条目先关闭模型路径，连提示词也不读', () => {
  for (const entries of [[], [entry('unsigned', { evaluation: null })]]) {
    const { deps, logs } = setup();
    const table = { entries, crossVendor: [] };
    expect(createProductionModelRouting({ ...deps, table })).toBeUndefined();
    expect(logs.of('agent_model_path_off')).toEqual([
      expect.objectContaining({ level: LEVEL.info, reason: 'no_route_entries' }),
    ]);
    expect(deps.readFile).not.toHaveBeenCalled();
    expect(deps.fetch).not.toHaveBeenCalled();
    expectPrivateLogs(logs);
  }
});

it('[AC-B3-03t#8][BR-AI-21] 提示词目录未设时告警并关闭模型路径', () => {
  const { deps, logs } = setup();
  const options = { ...deps.options, promptDir: null };
  expect(createProductionModelRouting({ ...deps, options })).toBeUndefined();
  expect(logs.of('agent_model_path_off')).toEqual([
    expect.objectContaining({ level: LEVEL.warn, reason: 'prompt_dir_unset' }),
  ]);
  expect(deps.readFile).not.toHaveBeenCalled();
  expect(deps.fetch).not.toHaveBeenCalled();
  expectPrivateLogs(logs);
});

it('[AC-B3-03t#8][BR-AI-21] 提示词加载失败时按原因关停并保护日志', () => {
  const other = new TextEncoder().encode('合成但错误的正文');
  const invalid = Uint8Array.of(0xff);
  const blank = new TextEncoder().encode(' \n');
  const pathSentinel = 'relative-synthetic-prompt-dir';
  type Failure = readonly [PromptLoadFailure, string, Uint8Array | null, Uint8Array, number];
  const cases: readonly Failure[] = [
    ['dir_invalid', pathSentinel, bodyBytes, bodyBytes, 20],
    ['unreadable', PROMPT_DIR, null, bodyBytes, 20],
    ['hash_mismatch', PROMPT_DIR, other, bodyBytes, 20],
    ['not_utf8', PROMPT_DIR, invalid, invalid, 20],
    ['empty', PROMPT_DIR, blank, blank, 20],
    ['too_long', PROMPT_DIR, bodyBytes, bodyBytes, 1],
  ];
  for (const [reason, promptDir, bytes, reference, maxChars] of cases) {
    const { deps, logs } = setup();
    deps.readFile.mockImplementation(() => {
      if (bytes === null) throw new Error('synthetic read error ' + FAKE_KEY + ' ' + SYSTEM);
      return bytes;
    });
    const routing = createProductionModelRouting({
      ...deps,
      options: { ...deps.options, promptDir },
      promptRef: promptRef(reference, maxChars),
    });
    expect(routing, reason).toBeUndefined();
    expect(logs.of('agent.prompt_unavailable'), reason).toEqual([
      expect.objectContaining({ level: LEVEL.error, reason, prompt: 'agent-main@1' }),
    ]);
    expect(deps.fetch, reason).not.toHaveBeenCalled();
    expectPrivateLogs(logs, promptDir, new TextDecoder().decode(other));
  }
});

it('[AC-B3-03t#9][BR-AI-14][BR-AI-21][BR-AI-16] 千问按 app 路由并逐次计量', async () => {
  const { deps, logs } = setup();
  const parent = fileURLToPath(new URL('../../../../.tmp/model-wiring/', import.meta.url));
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, 'prompt-'));
  const primary = entry('synthetic-primary-selection');
  const backup = entry('plus', { id: 'synthetic-backup-selection' });
  const hiddenSelection = 'synthetic-invalid-selection-do-not-log';
  const selectionFailure = new Error('synthetic selection unavailable');
  deps.selection
    .mockResolvedValueOnce({ mode: 'models', primary: primary.id, backup: backup.id })
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ mode: 'models', primary: hiddenSelection })
    .mockRejectedValueOnce(selectionFailure);

  try {
    mkdirSync(join(dir, 'agent-main'));
    writeFileSync(join(dir, 'agent-main', '1.md'), bodyBytes);
    const routing = createProductionModelRouting({
      options: { ...deps.options, promptDir: dir },
      clock: deps.clock,
      logger: deps.logger,
      table: { entries: [primary, backup], crossVendor: [] },
      consentVendors: deps.consentVendors,
      endpoints: deps.endpoints,
      promptRef: deps.promptRef,
      selection: deps.selection,
      fetch: deps.fetch,
    });
    expect(routing).toBeDefined();
    expect(routing).not.toHaveProperty('review');
    expect(logs.of('agent_model_path_on')).toEqual([
      expect.objectContaining({
        level: LEVEL.info,
        prompt_version: 'agent-main@1',
        route_entries: 2,
      }),
    ]);
    expect(deps.fetch).not.toHaveBeenCalled();

    const selected = await routing!.route('with-model');
    expect(selected).toEqual({
      mode: 'models',
      attempts: [primary, backup],
      dropped: [],
    });
    const off = { mode: 'no_model', attempts: [], dropped: [] };
    expect(await routing!.route('without-model')).toEqual(off);
    expect(await routing!.route('invalid-selection')).toEqual(off);
    await expect(routing!.route('unavailable-selection')).rejects.toBe(selectionFailure);
    expect(deps.selection.mock.calls).toEqual([
      ['with-model'],
      ['without-model'],
      ['invalid-selection'],
      ['unavailable-selection'],
    ]);
    expect(logs.of('agent.model_route_invalid')).toEqual([
      expect.objectContaining({ level: LEVEL.warn, app_id: 'invalid-selection' }),
    ]);

    const prompt = await routing!.prompt.current('with-model');
    expect(prompt).toEqual({ version: 'agent-main@1', system: SYSTEM });
    for (const { vendor, model } of selected.attempts) {
      const chat = {
        vendor,
        model,
        system: prompt!.system,
        tools: [],
        messages: [{ role: 'user' as const, content: '合成购物请求' }],
      };
      const request = toVendorRequest(buildModelRequest(chat, quirksFor(vendor)));
      const response = routing!.gateway.invoke({
        purpose: 'online',
        vendor: 'qwen',
        model,
        dataClass: 'user_input',
        body: request.body,
      });
      const usage = { input_tokens: 30, output_tokens: 4 };
      await expect(response).resolves.toMatchObject({ usage });
    }
    expect(deps.fetch).toHaveBeenCalledTimes(2);
    for (const [index, model] of [FLASH, PLUS].entries()) {
      const [url, request] = deps.fetch.mock.calls[index]!;
      expect(url).toBe(ENDPOINT + '/chat/completions');
      expect(new Headers(request.headers).get('Authorization')).toBe('Bearer ' + FAKE_KEY);
      const body: unknown = JSON.parse(request.body);
      expect(body).toMatchObject({ model, stream: true, enable_thinking: false });
    }
    expect(logs.of('agent.model_usage')).toEqual(
      [FLASH, PLUS].map((model) =>
        expect.objectContaining({
          level: LEVEL.info,
          vendor: 'qwen',
          model,
          input_tokens: 30,
          output_tokens: 4,
        }),
      ),
    );
    expectPrivateLogs(logs, primary.id, backup.id, hiddenSelection);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('[AC-B3-03t#9][BR-AI-14][BR-AI-21] 生产路由经同一套闸门：未签字、档位不符、不存在的条目都被剔除', async () => {
  const { deps, logs } = setup();
  const table = {
    entries: [entry('flash'), entry('plus'), entry('unsigned', { evaluation: null })],
    crossVendor: [],
  };
  deps.selection
    .mockResolvedValueOnce({ mode: 'models', primary: 'unsigned', backup: 'plus' })
    .mockResolvedValueOnce({ mode: 'models', primary: 'plus', backup: null })
    .mockResolvedValueOnce({ mode: 'models', primary: 'missing', backup: null });

  const routing = createProductionModelRouting({ ...deps, table });
  expect(routing).toBeDefined();
  expect(logs.of('agent_model_path_on')).toEqual([
    expect.objectContaining({ level: LEVEL.info, route_entries: 2 }),
  ]);
  expect(await routing!.route('synthetic-app')).toEqual({
    mode: 'models',
    attempts: [entry('plus')],
    dropped: [{ id: 'unsigned', reason: 'not_evaluated' }],
  });
  expect(await routing!.route('synthetic-app')).toEqual({
    mode: 'models',
    attempts: [],
    dropped: [{ id: 'plus', reason: 'tier_mismatch' }],
  });
  expect(await routing!.route('synthetic-app')).toEqual({
    mode: 'models',
    attempts: [],
    dropped: [{ id: 'missing', reason: 'unknown_entry' }],
  });
  expect(deps.fetch).not.toHaveBeenCalled();
});
