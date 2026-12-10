import { propParams } from '@couli/testing';
import fc from 'fast-check';
import { expect, it } from 'vitest';
import { chunkVariants, cutOffsets, fixtureExamples, runChunks } from './kit.ts';

const nextSentence = '下一句照常。';
const bannedWord = '全网最低';
const bannedWithPriceAndLink =
  '好'.repeat(61) + '全网 https://e.com/x 最低，只要29元，￥AbCd1234Ef￥。';
const bannedCases = [
  {
    input: '好'.repeat(58) + '这款是全网最低' + '好'.repeat(58) + '。' + nextSentence,
    text: nextSentence,
    hits: ['banned_word'],
    truncated: false,
  },
  ...[60, 120, 180].flatMap((boundary) =>
    Array.from(bannedWord, (_, offset) => ({
      input: '好'.repeat(boundary - 1 - offset) + bannedWord + '，值得买。' + nextSentence,
      text: nextSentence,
      hits: ['banned_word'],
      truncated: false,
    })),
  ),
  {
    input: '约1\n,0\n0\n0\n-\n2\n,0\n0\n0\n元，这款是全网最低。详情见卡片。',
    text: '详情见卡片。',
    hits: ['amount', 'banned_word'],
    truncated: false,
  },
  {
    input: '券后29\n元起，全网最低。' + nextSentence,
    text: nextSentence,
    hits: ['amount', 'banned_word'],
    truncated: false,
  },
  {
    input: bannedWithPriceAndLink + nextSentence + '第三句也可以看看。',
    text: nextSentence,
    hits: ['amount', 'url', 'tpwd', 'banned_word'],
    truncated: true,
  },
  {
    input: '第一句照常。' + bannedWithPriceAndLink + '第三句也可以看看。',
    text: '第一句照常。',
    hits: ['amount', 'url', 'tpwd', 'banned_word'],
    truncated: true,
  },
];

it(
  '[AC-B3-06j#1] 命中禁用词的长句或跨行句整句丢弃，照占一句并保留命中留痕',
  { timeout: 900_000 },
  async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...bannedCases), cutOffsets, async (fixture, cuts) => {
        for (const [mode, deltas] of chunkVariants(fixture.input, cuts)) {
          const { text, calls, summary } = await runChunks(deltas);
          const at = mode + ' ' + JSON.stringify(fixture.input);
          const hits = new Set(summary.filterHits);
          expect(text, '[AC-B3-06j#1#1] ' + at).toBe(fixture.text);
          expect(calls, '[AC-B3-06j#1#2] ' + at).toEqual([fixture.text]);
          expect(summary.outputTruncated, '[AC-B3-06j#1#3] ' + at).toBe(fixture.truncated);
          expect(summary.outputFiltered, '[AC-B3-06j#1#4] ' + at).toBe(true);
          expect(hits, '[AC-B3-06j#1#5] ' + at).toEqual(new Set(fixture.hits));
        }
        return true;
      }),
      { ...propParams(), examples: fixtureExamples(bannedCases) },
    );
  },
);

const joinedCases = [
  { input: '只要½\n\n￥AbCd1234Ef￥\n元。', text: '只要见卡片。', removal: 'tpwd' },
  { input: '只要29\n￥AbCd1234Ef￥\n元包邮。', text: '只要见卡片包邮。', removal: 'tpwd' },
  { input: '只要½\n\n- https://e.com/item?id=1. \n元。', text: '只要见卡片。', removal: 'url' },
] as const;

it(
  '[AC-B3-06j#2] 移除只剩标点的链接或口令行后，跨行金额合并过滤并整句送审',
  { timeout: 900_000 },
  async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...joinedCases), cutOffsets, async (fixture, cuts) => {
        for (const [mode, deltas] of chunkVariants(fixture.input, cuts)) {
          const { text, calls, summary } = await runChunks(deltas);
          const at = mode + ' ' + JSON.stringify(fixture.input);
          const hits = new Set(summary.filterHits);
          expect(text, '[AC-B3-06j#2#1] ' + at).toBe(fixture.text);
          expect(calls, '[AC-B3-06j#2#2] ' + at).toEqual([fixture.text]);
          expect(hits, '[AC-B3-06j#2#3] ' + at).toEqual(new Set(['amount', fixture.removal]));
          expect(summary.outputTruncated, '[AC-B3-06j#2#4] ' + at).toBe(false);
        }
        return true;
      }),
      { ...propParams(), examples: fixtureExamples(joinedCases) },
    );
  },
);

const longPath = 'a'.repeat(200);
const openSentence = '好'.repeat(200) + '，。袖口可调。';
const punctuationCases: readonly {
  readonly input: string;
  readonly text: string;
  readonly truncated: boolean;
  readonly bufferMaxChars?: number;
}[] = [
  { input: '这款很好29\n...\n袖口可调。', text: '这款很好29\n袖口可调。', truncated: false },
  {
    input: '看这款9\n- https://e.com/x. \n袖口可调。面料偏薄。',
    text: '看这款9\n袖口可调。',
    truncated: true,
  },
  {
    input: '推荐这款. * https://e.com. 袖口可调。',
    text: '推荐这款.  袖口可调。',
    truncated: false,
  },
  {
    input: '适合通勤㎡\n/e.com/' + longPath + '\t\n颜色好看。',
    text: '适合通勤㎡\n颜色好看。',
    bufferMaxChars: 200,
    truncated: false,
  },
  {
    input: '适合通勤29\n* https://e.com/' + longPath + '.\n颜色好看。',
    text: '适合通勤29\n颜色好看。',
    bufferMaxChars: 200,
    truncated: false,
  },
  {
    input: '只要29\n/e.com/' + longPath + '\t\n元。',
    text: '只要29\n见卡片。',
    bufferMaxChars: 200,
    truncated: false,
  },
  { input: '好。尺码偏大㎡\n\n* ', text: '好。尺码偏大㎡\n', truncated: false },
  { input: '这款很好½\n，', text: '这款很好½\n', truncated: false },
  { input: '只要29\n- \n%. 好看。', text: '只要见卡片. 好看。', truncated: false },
  {
    input: '第一句。\n- \n第二句。\n* \n第三句。',
    text: '第一句。第二句。',
    truncated: true,
  },
  { input: '这款很好29\n~', text: '这款很好29\n~', truncated: false },
  { input: openSentence, text: openSentence, bufferMaxChars: 200, truncated: false },
];

it(
  '[AC-B3-06j#3] 清理悬着的句点、到达缓冲上限及流结束时的纯标点余句，不占说明句数',
  { timeout: 900_000 },
  async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...punctuationCases), cutOffsets, async (fixture, cuts) => {
        for (const [mode, deltas] of chunkVariants(fixture.input, cuts)) {
          const { text, summary } = await runChunks(deltas, fixture);
          const at = mode + ' ' + JSON.stringify(fixture.input);
          expect(text, '[AC-B3-06j#3#1] ' + at).toBe(fixture.text);
          expect(summary.outputTruncated, '[AC-B3-06j#3#2] ' + at).toBe(fixture.truncated);
        }
        return true;
      }),
      { ...propParams(), examples: fixtureExamples(punctuationCases) },
    );
  },
);

const lineCases = [
  ['满𝟏,\n000减', '见卡片', true],
  ['满1,\n𝟎𝟎𝟎减', '见卡片', true],
  ['满0,\n⑳0减', '见卡片', true],
  ['满㊿\n000减', '见卡片', true],
  ['约㊿-\n200元', '约见卡片', true],
  ['约㊿\n-\n200元', '约见卡片', true],
  ['只要½\n元。', '只要见卡片。', true],
  ['面积30㎡\n元。', '面积30见卡片。', true],
  ['这款很好……\n...\n袖口可调。', '这款很好……\n袖口可调。', false],
  ['型号㏘\n9元。', '型号㏘\n见卡片。', true],
  ['共⑤,\n123 件', '共⑤,\n123 件', false],
  ['序号①,\n234号', '序号①,\n234号', false],
  ['步骤⒈\n袖口可调。', '步骤⒈\n袖口可调。', false],
  ['满1，\n000减', '满1，\n000减', false],
] as const;

it(
  '[AC-B3-06j#4] 跨行数字按 NFKC 规整后的末字符判读，千分位保留半角逗号条件',
  { timeout: 900_000 },
  async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...lineCases),
        cutOffsets,
        async ([input, expected, amount], cuts) => {
          for (const [mode, deltas] of chunkVariants(input, cuts)) {
            const result = await runChunks(deltas);
            const context = mode + ' ' + JSON.stringify(input);
            expect(result.text, '[AC-B3-06j#4#1] ' + context).toBe(expected);
            expect(result.summary.filterHits, '[AC-B3-06j#4#2] ' + context).toEqual(
              amount ? ['amount'] : [],
            );
          }
          return true;
        },
      ),
      { ...propParams(), examples: fixtureExamples(lineCases) },
    );
  },
);
