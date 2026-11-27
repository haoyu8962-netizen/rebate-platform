import { expect, it } from 'vitest';
import { runGuard } from '../output-guard/kit.ts';
import { boundaryInputs } from './kit.ts';

async function expectContinuedAmount(input: string, expected: string) {
  for (const deltas of boundaryInputs(input, input.indexOf('\n'))) {
    const result = await runGuard(deltas);
    expect(result.text, JSON.stringify(deltas)).toBe(expected);
    expect(result.summary.filterHits).toEqual(['amount']);
  }
}

it.each([
  ['只要29\n\t块9包邮', '只要见卡片包邮'],
  ['只要29\n  块9包邮', '只要见卡片包邮'],
  ['只要29\n　块9包邮', '只要见卡片包邮'],
  ['只要29\r\n\t块9包邮', '只要见卡片包邮'],
  ['¥\n 29', '见卡片'],
  ['满100\n  减20', '见卡片'],
  ['只要29.\n\t9元', '只要见卡片'],
] as const)('[AC-B3-06e#5] 下一行有缩进时可补全金额 %j', expectContinuedAmount);

it.each([
  ['只要29 \n块9包邮', '只要见卡片包邮'],
  ['只要29　\n块9包邮', '只要见卡片包邮'],
  ['只要29\t\n\t块9包邮', '只要见卡片包邮'],
  ['只要29  \r\n  块9包邮', '只要见卡片包邮'],
  ['到手价 29  \n块9', '到手价见卡片'],
  ['¥ \n29', '见卡片'],
  ['满100 \n减20', '见卡片'],
  ['只要29. \n9元', '只要见卡片'],
] as const)('[AC-B3-06e#6] 数字后有行尾空白时仍可补全金额 %j', expectContinuedAmount);

it('[AC-B3-06e#10] 组不成金额时原样下发数字、换行和两侧空白', async () => {
  await expectContinuedAmount('只要29 \n块9包邮', '只要见卡片包邮');

  for (const input of [
    '共3 \n款颜色。',
    '共3  \n  款颜色。',
    '共3　\n款颜色。',
    '很省 \n3件装更划算',
    '支持退返  \n2024款',
    '价格： \n100',
    '好的  \n下一行',
    '很省\n\t3件装更划算',
    '支持退返\n  2024款',
    '价格：\n\t100',
    '共3\n  款颜色。',
  ]) {
    for (const deltas of boundaryInputs(input, input.indexOf('\n'))) {
      const result = await runGuard(deltas);
      expect(result.text, JSON.stringify(deltas)).toBe(input);
      expect(result.summary.filterHits).toEqual([]);
    }
  }
});
