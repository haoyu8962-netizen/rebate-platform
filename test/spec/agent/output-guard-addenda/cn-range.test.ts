import { expect, it } from 'vitest';
import { runGuard } from '../output-guard/kit.ts';
import { boundaryInputs } from './kit.ts';

it.each([
  ['大约十到二十元。', '大约见卡片。'],
  ['三至五块一斤。', '见卡片斤。'],
  ['十~二十元', '见卡片'],
  ['壹佰-贰佰元', '见卡片'],
  ['十到20元', '见卡片'],
  ['十 - 二十元', '见卡片'],
] as const)('[AC-B3-06f#42] 区间 %s 的中文数字左端并入金额命中', async (input, expected) => {
  for (const deltas of [[input], Array.from(input)]) {
    const result = await runGuard(deltas);
    const context = JSON.stringify(deltas);
    expect(result.text, context).toBe(expected);
    expect(result.summary.filterHits, context).toEqual(['amount']);
  }
});

it('[AC-B3-06f#43] 第 60 字是中文数字左端或连接符时保留区间左端', async () => {
  for (const prefixLength of [58, 59]) {
    const prefix = '好'.repeat(prefixLength);
    for (const deltas of boundaryInputs(`${prefix}十到二十元`, 60)) {
      const result = await runGuard(deltas);
      const context = JSON.stringify(deltas);
      expect(result.text, context).toBe(`${prefix}见卡片`);
      expect(result.summary.filterHits, context).toEqual(['amount']);
    }
  }
});
