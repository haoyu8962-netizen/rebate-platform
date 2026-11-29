import { propParams } from '@couli/testing';
import fc from 'fast-check';
import { expect, it } from 'vitest';
import {
  bannedBody,
  inputVariants,
  runGuardInput,
  withoutWhitespace,
} from '../output-guard-sentence-props/kit.ts';
import { cutText } from '../output-guard/kit.ts';
import { amountCases, insertLineBreaks, lineBreakBlocks, retentionPositions } from './kit.ts';

const details = '详情见卡片。';
const lineBreakBlock = fc.constantFrom(...lineBreakBlocks);
const crossLineAmount = fc.constantFrom(...amountCases).chain(([input, match, expected]) => {
  const start = input.indexOf(match);
  const positions = retentionPositions(input, start, start + match.length);
  return fc.subarray(positions, { minLength: 1 }).chain((selected) => {
    const blocks = selected.map((position) =>
      lineBreakBlock.map((block) => [position, block] as const),
    );
    return fc.tuple(...blocks).map((insertions) => ({
      input: insertLineBreaks(input, insertions),
      expected,
      prefix: input.slice(0, start),
    }));
  });
});
const cutOffsets = fc.array(fc.nat(), { minLength: 1, maxLength: 12 });

function withRandomChunks(input: string, offsets: readonly number[]) {
  const internalCuts = offsets.map((offset) => 1 + (offset % (input.length - 1)));
  return [...inputVariants(input), ['随机分块', cutText(input, internalCuts)]] as const;
}

it(
  '[AC-B3-06g#2] 金额内部随机插入换行块后，三种给法的下发文字与同行写法逐字相等',
  { timeout: 900_000 },
  async () => {
    await fc.assert(
      fc.asyncProperty(crossLineAmount, cutOffsets, async ({ input, expected }, offsets) => {
        for (const [mode, deltas] of withRandomChunks(input, offsets)) {
          const result = await runGuardInput(deltas, false);
          const context = `${mode} ${JSON.stringify(deltas)}`;
          expect(result.text, context).toBe(expected);
          expect(result.summary.filterHits, context).toEqual(['amount']);
        }
        return true;
      }),
      propParams(),
    );
  },
);

it(
  '[AC-B3-06g#3] 禁用词在跨行金额前时，整段、逐字符和随机分块均只下发合规句',
  { timeout: 900_000 },
  async () => {
    await fc.assert(
      fc.asyncProperty(crossLineAmount, cutOffsets, async ({ input: variant }, offsets) => {
        const input = `${bannedBody}，${variant.replace(/。$/u, '')}。${details}`;
        for (const [mode, deltas] of withRandomChunks(input, offsets)) {
          const result = await runGuardInput(deltas, true);
          const context = `${mode} ${JSON.stringify(deltas)}`;
          expect(result.summary.filterHits, context).toContain('banned_word');
          expect(result.summary.outputTruncated, context).toBe(false);
          expect(withoutWhitespace(result.text), context).toBe(details);
        }
        return true;
      }),
      propParams(),
    );
  },
);

it(
  '[AC-B3-06g#4] 禁用词在跨行金额后时，整段、逐字符和随机分块均不下发金额片段',
  { timeout: 900_000 },
  async () => {
    await fc.assert(
      fc.asyncProperty(crossLineAmount, cutOffsets, async (amount, offsets) => {
        const { input: variant, prefix } = amount;
        const input = `${variant.replace(/。$/u, '')}，${bannedBody}。${details}`;
        for (const [mode, deltas] of withRandomChunks(input, offsets)) {
          const result = await runGuardInput(deltas, true);
          const context = `${mode} ${JSON.stringify(deltas)}`;
          expect(result.summary.filterHits, context).toContain('banned_word');
          expect(result.summary.outputTruncated, context).toBe(false);
          const delivered = withoutWhitespace(result.text);
          expect(delivered.endsWith(details), context).toBe(true);
          const beforeDetails = delivered.slice(0, -details.length);
          expect(withoutWhitespace(prefix).startsWith(beforeDetails), context).toBe(true);
        }
        return true;
      }),
      propParams(),
    );
  },
);
