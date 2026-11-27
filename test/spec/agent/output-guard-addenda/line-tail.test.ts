import { expect, it } from 'vitest';
import { cutText, runGuard } from '../output-guard/kit.ts';

async function expectCompleteAmounts(cases: readonly (readonly [string, string])[]) {
  for (const [input, expected] of cases) {
    const parts = [[input], Array.from(input), cutText(input, [input.indexOf('\n')])];
    for (const deltas of parts) {
      const result = await runGuard(deltas);
      expect(result.text, JSON.stringify(deltas)).toBe(expected);
      expect(result.text).not.toMatch(/[0-9０-９]/u);
      expect(result.summary.filterHits).toEqual(['amount']);
    }
  }
}

it('[AC-B3-06e#1] 行末已经完整的金额一起过滤，保留换行', async () => {
  await expectCompleteAmounts([
    ['券后 29\n包邮', '券后见卡片\n包邮'],
    ['到手价 29\n包邮', '到手价见卡片\n包邮'],
    ['只要29块9\n包邮', '只要见卡片\n包邮'],
    ['只要29块9\n', '只要见卡片\n'],
    ['3块5\n一斤', '见卡片\n一斤'],
    ['3块5\n', '见卡片\n'],
    ['二十九元5\n包邮', '见卡片\n包邮'],
    ['29元5\n下一行', '见卡片\n下一行'],
    ['9块 9\n包邮', '见卡片\n包邮'],
    ['满100减20\n包邮', '见卡片\n包邮'],
    ['到手 29\n包邮', '见卡片\n包邮'],
    ['立减 20\n包邮', '见卡片\n包邮'],
    ['返5\n包邮', '见卡片\n包邮'],
    ['很省 10\n包邮', '很见卡片\n包邮'],
    ['¥29\n包邮', '见卡片\n包邮'],
    ['85%\n包邮', '见卡片\n包邮'],
    ['只要29块9 \n包邮', '只要见卡片 \n包邮'],
  ]);
});

it('[AC-B3-06e#2] CRLF 两侧分别成行，完整金额一起过滤', async () => {
  await expectCompleteAmounts([
    ['只要29块9\r\n包邮', '只要见卡片\r\n包邮'],
    ['满100减20\r\n包邮', '见卡片\r\n包邮'],
    ['到手 29\r\n包邮', '见卡片\r\n包邮'],
  ]);
});
