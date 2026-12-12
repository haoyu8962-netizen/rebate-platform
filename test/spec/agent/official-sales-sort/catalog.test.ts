// B3-04m: real catalog and adapter, with the recorded-shape in-memory transport from B1-04zx.
// API 64759 sort: total_sales is item sales. tk_total_sales is promotional volume.
import { expect, it } from 'vitest';
import { createUnionSearchUpstream } from '../../../../apps/api/src/modules/catalog/infra/search-wiring.ts';
import { platformRow } from '../../catalog/hot-rank-upstream/kit.ts';
import { memoryRedis } from '../../catalog/search-fallback-channel/kit.ts';
import {
  ADZONE,
  KEYWORD,
  businessFields,
  ctx,
  rowsFrom,
  searchBody,
  searchRequests,
  setup,
} from '../../union/taobao-official-search/official-harness.ts';

function fixture(source: 'official' | 'official_first', remember = true) {
  const h = setup({
    searchSource: source,
    withDataoke: source === 'official_first',
    page: (n) => searchBody(rowsFrom((n - 1) * 20 + 1, n === 1 ? 20 : 1), 21),
  });
  const catalog = createUnionSearchUpstream({
    union: { adapter: () => h.adapter },
    catalog: { listPlatforms: async () => [platformRow('taobao', 'tb')] },
    config: { configValue: async () => null },
    clock: h.clock,
    ledger: remember ? memoryRedis().redis : null,
  });
  return {
    get: (sort: 'relevance' | 'sales_desc', pageNo: number) =>
      catalog.search({
        appId: ctx.appId,
        platform: 'taobao',
        keyword: KEYWORD,
        pageNo,
        pageSize: 8,
        sort,
        promotionSlot: '',
      }),
    sent: () => searchRequests(h).map(businessFields),
    fallback: h.dataokeTransport,
  };
}

function params(page: number) {
  return { q: KEYWORD, page_no: String(page), page_size: '20', adzone_id: ADZONE };
}

it.each(['official', 'official_first'] as const)(
  '[AC-B3-04m#1][BR-AI-09][BR-PRICE-01][BR-PRICE-11] %s 销量降序发商品销量排序，翻页续传，相关性不带排序',
  async (source) => {
    const f = fixture(source);
    const first = await f.get('sales_desc', 1);
    const last = await f.get('sales_desc', 2);
    await f.get('relevance', 1);
    expect(first.items).toHaveLength(20);
    expect(last.items).toHaveLength(1);
    expect(last.hasMore).toBe(false);
    expect(f.fallback).not.toHaveBeenCalled();
    expect(f.sent()).toEqual([
      { ...params(1), sort: 'total_sales_des' },
      { ...params(2), sort: 'total_sales_des' },
      params(1),
    ]);
  },
);

it.each([true, false])(
  '[AC-B3-04m#2][BR-AI-09] 只有相关性游标或没有游标时，重走前页也必须按销量降序，游标账本 %s',
  async (remember) => {
    const f = fixture('official', remember);
    await f.get('relevance', 1);
    const last = await f.get('sales_desc', 2);
    expect(last.items).toHaveLength(1);
    expect(f.sent()).toEqual([
      params(1),
      { ...params(1), sort: 'total_sales_des' },
      { ...params(2), sort: 'total_sales_des' },
    ]);
  },
);
