import { propParams } from '@couli/testing';
import fc from 'fast-check';
import { expect, it } from 'vitest';
import { insertLineBreaks, lineBreakBlocks } from '../output-guard-hold/kit.ts';
import { inputVariants, runGuardInput } from '../output-guard-sentence-props/kit.ts';
import { cutText } from '../output-guard/kit.ts';
import { thousandsCases, thousandsCommaPositions } from './kit.ts';

it.each(thousandsCases)(
  '[AC-B3-06h#3] %s 的跨行金额在第 60 字的每个内部位置都完整替换',
  { timeout: 900_000 },
  async (input, amount, expected) => {
    const positions = thousandsCommaPositions(input, amount);
    expect(positions.length, input).toBeGreaterThan(0);
    const start = input.indexOf(amount);

    for (const position of positions) {
      for (const block of lineBreakBlocks) {
        const variant = insertLineBreaks(input, [[position, block]]);
        const end = start + amount.length + block.length;
        for (let boundary = start + 1; boundary <= end; boundary += 1) {
          const prefix = '好'.repeat(60 - Array.from(variant.slice(0, boundary)).length);
          const padded = prefix + variant;
          for (const [mode, deltas] of inputVariants(padded)) {
            const context = `${mode} ${JSON.stringify(padded)}`;
            const result = await runGuardInput(deltas, false);
            expect(result.text, context).toBe(prefix + expected);
            expect(result.summary.filterHits, context).toEqual(['amount']);
            expect(result.summary.outputTruncated, context).toBe(false);
          }
        }
      }
    }
  },
);

it(
  '[AC-B3-06h#3] 随机切分含千分位逗号和换行块的输入，仍完整替换金额且只记录金额命中',
  { timeout: 900_000 },
  async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...thousandsCases),
        fc.nat(),
        fc.constantFrom(...lineBreakBlocks),
        fc.array(fc.nat(), { minLength: 1, maxLength: 12 }),
        async ([input, amount, expected], positionIndex, block, offsets) => {
          const positions = thousandsCommaPositions(input, amount);
          expect(positions.length, input).toBeGreaterThan(0);
          const position = positions[positionIndex % positions.length]!;
          const variant = insertLineBreaks(input, [[position, block]]);
          const cuts = offsets.map((offset) => 1 + (offset % (variant.length - 1)));
          const deltas = cutText(variant, cuts);
          const result = await runGuardInput(deltas, false);
          const context = JSON.stringify(deltas);
          expect(result.text, context).toBe(expected);
          expect(result.summary.filterHits, context).toEqual(['amount']);
          return true;
        },
      ),
      propParams(),
    );
  },
);
