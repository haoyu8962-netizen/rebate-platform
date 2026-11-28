import { propParams } from '@couli/testing';
import fc from 'fast-check';
import { expect, it } from 'vitest';
import { cutText } from '../output-guard/kit.ts';
import { inputVariants, runGuardInput, withoutWhitespace } from './kit.ts';

const details = '详情见卡片。';

it.each([
  ['全网最低，券后29.\n9。详情见卡片。', [details]],
  ['全网最低，券后29.\r\n9。详情见卡片。', [details]],
  ['全网最低，券后29\n.9。详情见卡片。', [details]],
  ['全网最低，只要叁\n元包邮。详情见卡片。', [details]],
  ['全网最低，约100\n-200元。详情见卡片。', [details]],
  ['券后29.\n9可以买到全网最低。详情见卡片。', [details, '券后详情见卡片。']],
] as const)('[AC-B3-06f#44] 禁用句里的跨行金额随整句丢弃 %j', async (input, expected) => {
  for (const [mode, deltas] of inputVariants(input)) {
    const result = await runGuardInput(deltas, true);
    expect(result.summary.filterHits, mode).toContain('banned_word');
    expect(result.summary.outputTruncated, mode).toBe(false);
    expect(expected, mode).toContain(withoutWhitespace(result.text));
    expect(result.text, mode).not.toMatch(/[0-9０-９]/u);
  }
});

const crossLineAmount = fc
  .tuple(
    fc.constantFrom(
      '券后29.\n9',
      '券后29\n.9',
      '只要29\n块9',
      '只要29.9\n元',
      '只要29\n.9元',
      '只要2\n9.9元',
      '¥\n29',
      '满100\n减20',
      '约100\n-200元',
      '约100-\n200元',
      '只要叁\n元',
      '只要二十\n块9',
      '只要二十九\n元',
    ),
    fc.constantFrom('\n', '\r\n'),
  )
  .map(([amount, lineBreak]) => amount.replace('\n', lineBreak));
const cutOffsets = fc.array(fc.nat(), { minLength: 1, maxLength: 12 });

function withRandomChunks(input: string, offsets: readonly number[]) {
  const internalCuts = offsets.map((offset) => 1 + (offset % (input.length - 1)));
  return [...inputVariants(input), ['随机分块', cutText(input, internalCuts)]] as const;
}

it(
  '[AC-B3-06f#45] 禁用词在跨行金额前时，三种给法均只下发合规句',
  { timeout: 900_000 },
  async () => {
    await fc.assert(
      fc.asyncProperty(
        crossLineAmount,
        fc.constantFrom('', '包邮', '，很划算'),
        cutOffsets,
        async (amount, tail, offsets) => {
          const input = `这款是全网最低，${amount}${tail}。${details}`;
          for (const [mode, deltas] of withRandomChunks(input, offsets)) {
            const result = await runGuardInput(deltas, true);
            const context = `${mode} ${JSON.stringify(deltas)}`;
            expect(result.summary.filterHits, context).toContain('banned_word');
            expect(result.summary.outputTruncated, context).toBe(false);
            expect(withoutWhitespace(result.text), context).toBe(details);
          }
          return true;
        },
      ),
      propParams(),
    );
  },
);

it(
  '[AC-B3-06f#46] 禁用词在跨行金额后时三种给法均不下发任何金额片段',
  { timeout: 900_000 },
  async () => {
    await fc.assert(
      fc.asyncProperty(
        crossLineAmount,
        fc.constantFrom('', '包邮'),
        cutOffsets,
        async (amount, tail, offsets) => {
          const input = `${amount}${tail}，这款是全网最低。${details}`;
          for (const [mode, deltas] of withRandomChunks(input, offsets)) {
            const result = await runGuardInput(deltas, true);
            const context = `${mode} ${JSON.stringify(deltas)}`;
            expect(result.summary.filterHits, context).toContain('banned_word');
            expect(result.summary.outputTruncated, context).toBe(false);
            expect(withoutWhitespace(result.text), context).toMatch(/详情见卡片。$/u);
            expect(result.text, context).not.toMatch(/[0-9０-９.．¥￥元块圆叁二十九减-]/u);
          }
          return true;
        },
      ),
      propParams(),
    );
  },
);
