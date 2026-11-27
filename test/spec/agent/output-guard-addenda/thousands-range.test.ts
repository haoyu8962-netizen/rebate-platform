import { expect, it } from 'vitest';
import { runGuard } from '../output-guard/kit.ts';
import { boundaryInputs } from './kit.ts';

it.each([
  ['约1,000-2,000元', '约见卡片'],
  ['约1,000 - 2,000元', '约见卡片'],
  ['1,000~2,000元', '见卡片'],
  ['约1,000 - 2,000\n元', '约见卡片'],
  ['约1,000-2,000\n元', '约见卡片'],
  ['1,299\n元', '见卡片'],
  ['好'.repeat(54) + '1,000-2,000元', '好'.repeat(54) + '见卡片'],
  ['好'.repeat(58) + '1,000-2,000元', '好'.repeat(58) + '见卡片'],
] as const)('[AC-B3-06e#4] 连同千分位和区间两端一起替换 %j', async (input, expected) => {
  const newline = input.indexOf('\n');
  for (const deltas of boundaryInputs(input, newline === -1 ? 60 : newline)) {
    const result = await runGuard(deltas);
    expect(result.text, JSON.stringify(deltas)).toBe(expected);
    expect(result.summary.filterHits).toEqual(['amount']);
  }
});
