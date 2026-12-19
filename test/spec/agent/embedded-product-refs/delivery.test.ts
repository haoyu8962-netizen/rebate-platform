import type { DB } from '@couli/db';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
} from 'kysely';
import { expect, it } from 'vitest';
import { shiftCardReferences } from '../../../../apps/api/src/modules/agent/orchestrator/results/references.ts';
import { createAgentStreamAssembly } from '../../../../apps/api/src/modules/agent/stream/mount/index.ts';
import { bridge } from '../../../../packages/contracts-ts/src/index.ts';
import { harness, notice, toolCall } from '../orchestrator-card-refs/kit.ts';
import { Logs, ManualTime } from '../stream-mount/kit.ts';
import { fixture as quoteFixture, productKey } from '../tools-quote/kit.ts';
import { candidate, fixture as searchFixture } from '../tools-search/kit.ts';

// Production assembly owns the reference ports, registry, model view and receipt store.
// Synthetic catalog, disconnected database and model recordings stop at the business boundaries.
function fixture() {
  const db = new Kysely<DB>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new DummyDriver(),
      createIntrospector: (handle) => new PostgresIntrospector(handle),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  const time = new ManualTime();
  const search = searchFixture([
    candidate(productKey, 1000, 'jd'),
    candidate('jd:synthetic-b', 2000, 'jd'),
  ]);
  search.settings.set('agent.tools.search_products.enabled', true);
  search.settings.set('agent.tools.get_rebate_quote.enabled', true);
  const { readProduct } = quoteFixture();
  const { config, clock } = search.deps;
  const assembly = createAgentStreamAssembly({
    db,
    config,
    clock,
    scheduler: time.scheduler,
    logger: new Logs().logger,
    texts: { text: async (_appId, key) => key, toolDisplay: async () => '合成工具状态' },
    routes: { configured: async () => [], contract: () => bridge.routes },
    ports: {
      readProduct,
      cards: search.cardEntry,
      search: {
        platforms: ['jd'],
        searchProducts: search.searchProducts,
        prohibited: search.prohibited,
        categoryAllowed: search.categoryAllowed,
      },
      parsing: {
        config,
        clock,
        catalog: { listPlatforms: async () => [], resolveProductKey: async (key) => key },
        cards: {
          assemble: async () => {
            throw new Error('unexpected parse');
          },
        },
        getGovernedAdapter: () => {
          throw new Error('unexpected adapter');
        },
        linkPatterns: { version: 'synthetic', rules: [] },
      },
    },
  });
  return { db, assembly, readProduct };
}

function productIds(views: unknown[], frame: string) {
  const last = views.at(-1) as { products: Record<string, unknown>[] };
  expect(JSON.stringify(last)).not.toContain(JSON.stringify(frame));
  expect(JSON.stringify(last)).not.toMatch(/@card-ref:|product_key|price_fen|rebate_fen/u);
  for (const product of last.products) {
    expect(Object.keys(product).sort()).toEqual(['benefit_tags', 'card_id', 'platform', 'title']);
  }
  return last.products.map((product) => product['card_id']);
}

it.each([false, true])(
  '[AC-B3-05x#1][BR-AI-05] 商品列表逐件对应真实下发编号，前面有提示卡=%s',
  async (prepend) => {
    const { db, assembly } = fixture();
    try {
      const r = harness([{ calls: [toolCall('synthetic-list')] }, {}], prepend ? [14, 41] : [41]);
      const { tools, results } = assembly;
      const outcome = await r.run({
        results,
        tools: {
          ...tools,
          async execute(call, ctx) {
            const result = await tools.execute(call, ctx);
            if (!prepend || result.kind !== 'ok') return result;
            return {
              ...result,
              cards: [notice(), ...result.cards],
              modelView: shiftCardReferences(result.modelView, ctx, 1),
            };
          },
        },
      });
      expect(outcome.ending).toBe('stop');
      if (prepend) expect(r.cards()[0]?.data['card_id']).toBe('c14');
      expect(r.cards().at(-1)?.data).toMatchObject({
        card_id: 'c41',
        data: {
          items: [
            { card_id: 'c42', product_key: productKey },
            { card_id: 'c43', product_key: 'jd:synthetic-b' },
          ],
        },
      });
      const find = (id: string) =>
        results.findDelivered('synthetic-app', r.stream.start.ticket.sessionId, id);
      expect(await find('c41')).toBeNull();
      expect((await find('c42'))?.product_key).toBe(productKey);
      expect((await find('c43'))?.product_key).toBe('jd:synthetic-b');
      expect(productIds(r.views(1), 'c41')).toEqual(['c42', 'c43']);
    } finally {
      await db.destroy();
    }
  },
);

it.each([{ ref_ordinal: 1 }, { card_id: 'c42' }])(
  '[AC-B3-05x#2][BR-AI-05] 已下发商品按序号或编号报价，模型可再次引用对应商品 %j',
  async (ref) => {
    const {
      db,
      assembly: { tools, results },
      readProduct,
    } = fixture();
    try {
      const r = harness(
        [
          { calls: [toolCall('synthetic-list')] },
          { calls: [toolCall('synthetic-quote', ref, 'get_rebate_quote')] },
          {},
        ],
        [41, 60],
      );
      expect((await r.run({ tools, results })).ending).toBe('stop');
      expect(readProduct).toHaveBeenCalledExactlyOnceWith(productKey, expect.anything());
      expect(r.cards().at(-1)?.data).toMatchObject({
        card_id: 'c60',
        data: { product: { card_id: 'c61' } },
      });
      const find = (id: string) =>
        results.findDelivered('synthetic-app', r.stream.start.ticket.sessionId, id);
      expect(await find('c60')).toBeNull();
      expect((await find('c61'))?.product_key).toBe(productKey);
      expect(productIds(r.views(2), 'c60')).toEqual(['c61']);
    } finally {
      await db.destroy();
    }
  },
);
