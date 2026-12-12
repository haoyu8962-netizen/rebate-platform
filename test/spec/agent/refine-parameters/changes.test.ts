import { expect, it } from 'vitest';
import { parseIntentOutput } from '../../../../apps/api/src/modules/agent/orchestrator/intents/index.ts';
import { createMemoryResultSetStore } from '../../../../apps/api/src/modules/agent/orchestrator/results/index.ts';
import { createToolRegistry } from '../../../../apps/api/src/modules/agent/tools/registry/index.ts';
import { createSearchProductsHandler } from '../../../../apps/api/src/modules/agent/tools/search/index.ts';
import { candidate, fixture as searchFixture } from '../tools-search/kit.ts';
import {
  chainKit,
  noticeKeys,
  delivered,
  expectChainPort,
  outcome,
  product,
} from '../orchestrator-results-chain/kit.ts';

const original = {
  q: '合成耳机',
  platforms: ['jd'],
  page: 3,
  sort: 'sales_desc',
  price_min_fen: 5000,
  price_max_fen: 20000,
  brand: '原品牌',
  category_hint: '无线',
  exclude_keywords: ['翻新'],
  benefits: ['coupon'],
} as const;
function parse(conditions: unknown) {
  return parseIntentOutput(JSON.stringify({ agent_intent: 'refine', conditions }));
}
// 工具约定省略与空数组均表示取消筛选。不可接受 null、未知字段或非空旧条件。
function normalized(args: unknown) {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return args;
  return Object.fromEntries(
    Object.entries(args).filter(
      ([k, v]) =>
        !((k === 'benefits' || k === 'exclude_keywords') && Array.isArray(v) && v.length === 0),
    ),
  );
}
function accepted(conditions: unknown) {
  const parsed = parse(conditions);
  expect(parsed).toMatchObject({ kind: 'intent', value: { agent_intent: 'refine' } });
  if (parsed?.kind !== 'intent' || parsed.value.agent_intent !== 'refine')
    throw new Error('合法的改条件意图未被接受');
  return parsed.value.conditions;
}
async function started() {
  const store = createMemoryResultSetStore();
  expectChainPort(store);
  const h = chainKit(store);
  h.replies.push(outcome([product('jd:synthetic-earphone', 13900)], 'initial-list', null, 3));
  await h.call(original);
  await store.recordDelivered('initial-list', [
    delivered('c18', product('jd:synthetic-earphone', 13900)),
  ]);
  const chain = () => store.currentChain(h.ctx.subject.appId, h.ctx.sessionId);
  const id = (await chain())?.chainId;
  expect(id).toBeTruthy();
  h.execute.mockClear();
  return { h, store, chain, id };
}

it('[AC-B3-05za#1][BR-AI-05][BR-AI-09] 把检索词改成白色耳机只覆盖本次条件，回第 1 页，下一批沿用原排序和预算', async () => {
  const { h, chain, id } = await started();
  h.replies.push(outcome([product()], 'white-list', null, 1));
  await h.refine(accepted({ q: '合成白色耳机' }), 'white');
  const next = { ...original, q: '合成白色耳机', page: 1 };
  expect(h.execute.mock.calls.map(([call]) => call.args)).toEqual([next]);
  expect((await chain())?.chainId).toBe(id);
  await h.refine({ next_batch: true }, 'another');
  expect(h.execute.mock.calls.map(([call]) => call.args)).toEqual([next, { ...next, page: 2 }]);
});

it('[AC-B3-05za#2][BR-AI-05][BR-AI-17][BR-AI-24] 多项覆盖不捎带平台旧值或已取消的券条件，后续只改排序保留新条件', async () => {
  const { h } = await started();
  const change = {
    q: '合成头戴耳机',
    brand: '新品牌',
    category_hint: '降噪',
    exclude_keywords: ['儿童', '二手'],
    platforms: ['taobao', 'pdd'],
    benefits: [],
    price_max_fen: 18000,
  };
  await h.refine(accepted(change), 'narrow');
  const next = { ...original, ...change, page: 1 };
  expect(h.execute.mock.calls.map(([c]) => normalized(c.args))).toEqual([normalized(next)]);
  await h.refine(accepted({ sort: 'final_price_asc' }), 'sort');
  expect(h.execute.mock.calls.map(([c]) => normalized(c.args))).toEqual([
    normalized(next),
    normalized({ ...next, sort: 'final_price_asc' }),
  ]);
});

it('[AC-B3-05za#3][BR-AI-05][BR-AI-08] 降价后另改品牌不丢服务端收紧的上限，明确改价才覆盖它', async () => {
  const { h } = await started();
  await h.refine({ cheaper: true }, 'cheaper');
  const tight = { ...original, page: 1, sort: 'final_price_asc', price_max_fen: 13899 };
  expect(h.execute.mock.calls[0]?.[0].args).toEqual(tight);
  await h.refine(accepted({ brand: '别的品牌' }), 'brand');
  expect(h.execute.mock.calls[1]?.[0].args).toEqual({ ...tight, brand: '别的品牌' });
  await h.refine(accepted({ price_max_fen: 16000, exclude_keywords: [] }), 'ceiling');
  expect(normalized(h.execute.mock.calls[2]?.[0].args)).toEqual(
    normalized({ ...tight, brand: '别的品牌', price_max_fen: 16000, exclude_keywords: [] }),
  );
});

it('[AC-B3-05za#4][BR-AI-05][BR-AI-08] 放宽后的翻页按实际条件，另改排序恢复用户原规格和原上限', async () => {
  const store = createMemoryResultSetStore();
  const a = chainKit(store);
  const requested = { ...original, spec: '两只装' };
  a.replies.push(
    outcome([], 'miss-spec', '两只装', 3),
    outcome([], 'miss-limit', null, 3),
    outcome([product()], 'relaxed', null, 3),
  );
  await a.call(requested);
  expect(a.execute).toHaveBeenCalledTimes(3);
  await store.recordDelivered('relaxed', [delivered('c9')]);
  const b = chainKit(store);
  b.replies.push(outcome([product()], 'next-relaxed', null, 4));
  await b.refine({ next_batch: true }, 'page');
  const effective = { ...original, page: 4, price_max_fen: undefined };
  expect(b.execute.mock.calls[0]?.[0].args).toEqual(effective);
  await store.recordDelivered('next-relaxed', [delivered('c11')]);
  const c = chainKit(store);
  await c.refine(accepted({ sort: 'rebate_desc' }), 'change-sort');
  expect(c.execute.mock.calls.map(([call]) => call.args)).toEqual([
    { ...requested, page: 1, sort: 'rebate_desc' },
  ]);
});

it('[AC-B3-05za#5][BR-AI-02][BR-AI-05] 只接受完整合法的改条件结构，不能指定服务端页码、任意字段或混用翻页指令', () => {
  for (const extra of [
    { page: 4 },
    { chain_id: 'bad' },
    { user_id: 'bad' },
    { color: 'white' },
    { platform: 'jd', platforms: ['taobao'] },
    { platforms: [] },
    { platforms: ['jd', 'jd'] },
    { platforms: ['invented'] },
    { sort: 'commission_desc' },
    { brand: '' },
    { q: '' },
    { q: '字'.repeat(101) },
    { category_hint: '字'.repeat(101) },
    { spec: '字'.repeat(51) },
    { benefits: ['coupon', 'coupon'] },
    { benefits: ['free_shipping'] },
    { exclude_keywords: [0] },
    { exclude_keywords: [''] },
    { exclude_keywords: ['甲', '乙', '丙', '丁', '戊', '己'] },
    { exclude_keywords: ['字'.repeat(21)] },
    { next_batch: true },
    { cheaper: true },
    { limit: 0 },
  ])
    expect(parse({ spec: '两只装', ...extra })).toBeNull();
  expect(parse({ platform: 'jd', spec: '两只装', limit: 2, benefits: ['coupon'] })?.kind).toBe(
    'intent',
  );
});

it('[AC-B3-05za#6][BR-AI-05][BR-AI-17] 改成淘礼金只给专属提示，不能当普通搜索或放宽到无条件', async () => {
  const { h } = await started();
  const search = searchFixture([
    candidate('synthetic-coupon', 1000, 'taobao', { price_fen: 1100n, coupon_fen: 100n }),
  ]);
  search.settings.set('tlj.enabled', false);
  const registry = createToolRegistry({
    handlers: [createSearchProductsHandler(search.deps)],
    switches: { get: async () => true },
  });
  h.execute.mockImplementation((call, ctx) => registry.execute(call, ctx));
  const output = await h.refine(accepted({ benefits: ['taolijin'] }), 'tlj');
  expect(h.execute).toHaveBeenCalledTimes(1);
  expect(search.searchProducts).not.toHaveBeenCalled();
  expect(noticeKeys(output.cards)).toEqual([
    'agent.notice.tlj_none',
    'agent.notice.tlj_taobao_only',
  ]);
});

it('[AC-B3-05za#7][BR-AI-05][BR-AI-08] 单个平台与新规格同改，规格临时放宽后，下一次改品牌恢复用户指定的规格', async () => {
  const { h, store } = await started();
  h.replies.push(
    outcome([], 'miss-on-refine', '两只装', 1),
    outcome([{ ...product('tb:both'), platform: 'taobao' }], 'relaxed-refine', null, 1),
  );
  await h.refine(accepted({ platform: 'taobao', spec: '两只装' }), 'narrow');
  const narrow = { ...original, platforms: ['taobao'], page: 1 };
  expect(h.execute.mock.calls.map(([c]) => c.args)).toEqual([
    { ...narrow, spec: '两只装' },
    narrow,
  ]);
  await store.recordDelivered('relaxed-refine', [
    delivered('c15', { ...product('tb:both'), platform: 'taobao' }),
  ]);
  const later = chainKit(store);
  await later.refine(accepted({ brand: '新品牌' }), 'other-brand');
  expect(later.execute.mock.calls.map(([c]) => c.args)).toEqual([
    { ...narrow, spec: '两只装', brand: '新品牌' },
  ]);
});

it('[AC-B3-05za#8][BR-AI-05] 改每页张数后下一批仍使用相同页长，不跳过中间商品', async () => {
  const { h, store } = await started();
  h.replies.push(outcome([product()], 'two-items', null, 1));
  await h.refine(accepted({ limit: 2 }), 'two');
  const next = { ...original, limit: 2, page: 1 };
  expect(h.execute.mock.calls.map(([c]) => c.args)).toEqual([next]);
  await store.recordDelivered('two-items', [delivered('c20')]);
  const later = chainKit(store);
  await later.refine({ next_batch: true }, 'more');
  expect(later.execute.mock.calls.map(([c]) => c.args)).toEqual([{ ...next, page: 2 }]);
});
