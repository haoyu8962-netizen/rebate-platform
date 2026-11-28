import { expect, it } from 'vitest';
import {
  amountCases,
  expectAmountOutput,
  insertLineBreaks,
  lineBreakBlocks,
  retentionPositions,
} from './kit.ts';

function* combinations(positions: readonly number[], size: number): Generator<readonly number[]> {
  if (size === 0) {
    yield [];
    return;
  }
  for (let index = 0; index <= positions.length - size; index += 1) {
    for (const tail of combinations(positions.slice(index + 1), size - 1)) {
      yield [positions[index]!, ...tail];
    }
  }
}

it.each(amountCases)(
  '[AC-B3-06g#1] %s 的跨行和第 60 字边界变体均完整替换金额',
  { timeout: 900_000 },
  async (input, match, expected) => {
    const start = input.indexOf(match);
    const end = start + match.length;
    const positions = retentionPositions(input, start, end);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(positions.length).toBeGreaterThan(0);

    for (const position of positions) {
      for (const block of lineBreakBlocks) {
        await expectAmountOutput(insertLineBreaks(input, [[position, block]]), expected);
      }
    }

    for (const [first, second] of combinations(positions, 2)) {
      await expectAmountOutput(
        insertLineBreaks(input, [
          [first!, '\n'],
          [second!, '\n'],
        ]),
        expected,
      );
      await expectAmountOutput(
        insertLineBreaks(input, [
          [first!, '\n  '],
          [second!, '\r\n'],
        ]),
        expected,
      );
    }

    for (const triple of combinations(positions, 3)) {
      const insertions = triple.map((position) => [position, '\n'] as const);
      await expectAmountOutput(insertLineBreaks(input, insertions), expected);
    }

    if (positions.length >= 2) {
      const insertions = positions.map((position) => [position, '\n'] as const);
      await expectAmountOutput(insertLineBreaks(input, insertions), expected);
    }

    for (let boundary = start; boundary <= end; boundary += 1) {
      const prefix = '好'.repeat(60 - Array.from(input.slice(0, boundary)).length);
      await expectAmountOutput(prefix + input, prefix + expected);
    }

    for (const position of positions) {
      for (const block of lineBreakBlocks) {
        const variant = insertLineBreaks(input, [[position, block]]);
        const variantEnd = end + block.length;
        for (let boundary = start; boundary <= variantEnd; boundary += 1) {
          const prefix = '好'.repeat(60 - Array.from(variant.slice(0, boundary)).length);
          await expectAmountOutput(prefix + variant, prefix + expected);
        }
      }
    }
  },
);
