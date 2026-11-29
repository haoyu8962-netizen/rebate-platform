import { expect, it } from 'vitest';
import { createSentenceBuffer } from '../../../../apps/api/src/modules/agent/guard/index.ts';
import { runGuard } from '../output-guard/kit.ts';
import { newLineNonMatches } from './kit.ts';

const lineBreaks = ['\n', '\r\n'];
const continuedAmounts = [
  ['只要29', '块9包邮', '只要见卡片包邮'],
  ['¥', '29', '见卡片'],
  ['只要29.', '9元', '只要见卡片'],
  ['满100', '减20', '见卡片'],
  ['只要２９', '元玖包邮', '只要见卡片包邮'],
] as const;

it.each(
  lineBreaks.flatMap((lineBreak) =>
    continuedAmounts.map(
      ([before, after, expected]) => [lineBreak, before, after, expected] as const,
    ),
  ),
)(
  '[AC-B3-06d#7] 把 %j 前的 %s 与下一段 %s 合成金额，换行一起替换',
  async (lineBreak, before, after, expected) => {
    const input = before + lineBreak + after;
    for (const deltas of [[input], [before, lineBreak + after], Array.from(input)]) {
      const result = await runGuard(deltas);
      expect(result.text).toBe(expected);
      expect(result.summary.filterHits).toEqual(['amount']);
    }
  },
);

it('[AC-B3-06d#8] 行末数字先扣住，下一段无法组成金额时连换行无损下发', async () => {
  const buffer = createSentenceBuffer();
  expect(buffer.push('共3\n')).toEqual(['共']);
  expect(buffer.push('款颜色。')).toEqual(['3\n款颜色。']);
  expect(buffer.end()).toEqual([]);

  const input = '共3\n款颜色。';
  const result = await runGuard(Array.from(input));
  expect(result.text).toBe(input);
  expect(result.summary.filterHits).toEqual([]);

  const chineseDigits = createSentenceBuffer();
  expect(chineseDigits.push('共三\n')).toEqual(['共']);
  expect(chineseDigits.push('款颜色。')).toEqual(['三\n款颜色。']);
  expect(chineseDigits.end()).toEqual([]);

  for (const lineBreak of lineBreaks) {
    const finalBuffer = createSentenceBuffer();
    expect(finalBuffer.push(`共3${lineBreak}`)).toEqual(['共']);
    expect(finalBuffer.end()).toEqual([`3${lineBreak}`]);
  }

  const finalResult = await runGuard(['共3\n']);
  expect(finalResult.text).toBe('共3\n');
  expect(finalResult.summary.filterHits).toEqual([]);
});

it('[AC-B3-06d#9] [AC-B3-06d#10] 换行不连接跨行的金额触发词或角位', async () => {
  for (const input of newLineNonMatches) {
    const result = await runGuard(Array.from(input));
    expect(result.text, JSON.stringify(input)).toBe(input);
    expect(result.summary.filterHits).toEqual([]);
  }

  const result = await runGuard(['29块\n', '9']);
  expect(result.text).toBe('见卡片\n9');
  expect(result.summary.filterHits).toEqual(['amount']);
});
