// B3-03t · BR-AI-14 / BR-AI-21: createProductionModelRouting's extra paths (model.ts). Fake fetch,
// fake key, synthetic prompt bytes; nothing reaches the network.
import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';

import type { FetchLike, RouteEntry } from '../../model-gateway/index.ts';
import { createProductionModelRouting, type ProductionModelRoutingDeps } from './model.ts';

const FAKE_KEY = 'unit-test-bailian-key-not-real';
const SYSTEM = '合成提示词正文';
const bytes = new TextEncoder().encode(SYSTEM);
const flash: RouteEntry = {
  id: 'flash',
  vendor: 'qwen',
  tier: 'flash',
  model: 'qwen-flash-2026-09-01',
  evaluation: { report: 'reports/synthetic.md', signed: true },
};

function deps(patch: Partial<ProductionModelRoutingDeps> = {}) {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const fetch = vi.fn<FetchLike>(async () => {
    throw new Error('unexpected synthetic fetch');
  });
  const readFile = vi.fn<(path: string) => Uint8Array>(() => bytes);
  const value: ProductionModelRoutingDeps = {
    options: { apiKey: FAKE_KEY, promptDir: '/synthetic-prompts' },
    selection: async () => null,
    clock: { now: () => new Date('2026-12-04T00:00:00.000Z') },
    logger,
    table: { entries: [flash], crossVendor: [] },
    consentVendors: ['qwen'],
    endpoints: { qwen: 'https://model.example.invalid/v1' },
    promptRef: {
      name: 'agent-main',
      version: 1,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      maxChars: 100,
    },
    readFile,
    fetch,
    ...patch,
  };
  return { value, logger, fetch, readFile };
}

it('[AC-B3-03t#8][BR-AI-14] the consent list gates the usable entries too', () => {
  const { value, logger } = deps({ consentVendors: [] });
  expect(createProductionModelRouting(value)).toBeUndefined();
  expect(logger.info.mock.calls).toEqual([
    [{ reason: 'no_route_entries' }, 'agent_model_path_off'],
  ]);
});

it('[AC-B3-03t#8][BR-AI-14] no Qwen endpoint keeps the path off with one warning', () => {
  const { value, logger, fetch } = deps({ endpoints: {} });
  expect(createProductionModelRouting(value)).toBeUndefined();
  expect(logger.warn.mock.calls).toEqual([[{ reason: 'endpoint_unset' }, 'agent_model_path_off']]);
  expect(logger.info).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it('[AC-B3-03t#9][BR-AI-14] the same entry as primary and backup is tried once, and routing calls no vendor', async () => {
  const { value, fetch } = deps({
    selection: async () => ({ mode: 'models', primary: 'flash', backup: 'flash' }),
  });
  const routing = createProductionModelRouting(value);
  expect(await routing?.route('synthetic-app')).toEqual({
    mode: 'models',
    attempts: [flash],
    dropped: [],
  });
  expect(fetch).not.toHaveBeenCalled();
});
