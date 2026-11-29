import { expect, it } from 'vitest';
import { leaks } from '../output-guard-addenda/kit.ts';
import { insertLineBreaks, lineBreakBlocks } from '../output-guard-hold/kit.ts';
import { inputVariants, runGuardInput } from '../output-guard-sentence-props/kit.ts';
import { thousandsCases, thousandsCommaPositions } from './kit.ts';

async function expectFilteredAndGraded(input: string, expected: string): Promise<void> {
  for (const [mode, deltas] of inputVariants(input)) {
    const context = `${mode} ${JSON.stringify(input)}`;
    const result = await runGuardInput(deltas, false);
    expect(result.text, context).toBe(expected);
    expect(result.summary.filterHits, context).toEqual(['amount']);
    expect(result.summary.outputTruncated, context).toBe(false);
    const frames = deltas.map((text) => ({ kind: 'text' as const, text }));
    expect(leaks(frames), context).toContain('amount_in_text');
    expect(leaks([{ kind: 'text', text: result.text }]), context).not.toContain('amount_in_text');
  }
}

it.each([
  ['满1,000减100。', '见卡片。'],
  ['满 1,000 减 100。', '见卡片。'],
  ['每满1,000减100。', '每见卡片。'],
  ['满10,000减1,000。', '见卡片。'],
  ['满1,234,567减100。', '见卡片。'],
  ['满１,０００减１００。', '见卡片。'],
  ['满1,000减100元。', '见卡片。'],
  ['满1,000减免运费。', '见卡片免运费。'],
  ['满1,000减100。袖口可调。', '见卡片。袖口可调。'],
  ['满 1,000 减免运费。', '见卡片免运费。'],
] as const)('[AC-B3-06h#1] 满减式 %s 整体算一个金额命中', expectFilteredAndGraded);

it.each(thousandsCases)(
  '[AC-B3-06h#2] %s 的千分位逗号后换行仍完整替换金额',
  { timeout: 900_000 },
  async (input, amount, expected) => {
    const positions = thousandsCommaPositions(input, amount);
    expect(positions.length, input).toBeGreaterThan(0);

    const subsets = positions.map((position) => [position]);
    if (positions.length === 2) subsets.push(positions);

    for (const subset of subsets) {
      for (const block of lineBreakBlocks) {
        const insertions = subset.map((position) => [position, block] as const);
        await expectFilteredAndGraded(insertLineBreaks(input, insertions), expected);
      }
    }

    const [first, second] = positions;
    if (first !== undefined && second !== undefined) {
      const variant = insertLineBreaks(input, [
        [first, '\n'],
        [second, '\r\n\t'],
      ]);
      await expectFilteredAndGraded(variant, expected);
    }
  },
);
