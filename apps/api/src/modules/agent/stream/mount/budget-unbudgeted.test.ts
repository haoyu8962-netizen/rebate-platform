// B3-03t · BR-AI-16 / BR-AI-14: on the budgeted model path (./budget.ts), a run whose app routes no
// model is not budgeted (no reservation, no booking, no finish by budget) and takes the no-model
// path at once, as on a runtime without a model gateway. Synthetic ports only (no database, no
// listen, no network).
import { expect, it, vi } from 'vitest';

import type { RunBodyInput } from '../../http/index.ts';
import type { ResolvedRoute } from '../../model-gateway/routing/index.ts';
import type { AdmissionRequest, AdmissionResult } from '../admission/index.ts';
import type { RunBudgetPlan } from '../pg/admit.ts';
import type { RunContext } from '../run/index.ts';
import { createBudgetedModelPath } from './budget.ts';

const MODEL = 'qwen-flash-2026-09-01';
const NO_MODEL: ResolvedRoute = { mode: 'no_model', attempts: [], dropped: [] };

function path(route: () => Promise<ResolvedRoute>, failingKeys: readonly string[] = []) {
  const warn = vi.fn();
  const gateway = { invoke: vi.fn() };
  const configValuesByKey = vi.fn(async (key: string) => {
    if (failingKeys.includes(key)) throw new Error('synthetic read failure');
    return [{ appId: 'synthetic-app', value: key === 'agent.daily_budget_fen' ? 100 : 5_000 }];
  });
  const built = createBudgetedModelPath({
    gateway,
    route,
    content: {
      configValuesByKey,
      async freshConfigValue(_appId, key) {
        if (failingKeys.includes(key)) throw new Error('synthetic read failure');
        if (key !== 'agent.models') return null;
        return {
          value: { [MODEL]: { in_mfen_per_m: 100_000, out_mfen_per_m: 400_000, version: 'v1' } },
          version: 1,
        };
      },
    },
    clock: { now: () => new Date('2026-12-04T12:00:00+08:00') },
    scheduler: { now: () => 0, sleep: () => new Promise<void>(() => undefined) },
    logger: { warn } as never,
    attemptTimeoutMs: 20_000,
  });
  return { built, warn, gateway, configValuesByKey };
}

const request = { runId: 'synthetic-run', sessionId: 'synthetic-session' } as AdmissionRequest;
const accepted = { kind: 'accepted' } as AdmissionResult;
// The admission sees a blocked plan: nothing is reserved, and a stale run settled by the same
// admission is not checked against a budget of 0.
const UNBUDGETED: RunBudgetPlan = {
  blocked: true,
  budgetMfen: 0n,
  reserveMfen: 0n,
  priceVersion: null,
};

it('[AC-B3-03t#9][BR-AI-16] 本 app 路由为无模型时计划不预算：不读预算键，预算键读失败也不判 budget', async () => {
  const { built, warn, configValuesByKey } = path(
    async () => NO_MODEL,
    ['agent.daily_budget_fen', 'agent.models'],
  );
  let plan: RunBudgetPlan | undefined;
  await built.admit(request, async (budgeted) => {
    plan = await budgeted.budget!.plan('synthetic-app');
    return accepted;
  });
  expect(plan).toEqual(UNBUDGETED);
  expect(configValuesByKey).not.toHaveBeenCalled();
  expect(warn).not.toHaveBeenCalledWith(expect.anything(), 'agent.budget_unavailable');
  expect(warn).not.toHaveBeenCalledWith(expect.anything(), 'budget_price_missing');
});

it('[AC-B3-03t#9][BR-AI-16] 不预算的 run 提示词为空、模型按 route_no_model 降级，不调厂商也不判 budget', async () => {
  const { built, gateway } = path(async () => NO_MODEL);
  const inner = { current: vi.fn(async () => ({ version: '1', system: 'synthetic' })) };
  const prompt = built.prompt(inner);
  // The admission transaction writes no verdict for this sketch: an unbudgeted plan is still not
  // exhausted (the fail-close default holds only for budgeted plans).
  await built.admit(request, async (budgeted) => {
    await budgeted.budget!.plan('synthetic-app');
    return accepted;
  });
  const body = built.bind({ runId: 'synthetic-run' } as RunBodyInput, async () => {
    expect(await prompt.current('synthetic-app')).toBeNull();
    const outcome = await built.model.complete(
      { system: '', tools: [], messages: [] },
      {
        clock: { remainingMs: () => 1_000, charge: () => undefined },
        signal: new AbortController().signal,
      },
    );
    expect(outcome).toMatchObject({ kind: 'degraded', reason: 'route_no_model' });
    return { kind: 'done', finishReason: 'stop' };
  });
  await body({} as RunContext);
  expect(inner.current).not.toHaveBeenCalled();
  expect(gateway.invoke).not.toHaveBeenCalled();
  expect(await built.settleFields('synthetic-run')).toMatchObject({ spentMfen: 0n, calls: 0 });
});

const FLASH: ResolvedRoute = {
  mode: 'models',
  attempts: [
    {
      id: 'flash',
      vendor: 'qwen',
      tier: 'flash',
      model: MODEL,
      evaluation: { report: 'reports/synthetic.md', signed: true },
    },
  ],
  dropped: [],
};

it('[AC-B3-03t#9][BR-AI-16] 有候选的路由照旧预算（预占默认 5,000 mfen、取定单价版本）', async () => {
  const { built } = path(async () => FLASH);
  let plan: RunBudgetPlan | undefined;
  await built.admit(request, async (budgeted) => {
    plan = await budgeted.budget!.plan('synthetic-app');
    return accepted;
  });
  expect(plan).toEqual({
    blocked: false,
    budgetMfen: 100_000n,
    reserveMfen: 5_000n,
    priceVersion: 'v1',
  });
});

it('[AC-B3-03t#9][BR-AI-16] 路由没有候选（条目不在表里、全被剔除或读路由失败）时不预算，模型调用照旧按 route_unavailable 降级', async () => {
  const empty: ResolvedRoute = {
    mode: 'models',
    attempts: [],
    dropped: [{ id: 'flash-v2', reason: 'unknown_entry' }],
  };
  const routes: (() => Promise<ResolvedRoute>)[] = [
    async () => empty,
    async () => Promise.reject(new Error('synthetic route failure')),
  ];
  for (const route of routes) {
    const { built, gateway } = path(route, ['agent.daily_budget_fen']);
    const inner = { current: vi.fn(async () => ({ version: '1', system: 'synthetic' })) };
    const prompt = built.prompt(inner);
    let plan: RunBudgetPlan | undefined;
    await built.admit(request, async (budgeted) => {
      plan = await budgeted.budget!.plan('synthetic-app');
      return accepted;
    });
    expect(plan).toEqual(UNBUDGETED);
    const body = built.bind({ runId: 'synthetic-run' } as RunBodyInput, async () => {
      // Not the budget's prompt: the run goes the model path and its call finds no candidate.
      expect(await prompt.current('synthetic-app')).toEqual({ version: '1', system: 'synthetic' });
      const outcome = await built.model.complete(
        { system: 'synthetic', tools: [], messages: [] },
        {
          clock: { remainingMs: () => 1_000, charge: () => undefined },
          signal: new AbortController().signal,
        },
      );
      expect(outcome).toMatchObject({ kind: 'degraded', reason: 'route_unavailable' });
      return { kind: 'done', finishReason: 'stop' };
    });
    await body({} as RunContext);
    expect(gateway.invoke).not.toHaveBeenCalled();
    expect(await built.settleFields('synthetic-run')).toMatchObject({ spentMfen: 0n, calls: 0 });
  }
});
