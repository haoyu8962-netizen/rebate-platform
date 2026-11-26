import { expect, it } from 'vitest';
import { filterSegment } from '../../../../apps/api/src/modules/agent/guard/index.ts';
import { runGuard } from '../output-guard/kit.ts';
import {
  barePriceCases,
  boundaryInputs,
  finalPriceWithColonCases,
  priceNonMatches,
} from './kit.ts';

it.each(barePriceCases)(
  '[AC-B3-06d#1] 无单位价格 %j 替换数字并保留触发词与冒号',
  (input, expected) => {
    expect(filterSegment(input)).toEqual({ text: expected, hits: ['amount'] });
  },
);

it.each(finalPriceWithColonCases)('[AC-B3-06d#1] %j 带冒号也算金额', (input) => {
  const result = filterSegment(input);
  expect(result.hits).toEqual(['amount']);
  expect(result.text).not.toMatch(/[0-9０-９]/u);
  expect(result.text).toContain('见卡片');
});

it('[AC-B3-06d#2] 只处理紧跟触发词的数字，普通数字与隔行数字原样下发', () => {
  expect(filterSegment('券后 29.9')).toEqual({ text: '券后见卡片', hits: ['amount'] });
  for (const input of priceNonMatches) {
    expect(filterSegment(input), JSON.stringify(input)).toEqual({ text: input, hits: [] });
  }
  expect(filterSegment('到手 29')).toEqual({ text: '见卡片', hits: ['amount'] });
});

it.each([
  [59, '券后 29.9', '券后见卡片'],
  [58, '原价：199', '原价：见卡片'],
  [60, '现价 99', '现价见卡片'],
] as const)(
  '[AC-B3-06d#3] %i 个前缀字符后的 %s 在第 60 字边界仍能识别',
  async (prefixLength, price, expected) => {
    const prefix = '好'.repeat(prefixLength);
    for (const deltas of boundaryInputs(prefix + price, 60)) {
      const result = await runGuard(deltas);
      expect(result.text).toBe(prefix + expected);
      expect(result.summary.filterHits).toEqual(['amount']);
    }
  },
);
