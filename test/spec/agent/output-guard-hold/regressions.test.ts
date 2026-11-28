import { expect, it } from 'vitest';
import { createSentenceBufferNext } from '../output-guard-addenda/next-signatures.ts';
import {
  bannedBody,
  inputVariants,
  runGuardInput,
  withoutWhitespace,
} from '../output-guard-sentence-props/kit.ts';
import { expectAmountOutput } from './kit.ts';

it('[AC-B3-06g#5] 跨行金额按预期过滤，切点不切开链接或口令', async () => {
  const cases = [
    ['看 jd.com/a12\n34元。', '看见卡片。', 'jd.com/a12'],
    ['详见 https://a.cn/x?id=12\n元。', '详见见卡片。', 'https://a.cn/x?id=12'],
    ['口令 ￥AbCd1234￥\n9元', '口令见卡片', '￥AbCd1234￥'],
    ['看 abc12\n34元', '看 abc见卡片', undefined],
    ['看 jd.com/a12\n好的。', '看\n好的。', 'jd.com/a12'],
    ['详见 https://a.cn/x?id=12\r\n好的。', '详见\r\n好的。', 'https://a.cn/x?id=12'],
  ] as const;

  for (const [input, expected, token] of cases) {
    for (const [mode, deltas] of inputVariants(input)) {
      const result = await runGuardInput(deltas, false);
      expect(result.text, `${mode} ${JSON.stringify(input)}`).toBe(expected);
    }

    if (token === undefined) continue;
    const buffer = createSentenceBufferNext();
    const segments = [...Array.from(input).flatMap((char) => buffer.push(char)), ...buffer.end()];
    const start = input.indexOf(token);
    const end = start + token.length;
    let boundary = 0;
    for (const segment of segments.slice(0, -1)) {
      boundary += segment.length;
      const context = `${JSON.stringify(input)} 切点 ${boundary}`;
      expect(boundary > start && boundary < end, context).toBe(false);
    }
  }
});

it('[AC-B3-06g#6] 两处换行的千分位金额和区间不会漏出片段', async () => {
  const cases = [
    ['约1\n00-2,000\n元。', '约见卡片。'],
    ['只要1\n2,000\n元。', '只要见卡片。'],
    ['约1\n00-2,000\n元。详情见卡片。', '约见卡片。详情见卡片。'],
    ['好的，只要1\n2,000\n元。详情见卡片。', '好的，只要见卡片。详情见卡片。'],
  ] as const;

  for (const [input, expected] of cases) {
    for (const [mode, deltas] of inputVariants(input)) {
      const result = await runGuardInput(deltas, false);
      const context = `${mode} ${JSON.stringify(input)}`;
      expect(result.text, context).toBe(expected);
      expect(result.summary.filterHits, context).toEqual(['amount']);
      expect(result.summary.outputTruncated, context).toBe(false);
    }
  }
});

it('[AC-B3-06g#7] 中文数字后的水平空白与换行一同并入判断', async () => {
  const cases = [
    ['只要叁 \n元包邮。', '只要见卡片包邮。'],
    ['只要叁\t\n元包邮。', '只要见卡片包邮。'],
    ['只要叁　\r\n元包邮。', '只要见卡片包邮。'],
    ['只要叁  \n  元包邮。', '只要见卡片包邮。'],
    ['只要二十九 \n块五。', '只要见卡片。'],
    ['只要叁 元包邮。', '只要见卡片包邮。'],
  ] as const;

  for (const [input, expected] of cases) {
    await expectAmountOutput(input, expected);
  }

  const input = `${bannedBody}，只要叁 \n元包邮。详情见卡片。`;
  for (const [mode, deltas] of inputVariants(input)) {
    const result = await runGuardInput(deltas, true);
    expect(withoutWhitespace(result.text), mode).toBe('详情见卡片。');
    expect(result.summary.filterHits, mode).toContain('banned_word');
    expect(result.summary.outputTruncated, mode).toBe(false);
  }
});
