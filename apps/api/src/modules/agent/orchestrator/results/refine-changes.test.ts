// B3-05za · BR-AI-05 细则「追问改条件」: the spec and ceiling relaxed behind a result survive 换一批
// (a failed one too), 换平台 and 再便宜点 — committed with the chain only when its list is confirmed
// as written — and come back on the next condition change, never loosening a tightened ceiling;
// the page length travels with the chain; nothing of it reaches a tool argument or the effective
// chain. Synthetic only.
import { expect, it, vi } from 'vitest';
import type { RunBodyInput } from '../../http/index.ts';
import type { RedactedText } from '../../stream/admission/index.ts';
import type { RunContext, UnnumberedCard } from '../../stream/run/index.ts';
import { orchestratorLimitsDefaults } from '../core/factories.ts';
import type { OrchestratorTools, ToolContext, ToolOutcome } from '../core/ports.ts';
import type { IntentOutput, IntentRequest } from '../intents/index.ts';
import { createKeywordResults, createRefinement, createResultsTools } from './index.ts';
import { RELAXED_KEY } from './relaxed.ts';
import { conditionsOf, isModelChain } from './shared.ts';
import { createMemoryResultSetStore } from './store.ts';
import type { ResultSetStore, ResultsDeps, SearchConditions } from './types.ts';

const APP = 'synthetic-app';
const SESSION = 'synthetic-session';
const Q = '合成牛奶';

type Changes = Extract<IntentOutput, { agent_intent: 'refine' }>['conditions'];

function input(runId: string): RunBodyInput {
  return {
    caller: {
      appId: APP,
      traceId: 'synthetic-trace',
      deviceId: 'synthetic-device',
      deviceHash: 'synthetic-hash',
      ipKey: 'synthetic-ip-key',
      userId: null,
      phoneBound: false,
    },
    sessionId: SESSION,
    runId,
    userMessageId: 'synthetic-user-message',
    assistantMessageId: 'synthetic-assistant-message',
    text: '合成追问',
    redactedText: '合成追问' as RedactedText,
    limits: { memberDaily: 30, guestDaily: 5, guestIpDaily: 20, perMinute: 6, maxRounds: 20 },
  };
}

function request(runId: string): IntentRequest {
  return {
    text: '',
    input: input(runId),
    proceed: {
      kind: 'proceed',
      modelText: '合成追问',
      placeholders: Object.freeze({}),
      links: [],
      notices: [],
      untrustedInput: false,
      paramsRequested: false,
    },
  };
}

function list(id: string): UnnumberedCard {
  return {
    type: 'product_list',
    schema_version: 1,
    data: { result_set_id: id, items: [{ product_key: 'jd:synthetic' }] },
    fallback_text: '合成商品列表',
  };
}

/** A search answer; `spec` is the handler's effective spec (relaxation step 1 needs it). */
function answer(id: string | null, spec: string | null = null): ToolOutcome {
  const trace = { link_registrations: [], search_params: { spec, page: 1 } };
  return { kind: 'ok', modelView: { items: [] }, cards: id === null ? [] : [list(id)], trace };
}

/** `deferred`: the production wiring (B3-03r), a chain pending until its list's receipt. */
function harness(store: ResultSetStore = createMemoryResultSetStore(), deferred = false) {
  const keyword = createKeywordResults(store);
  const receipts = keyword.receipts(() => undefined);
  const replies: ToolOutcome[] = [];
  let sequence = 0;
  const execute = vi.fn<OrchestratorTools['execute']>(async () => {
    sequence += 1;
    return replies.shift() ?? answer(`synthetic-set-${sequence}`);
  });
  const inner: OrchestratorTools = {
    definitions: async () => [],
    execute,
    enabledSearchPlatforms: async () => ['jd', 'taobao'],
    searchKeyword: async () => ({ results: [], cards: [] }),
  };
  const deps: ResultsDeps = {
    store,
    texts: { text: async (_app, key) => `文案:${key}` },
    limits: orchestratorLimitsDefaults(),
    ...(deferred ? { chains: keyword } : {}),
  };
  const tools = createResultsTools(inner, deps);
  const refinement = createRefinement({ ...deps, tools });

  /** A model search_products call in its own run. */
  function search(args: Readonly<Record<string, unknown>>, runId: string) {
    const ctx: ToolContext = {
      subject: input(runId).caller,
      runId,
      sessionId: SESSION,
      signal: new AbortController().signal,
      placeholders: {},
    };
    return tools.execute({ id: `model-${runId}`, name: 'search_products', args }, ctx);
  }

  /** A later run's refine intent. */
  async function refine(conditions: Changes, runId: string) {
    const cards: UnnumberedCard[] = [];
    const ctx: RunContext = {
      runId,
      sessionId: SESSION,
      signal: new AbortController().signal,
      cardsDelivered: 0,
      text: () => undefined,
      card: async (card, delivered) => {
        cards.push(card);
        delivered?.(`c${cards.length}`);
      },
      suggestions: () => undefined,
      toolStatus: () => undefined,
    };
    await refinement.run({ agent_intent: 'refine', conditions }, request(runId), ctx);
    return cards;
  }

  /** The delivery receipt of result set `id`, its one product at `price` fen. */
  function deliver(id: string, price: number) {
    return receipts.recordDelivered(id, [
      {
        card_id: `c-${id}`,
        product_key: 'jd:synthetic',
        platform: 'jd',
        final_price_fen: price,
        card: list(id),
      },
    ]);
  }

  const args = () => execute.mock.calls.map(([call]) => call.args);
  return { store, execute, replies, search, refine, deliver, args };
}

/** A model search with spec and ceiling that only shows products once both are relaxed. */
async function relaxedTwice(h: ReturnType<typeof harness>, price = 30000) {
  h.replies.push(answer(null, '24盒'), answer(null), answer('synthetic-relaxed'));
  await h.search({ q: Q, spec: '24盒', price_max_fen: 20000 }, 'search-run');
  await h.deliver('synthetic-relaxed', price);
  expect(h.args()).toEqual([
    { q: Q, spec: '24盒', price_max_fen: 20000 },
    { q: Q, price_max_fen: 20000 },
    { q: Q },
  ]);
}

it('[AC-B3-05za#4][BR-AI-05][BR-AI-08] 放宽后换一批失败一次、再翻一页，改品牌仍恢复用户原规格和原上限', async () => {
  const h = harness();
  await relaxedTwice(h);
  h.replies.push({ kind: 'failed', modelView: { error: 'tool_failed' } });
  await h.refine({ next_batch: true }, 'failed-run');
  await h.refine({ next_batch: true }, 'next-run');
  await h.refine({ brand: '合成牌' }, 'brand-run');
  expect(h.args().slice(3)).toEqual([
    { q: Q, page: 2 },
    { q: Q, page: 3 },
    { q: Q, spec: '24盒', price_max_fen: 20000, brand: '合成牌', page: 1 },
  ]);
});

it('[AC-B3-05za#3][BR-AI-08][BR-PRICE-15] 放宽后再便宜点：用户原上限更低时改条件恢复原上限，保留降价排序', async () => {
  const h = harness();
  await relaxedTwice(h, 30000);
  await h.refine({ cheaper: true }, 'cheap-run');
  await h.refine({ brand: '合成牌' }, 'brand-run');
  expect(h.args().slice(3)).toEqual([
    { q: Q, price_max_fen: 29999, sort: 'final_price_asc', page: 1 },
    {
      q: Q,
      spec: '24盒',
      price_max_fen: 20000,
      sort: 'final_price_asc',
      brand: '合成牌',
      page: 1,
    },
  ]);
});

it('[AC-B3-05za#3][BR-AI-08][BR-PRICE-15] 只放宽规格后再便宜点：收紧值更低时改条件沿用收紧值', async () => {
  const h = harness();
  h.replies.push(answer(null, '24盒'), answer('synthetic-relaxed'));
  await h.search({ q: Q, spec: '24盒', price_max_fen: 50000 }, 'search-run');
  await h.deliver('synthetic-relaxed', 30000);
  await h.refine({ cheaper: true }, 'cheap-run');
  await h.refine({ category_hint: '饮品' }, 'hint-run');
  expect(h.args().slice(2)).toEqual([
    { q: Q, price_max_fen: 29999, sort: 'final_price_asc', page: 1 },
    {
      q: Q,
      spec: '24盒',
      price_max_fen: 29999,
      sort: 'final_price_asc',
      category_hint: '饮品',
      page: 1,
    },
  ]);
});

it('[AC-B3-05za#7][BR-AI-05] 放宽后只换平台恢复规格并保留页码，之后改排序带上新平台', async () => {
  const h = harness();
  h.replies.push(answer(null, '24盒'), answer('synthetic-relaxed'));
  await h.search({ q: Q, spec: '24盒', platforms: ['jd'], page: 2 }, 'search-run');
  await h.deliver('synthetic-relaxed', 30000);
  await h.refine({ platform: 'taobao' }, 'switch-run');
  await h.refine({ sort: 'sales_desc' }, 'sort-run');
  expect(h.args().slice(2)).toEqual([
    { q: Q, spec: '24盒', platforms: ['taobao'], page: 2 },
    { q: Q, spec: '24盒', platforms: ['taobao'], sort: 'sales_desc', page: 1 },
  ]);
});

it('[AC-B3-05za#4][BR-AI-05] 链端口没有 currentSearch 的旧存储：放宽后改条件按实际条件，不报错', async () => {
  const memory = createMemoryResultSetStore();
  const legacy: ResultSetStore = {
    save: (value) => memory.save(value),
    recordDelivered: (id, items) => memory.recordDelivered(id, items),
    latestWithProducts: (app, session) => memory.latestWithProducts(app, session),
    findDelivered: (app, session, card) => memory.findDelivered(app, session, card),
    takeOnce: (scope, slot) => memory.takeOnce(scope, slot),
    currentChain: (app, session) => memory.currentChain(app, session),
    appendChain: (app, session, chain) => memory.appendChain(app, session, chain),
  };
  const h = harness(legacy);
  await relaxedTwice(h);
  await h.refine({ brand: '合成牌' }, 'brand-run');
  expect(h.args().at(-1)).toEqual({ q: Q, brand: '合成牌', page: 1 });
});

it('[AC-B3-05za#5][BR-AI-02][BR-AI-05] 转发给工具的调用只有 id、名称与参数，不带服务端标记、链号或恢复依据', async () => {
  const h = harness();
  await relaxedTwice(h);
  await h.refine({ next_batch: true }, 'next-run');
  await h.refine({ q: '合成白牛奶' }, 'term-run');
  for (const [call] of h.execute.mock.calls) {
    expect(Object.getOwnPropertySymbols(call)).toEqual([]);
    expect(Object.keys(call).sort()).toEqual(['args', 'id', 'name']);
    for (const key of ['chain_id', 'relaxed', RELAXED_KEY]) {
      expect(Object.keys(call.args as object)).not.toContain(key);
    }
  }
});

it('[AC-B3-05za#1][BR-AI-05][BR-AI-06] 服务端起的链上改检索词改走模型链；只改排序仍留在原链', async () => {
  const store = createMemoryResultSetStore();
  const h = harness(store);
  const server = 'synthetic-server-chain';
  const conditions: SearchConditions = { q: Q, page: 2, chain_id: server };
  await store.appendChain(APP, SESSION, { chainId: server, status: 'has_products', conditions });
  await h.refine({ sort: 'rebate_desc' }, 'sort-run');
  expect((await store.currentChain(APP, SESSION))?.chainId).toBe(server);
  await h.refine({ q: '合成白牛奶' }, 'term-run');
  const moved = await store.currentChain(APP, SESSION);
  expect(moved?.chainId).not.toBe(server);
  expect(isModelChain(moved?.chainId ?? '')).toBe(true);
  expect(h.args()).toEqual([
    { q: Q, sort: 'rebate_desc', page: 1 },
    { q: '合成白牛奶', sort: 'rebate_desc', page: 1 },
  ]);
});

it('[AC-B3-05za#1][BR-AI-05] 给出与当前相同的条件不算改条件，页码不回第 1 页', async () => {
  const h = harness();
  await h.search({ q: Q, sort: 'sales_desc', page: 3 }, 'search-run');
  await h.refine({ q: Q, sort: 'sales_desc' }, 'same-run');
  expect(h.args().at(-1)).toEqual({ q: Q, sort: 'sales_desc', page: 3 });
});

it.each([0, 9, 1.5, null, '2'])(
  '[AC-B3-05za#8][BR-AI-05] 结果链只记合法页长：limit %j 不进条件',
  (limit) => {
    expect(conditionsOf({ q: Q, limit }, 'synthetic-chain')).toEqual({
      q: Q,
      chain_id: 'synthetic-chain',
    });
  },
);

it('[AC-B3-05za#8][BR-AI-05] 合法页长随条件保存，换一批沿用', async () => {
  expect(conditionsOf({ q: Q, limit: 2 }, 'synthetic-chain')).toEqual({
    q: Q,
    limit: 2,
    chain_id: 'synthetic-chain',
  });
  const h = harness();
  await h.search({ q: Q, limit: 2 }, 'search-run');
  await h.refine({ next_batch: true }, 'next-run');
  expect(h.args().at(-1)).toEqual({ q: Q, limit: 2, page: 2 });
});

it('[AC-B3-05za#3][BR-AI-08][BR-PRICE-15] 放宽后再便宜点收紧到比用户原上限更低：改条件只恢复规格，不放大收紧值', async () => {
  const h = harness();
  await relaxedTwice(h, 15000);
  await h.refine({ cheaper: true }, 'cheap-run');
  await h.refine({ brand: '合成牌' }, 'brand-run');
  expect(h.args().slice(3)).toEqual([
    { q: Q, price_max_fen: 14999, sort: 'final_price_asc', page: 1 },
    {
      q: Q,
      spec: '24盒',
      price_max_fen: 14999,
      sort: 'final_price_asc',
      brand: '合成牌',
      page: 1,
    },
  ]);
});

it('[AC-B3-05za#3][BR-AI-08] 只给新上限后立即恢复规格，之后不再恢复原上限', async () => {
  const h = harness();
  await relaxedTwice(h);
  await h.refine({ price_max_fen: 40000 }, 'price-run');
  await h.refine({ sort: 'sales_desc' }, 'sort-run');
  expect(h.args().slice(3)).toEqual([
    { q: Q, spec: '24盒', price_max_fen: 40000, page: 1 },
    { q: Q, spec: '24盒', price_max_fen: 40000, sort: 'sales_desc', page: 1 },
  ]);
});

it('[AC-B3-05za#4][BR-AI-05] 只给下限且高于原上限时不恢复会自相矛盾的原上限', async () => {
  const h = harness();
  await relaxedTwice(h);
  await h.refine({ price_min_fen: 25000 }, 'floor-run');
  await h.refine({ sort: 'sales_desc' }, 'sort-run');
  expect(h.args().slice(3)).toEqual([
    { q: Q, spec: '24盒', price_min_fen: 25000, page: 1 },
    { q: Q, spec: '24盒', price_min_fen: 25000, sort: 'sales_desc', page: 1 },
  ]);
});

it('[AC-B3-05za#4][BR-AI-05] 同时改下限和排序也按新下限判断原上限能否恢复', async () => {
  const h = harness();
  await relaxedTwice(h);
  await h.refine({ price_min_fen: 25000, sort: 'sales_desc' }, 'sort-floor-run');
  expect(h.args().slice(3)).toEqual([
    { q: Q, spec: '24盒', price_min_fen: 25000, sort: 'sales_desc', page: 1 },
  ]);
});

it('[AC-B3-05za#4][BR-AI-05] 改条件后的新一轮不再带旧的放宽依据：再改别的条件按新一轮实际条件', async () => {
  const h = harness();
  await relaxedTwice(h);
  await h.refine({ brand: '合成牌' }, 'brand-run');
  await h.refine({ sort: 'sales_desc' }, 'sort-run');
  const restored = { q: Q, spec: '24盒', price_max_fen: 20000, brand: '合成牌' };
  expect(h.args().slice(3)).toEqual([
    { ...restored, page: 1 },
    { ...restored, sort: 'sales_desc', page: 1 },
  ]);
});

it('[AC-B3-05za#4][BR-AI-05] 生产装配（列表写出回执后才切链）：取消未写出的一批不丢旧依据，写出后才随新链提交', async () => {
  const store = createMemoryResultSetStore();
  const h = harness(store, true);
  await relaxedTwice(h);
  const relaxed = { spec: '24盒', price_max_fen: 20000 };
  expect(await store.currentSearch(APP, SESSION)).toMatchObject({ relaxed });
  // 换一批 shows a list that is never written (the user stopped the run): no receipt, no switch.
  h.replies.push(answer('synthetic-unwritten'));
  await h.refine({ next_batch: true }, 'stopped-run');
  expect((await store.currentSearch(APP, SESSION))?.conditions).toEqual({
    q: Q,
    chain_id: expect.any(String),
  });
  h.replies.push(answer('synthetic-written'));
  await h.refine({ next_batch: true }, 'next-run');
  await h.deliver('synthetic-written', 30000);
  expect(await store.currentSearch(APP, SESSION)).toMatchObject({
    conditions: { q: Q, page: 2 },
    relaxed,
  });
  await h.refine({ brand: '合成牌' }, 'brand-run');
  expect(h.args().slice(3)).toEqual([
    { q: Q, page: 2 },
    { q: Q, page: 2 },
    { q: Q, spec: '24盒', price_max_fen: 20000, brand: '合成牌', page: 1 },
  ]);
});

it('[AC-B3-05za#5][BR-AI-05] 链与结果集的生效条件不带放宽依据：currentChain 与条件对象都不含它，只有 currentSearch / 结果集旁带', async () => {
  const store = createMemoryResultSetStore();
  const h = harness(store);
  await relaxedTwice(h);
  const chain = await store.currentChain(APP, SESSION);
  expect(chain).toEqual({
    chainId: expect.any(String),
    status: 'has_products',
    conditions: { q: Q, chain_id: chain?.chainId },
  });
  expect(await store.currentSearch(APP, SESSION)).toEqual({
    ...chain,
    relaxed: { spec: '24盒', price_max_fen: 20000 },
  });
  const latest = await store.latestWithProducts(APP, SESSION);
  expect(latest?.conditions).toEqual({ q: Q, chain_id: chain?.chainId });
  expect(latest?.relaxed).toEqual({ spec: '24盒', price_max_fen: 20000 });
});

it('[AC-B3-05za#4][BR-AI-05] 内存存储只留合法的规格与上限，没有条件的链不留，按 app 与会话隔离', async () => {
  const store = createMemoryResultSetStore();
  const conditions: SearchConditions = { q: Q, chain_id: 'synthetic-chain' };
  const relaxed = { spec: '24盒', price_max_fen: 20000, q: '别的', page: 2 };
  await store.appendChain(APP, SESSION, {
    chainId: 'synthetic-chain',
    status: 'has_products',
    conditions,
    relaxed: relaxed as unknown as { spec: string },
  });
  expect((await store.currentSearch(APP, SESSION))?.relaxed).toEqual({
    spec: '24盒',
    price_max_fen: 20000,
  });
  expect(await store.currentSearch(APP, 'other-session')).toBeNull();
  expect(await store.currentSearch('other-app', SESSION)).toBeNull();
  await store.appendChain(APP, SESSION, {
    chainId: 'synthetic-chain',
    status: 'has_products',
    conditions,
    relaxed: { spec: '', price_max_fen: 0 },
  });
  expect(await store.currentSearch(APP, SESSION)).not.toHaveProperty('relaxed');
  await store.appendChain(APP, SESSION, {
    chainId: 'synthetic-chain',
    status: 'searching',
    conditions: null,
    relaxed: { spec: '24盒' },
  });
  expect(await store.currentSearch(APP, SESSION)).not.toHaveProperty('relaxed');
  await store.save({
    id: 'synthetic-set',
    appId: APP,
    sessionId: SESSION,
    runId: 'synthetic-run',
    conditions,
    relaxed: { price_max_fen: 1.5, spec: '24盒' },
  });
  await store.recordDelivered('synthetic-set', [
    {
      card_id: 'c1',
      product_key: 'jd:synthetic',
      platform: 'jd',
      final_price_fen: 100,
      card: list('synthetic-set'),
    },
  ]);
  expect((await store.latestWithProducts(APP, SESSION))?.relaxed).toEqual({ spec: '24盒' });
  expect(await store.latestWithProducts(APP, 'other-session')).toBeNull();
});
