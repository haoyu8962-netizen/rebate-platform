import { expect, it } from 'vitest';
import { candidate, fixture, keys } from '../tools-search/kit.ts';

const args = { q: '合成商品', sort: 'sales_desc' };

it('[AC-B3-04l#1][BR-AI-09] 目录只返回名次，销量全部未知时不把最便宜的候选移到第一位', async () => {
  const h = fixture([
    { ...candidate('tb:synthetic-first', 8900), sales: null },
    { ...candidate('tb:synthetic-next', 2900), sales: null },
  ]);
  const result = await h.run({ ...args, platforms: ['taobao'] });
  expect(h.searchProducts).toHaveBeenCalledTimes(1);
  expect(h.searchProducts.mock.calls[0]?.[0].sort).toBe('sales_desc');
  expect(keys(result)).toEqual(['tb:synthetic-first', 'tb:synthetic-next']);
});

it('[AC-B3-04l#2][BR-AI-09] 保留复筛前各平台原始名次，同名次按到手价和商品编号交错合并', async () => {
  const h = fixture([
    { ...candidate('tb:synthetic-expensive', 9900), sales: null },
    { ...candidate('tb:synthetic-cheap', 900), sales: null },
    { ...candidate('jd:synthetic-top', 6000, 'jd'), sales: null },
    { ...candidate('jd:synthetic-low', 900, 'jd'), sales: null },
    { ...candidate('pdd:synthetic-top', 7400, 'pdd'), sales: null },
  ]);
  expect(keys(await h.run({ ...args, price_max_fen: 8000 }))).toEqual([
    'jd:synthetic-top',
    'pdd:synthetic-top',
    'jd:synthetic-low',
    'tb:synthetic-cheap',
  ]);
});

it('[AC-B3-04l#3][BR-AI-09] 实际销量优先于未知，同销量按价决胜，零销量不当作缺失', async () => {
  const h = fixture([
    { ...candidate('tb:synthetic-unknown', 500), sales: null },
    { ...candidate('tb:synthetic-missing', 100), sales: null },
    { ...candidate('jd:synthetic-known', 7000, 'jd'), sales: 8 },
    { ...candidate('jd:synthetic-cheaper', 4000, 'jd'), sales: 8 },
    { ...candidate('pdd:synthetic-zero', 2000, 'pdd'), sales: 0 },
    { ...candidate('pdd:synthetic-top', 9900, 'pdd'), sales: 12 },
  ]);
  expect(keys(await h.run(args))).toEqual([
    'pdd:synthetic-top',
    'jd:synthetic-cheaper',
    'jd:synthetic-known',
    'pdd:synthetic-zero',
    'tb:synthetic-unknown',
    'tb:synthetic-missing',
  ]);
});
