// B3-05za · BR-AI-05 细则「追问改条件」: refine takes the search tool's own parameters with the
// tool's bounds (code points, as its JSON Schema counts), never null or a server field. Synthetic only.
import { expect, it } from 'vitest';
import { defaultPageSize } from '../../tools/search/schema.ts';
import { parseIntentOutput } from './parse.ts';

function refine(conditions: unknown) {
  return parseIntentOutput(JSON.stringify({ agent_intent: 'refine', conditions }));
}

it.each([0, -1, 1.5, defaultPageSize() + 1, null, '2', true])(
  '[AC-B3-05za#5][BR-AI-05] limit %j 不是 1 到每页上限的整数，整条改条件不收',
  (limit) => {
    expect(refine({ limit })).toBeNull();
    expect(refine({ brand: '合成牌', limit })).toBeNull();
  },
);

it.each([1, defaultPageSize()])('[AC-B3-05za#8][BR-AI-05] limit %i 在范围内照收', (limit) => {
  expect(refine({ limit })).toEqual({
    kind: 'intent',
    value: { agent_intent: 'refine', conditions: { limit } },
  });
});

it.each([
  'q',
  'platform',
  'platforms',
  'sort',
  'price_min_fen',
  'price_max_fen',
  'spec',
  'benefits',
  'brand',
  'category_hint',
  'exclude_keywords',
])('[AC-B3-05za#5][BR-AI-05] %s 为 null 不当作取消筛选，整条不收', (key) => {
  expect(refine({ [key]: null })).toBeNull();
  expect(refine({ spec: '两只装', [key]: null })).toBeNull();
});

it('[AC-B3-05za#2][BR-AI-05] 空的 benefits / exclude_keywords 表示取消，原样留在意图里', () => {
  const conditions = { q: '合成耳机', benefits: [], exclude_keywords: [] };
  expect(refine(conditions)).toEqual({
    kind: 'intent',
    value: { agent_intent: 'refine', conditions },
  });
});

it('[AC-B3-05za#5][BR-AI-05] 文本长度按码点计：100 个增补平面字符的检索词可收，101 个不收', () => {
  const wide = '𠀀';
  expect(refine({ q: wide.repeat(100) })?.kind).toBe('intent');
  expect(refine({ q: wide.repeat(101) })).toBeNull();
  expect(refine({ exclude_keywords: [wide.repeat(20)] })?.kind).toBe('intent');
  expect(refine({ exclude_keywords: [wide.repeat(21)] })).toBeNull();
});

it.each([
  { platforms: ['jd'], page: 1 },
  { platforms: ['jd'], chain_id: 'synthetic-chain' },
  { platforms: ['jd'], requested: { spec: '两只装' } },
  { platform: 'jd', platforms: ['jd'] },
  { exclude_keywords: ['甲', 1] },
  { benefits: ['coupon', 'taolijin', 'coupon'] },
])('[AC-B3-05za#5][BR-AI-02] 反例 %j：页码、链号、服务端字段与非法组合都不收', (conditions) => {
  expect(refine(conditions)).toBeNull();
});
