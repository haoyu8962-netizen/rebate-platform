import { expect, it } from 'vitest';
import { runGuard } from '../output-guard/kit.ts';
import { boundaryInputs } from './kit.ts';

it.each([
  ['只要29\u00a0\n块9包邮', '只要见卡片包邮'],
  ['只要29\u2002\n块9包邮', '只要见卡片包邮'],
  ['好'.repeat(54) + '100\u00a0-\u00a0200\u00a0元', '好'.repeat(54) + '见卡片'],
  ['好'.repeat(54) + '100 － 200 元', '好'.repeat(54) + '见卡片'],
  ['好'.repeat(55) + '100-　200元', '好'.repeat(55) + '见卡片'],
  ['好'.repeat(55) + '100-\t200元', '好'.repeat(55) + '见卡片'],
] as const)(
  '[AC-B3-06e#7] 按 NFKC 折叠后的空白和连接符保留待判金额 %j',
  async (input, expected) => {
    const newline = input.indexOf('\n');
    for (const deltas of boundaryInputs(input, newline === -1 ? 60 : newline)) {
      const result = await runGuard(deltas);
      expect(result.text, JSON.stringify(deltas)).toBe(expected);
      expect(result.summary.filterHits).toEqual(['amount']);
    }
  },
);
