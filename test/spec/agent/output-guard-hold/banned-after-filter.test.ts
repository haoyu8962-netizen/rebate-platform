import { expect, it } from 'vitest';
import {
  inputVariants,
  runGuardInput,
  withoutWhitespace,
} from '../output-guard-sentence-props/kit.ts';

it('[AC-B3-06g#9] 过滤后的同一句命中禁用词时整句丢弃', async () => {
  const cases = [
    ['这款全网 https://example.com 最低。详情见卡片。', '详情见卡片。', false, 'banned_word'],
    ['这款全网￥AbCd1234￥最低。详情见卡片。', '详情见卡片。', false, 'banned_word'],
    ['这款全网 jd.com/a?b=1 最低。详情见卡片。', '详情见卡片。', false, 'banned_word'],
    ['这款全网 https://example.com 最低。第二句。第三句。', '第二句。', true, 'banned_word'],
    ['这款全网29元最低。详情见卡片。', '这款全网见卡片最低。详情见卡片。', false, ['amount']],
  ] as const;

  for (const [input, expectedText, expectedTruncated, expectedHits] of cases) {
    for (const [mode, deltas] of inputVariants(input)) {
      const result = await runGuardInput(deltas, true);
      const context = `${mode} ${JSON.stringify(input)}`;
      if (expectedHits === 'banned_word') {
        expect(result.summary.filterHits, context).toContain(expectedHits);
      } else {
        expect(result.summary.filterHits, context).toEqual(expectedHits);
      }
      expect(result.summary.outputTruncated, context).toBe(expectedTruncated);
      expect(withoutWhitespace(result.text), context).toBe(expectedText);
    }
  }
});

it('[AC-B3-06g#10] 被丢弃的句子记录全部过滤命中类型', async () => {
  const cases = [
    ['这款全网最低，券后29元。可以看看。', '可以看看。', false, ['amount', 'banned_word']],
    [
      '这款是全网最低，看 https://example.com/x 很方便。后一句。',
      '后一句。',
      false,
      ['banned_word', 'url'],
    ],
    ['全网最低，口令 ￥AbCd1234￥ 发你。后一句。', '后一句。', false, ['banned_word', 'tpwd']],
    [
      '这款全网最低，到手价 1,299，看 jd.com/a 就行。后一句。',
      '后一句。',
      false,
      ['amount', 'banned_word', 'url'],
    ],
    [
      '这款全网 https://example.com 最低。详情见卡片。',
      '详情见卡片。',
      false,
      ['banned_word', 'url'],
    ],
  ] as const;

  for (const [input, expectedText, expectedTruncated, expectedHits] of cases) {
    for (const [mode, deltas] of inputVariants(input)) {
      const result = await runGuardInput(deltas, true);
      const context = `${mode} ${JSON.stringify(input)}`;
      expect([...result.summary.filterHits].sort(), context).toEqual([...expectedHits].sort());
      expect(result.summary.outputTruncated, context).toBe(expectedTruncated);
      expect(withoutWhitespace(result.text), context).toBe(expectedText);
    }
  }
});
