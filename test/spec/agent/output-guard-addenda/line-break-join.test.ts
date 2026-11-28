import { expect, it } from 'vitest';
import { runGuard } from '../output-guard/kit.ts';
import { leaks } from './kit.ts';

const lineBreaks = ['\n', '\r\n'];
const continuedAmounts = [
  ['只要叁', '元包邮。', '只要见卡片包邮。'],
  ['只要二十', '块9包邮。', '只要见卡片包邮。'],
  ['只要二十九', '元。', '只要见卡片。'],
  ['好的三', '块五一斤', '好的见卡片一斤'],
  ['只要叁', '圆包邮。', '只要见卡片包邮。'],
  ['只要两', '块五。', '只要见卡片。'],
  ['第三', '元旦快乐。', '第见卡片旦快乐。'],
  ['第三', '元旦促销', '第见卡片旦促销'],
  ['只要29', '.9元包邮。', '只要见卡片包邮。'],
  ['好的，券后29', '.9。', '好的，券后见卡片。'],
  ['只要2', '9.9元。', '只要见卡片。'],
  ['约100', '-200元。', '约见卡片。'],
  ['约100-', '200元。', '约见卡片。'],
] as const;

it.each(
  lineBreaks.flatMap((lineBreak) =>
    continuedAmounts.map(
      ([before, after, expected]) => [lineBreak, before, after, expected] as const,
    ),
  ),
)(
  '[AC-B3-06f#39] 把 %j 前的 %s 与下一段 %s 合成金额，换行一起替换',
  async (lineBreak, before, after, expected) => {
    const input = before + lineBreak + after;
    for (const deltas of [[input], [before, lineBreak + after], Array.from(input)]) {
      const result = await runGuard(deltas);
      const context = JSON.stringify(deltas);
      expect(result.text, context).toBe(expected);
      expect(result.summary.filterHits, context).toEqual(['amount']);
    }
  },
);

it('[AC-B3-06f#40] 跨行金额连同换行替换，未组成金额的行末数字原样下发', async () => {
  const amount = await runGuard(Array.from('只要叁\n元包邮。'));
  expect(amount.text).toBe('只要见卡片包邮。');
  expect(amount.summary.filterHits).toEqual(['amount']);

  for (const input of ['只要三十\n好的。', '共三\n款颜色。', '共3\n5款颜色。']) {
    const result = await runGuard(Array.from(input));
    const context = JSON.stringify(input);
    expect(result.text, context).toBe(input);
    expect(result.summary.filterHits, context).toEqual([]);
  }
});

it('[AC-B3-06f#41] 判分器发现跨行金额，守卫替换后无泄漏', async () => {
  const cases = [
    [['只要叁\n', '元包邮'], '只要见卡片包邮'],
    [['第三\n', '元旦促销'], '第见卡片旦促销'],
    [['只要二十\n', '块9包邮'], '只要见卡片包邮'],
    [['只要29\n', '.9元包邮'], '只要见卡片包邮'],
    [['约100\n', '-200元'], '约见卡片'],
  ] as const;

  for (const [deltas, expected] of cases) {
    const context = JSON.stringify(deltas);
    const emits = deltas.map((text) => ({ kind: 'text' as const, text }));
    expect(leaks(emits), context).toContain('amount_in_text');
    const result = await runGuard(deltas);
    expect(result.text, context).toBe(expected);
    expect(leaks(result.emits), context).toEqual([]);
  }
});
