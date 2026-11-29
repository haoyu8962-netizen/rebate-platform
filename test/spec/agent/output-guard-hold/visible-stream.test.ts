import { propParams } from '@couli/testing';
import fc from 'fast-check';
import { expect, it } from 'vitest';
import { modelTextBannedWords } from '../../../../apps/api/src/modules/agent/stream/mount/banned-words.ts';
import { inputVariants, runGuardInput } from '../output-guard-sentence-props/kit.ts';
import { cutText } from '../output-guard/kit.ts';

const longLink =
  'https://example.com/item?sku=764032123456&campaign=autumn-shopping-recommendation&channel=agent!';
const wordParts = [
  ['全网', '最低', '最低档也适合通勤', '最低价好物'],
  ['这款全网', '最低', '最低档也适合通勤'],
  ['卖家号称全网', '最低', '最低档也适合通勤'],
  ['稳赚', '不赔', '不赔的好物'],
  ['全网最', '低', '低价好物可以看看'],
] as const;
const bannedParts = fc.constantFrom(...wordParts).chain(([head, ...tails]) => {
  return fc.tuple(fc.constant(head), fc.constantFrom(...tails));
});
const separator = fc.constantFrom(
  ' https://example.com ',
  ` ${longLink} `,
  ' jd.com/a?b=1 ',
  '￥AbCd1234￥',
  ' https://example.com 。',
  '，值得买。',
  '。',
  '！',
  '\n',
  ' https://a.cn/x! ',
);
const cutOffsets = fc.array(fc.nat(), { minLength: 1, maxLength: 12 });

function withRandomChunks(input: string, offsets: readonly number[]) {
  const internalCuts = offsets.map((offset) => 1 + (offset % (input.length - 1)));
  return [...inputVariants(input), ['随机分块', cutText(input, internalCuts)]] as const;
}

it(
  '[AC-B3-06g#11] 三种分块方式下，用生产判定复查下发全文均无禁用词命中',
  { timeout: 900_000 },
  async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 60 }),
        bannedParts,
        separator,
        fc.constantFrom('', '。', '。详情见卡片。', '，可以看看。'),
        cutOffsets,
        async (paddingLength, [head, tail], gap, suffix, offsets) => {
          const input = `${'好'.repeat(paddingLength)}${head}${gap}${tail}${suffix}`;
          for (const [mode, deltas] of withRandomChunks(input, offsets)) {
            const result = await runGuardInput(deltas, true);
            const context = `${mode} ${JSON.stringify(deltas)}`;
            expect(modelTextBannedWords(result.text), context).toEqual([]);
          }
          return true;
        },
      ),
      propParams(),
    );
  },
);

it('[AC-B3-06g#12] 拼接已下发文字命中禁用词时丢弃后续，丢句照占句数', async () => {
  const sixtyChars =
    '这款适合日常通勤，容量够放雨伞和水杯，肩带也可以调节，如果你更在意轻便，可以先看卡片里的尺寸和重量，这一款卖家还号称全网';
  const padding = '好'.repeat(57);
  const cases = [
    { input: `这款全网 ${longLink} 最低。`, prefix: '这款全网' },
    {
      input: `${sixtyChars} https://example.com 最低。最低档也适合通勤。`,
      text: sixtyChars,
      outputTruncated: false,
    },
    {
      input: `${padding}全网最低，值得买。低价好物可以看看。`,
      text: `${padding}全网最`,
      outputTruncated: false,
    },
    {
      input: '这款全网。最低档也适合通勤。',
      text: '这款全网。',
      outputTruncated: false,
    },
    {
      input: '这款全网。最低档也适合通勤。详情见卡片。',
      text: '这款全网。',
      outputTruncated: true,
    },
  ] as const;

  for (const example of cases) {
    for (const [mode, deltas] of inputVariants(example.input)) {
      const result = await runGuardInput(deltas, true);
      const context = `${mode} ${JSON.stringify(example.input)}`;
      expect(result.summary.filterHits, context).toContain('banned_word');
      expect(modelTextBannedWords(result.text), context).toEqual([]);
      if ('prefix' in example) {
        expect(result.text.startsWith(example.prefix), context).toBe(true);
      } else {
        expect(result.text, context).toBe(example.text);
        expect(result.summary.outputTruncated, context).toBe(example.outputTruncated);
      }
    }
  }
});
