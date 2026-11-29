import { expect, it } from 'vitest';
import { inputVariants, runGuardInput } from '../output-guard-sentence-props/kit.ts';

async function medianGuardTime(input: string): Promise<number> {
  const deltas = Array.from(input);
  const samples: number[] = [];
  for (let sample = 0; sample < 5; sample += 1) {
    const started = performance.now();
    await runGuardInput(deltas, false);
    samples.push(performance.now() - started);
  }
  return samples.sort((a, b) => a - b)[2]!;
}

it(
  '[AC-B3-06g#8] 逐字符处理长空白、数字行或区间链的耗时与等长普通正文同量级',
  { timeout: 900_000 },
  async () => {
    const shortCases = [
      [`只要29\n${' '.repeat(1_000)}元。`, '只要见卡片。'],
      [`只要29\n${'\t'.repeat(500)}元包邮。`, '只要见卡片包邮。'],
    ] as const;
    for (const [input, expected] of shortCases) {
      for (const [mode, deltas] of inputVariants(input)) {
        const result = await runGuardInput(deltas, false);
        expect(result.text, mode).toBe(expected);
      }
    }

    const length = 16_000;
    const longCases = [
      ['换行后长空格', `只要29\n${' '.repeat(length)}元。`],
      ['换行后长制表符', `只要29\n${'\t'.repeat(length)}元。`],
      ['正文后长空格', `只要好${' '.repeat(length)}。`],
      ['数字后长空格', `只要29${' '.repeat(length)}元。`],
      ['数字与换行交替', `${'1\n'.repeat(length / 2)}元`],
      ['数字与空格交替', `${'1 '.repeat(length / 2)}元`],
      ['数字与区间连接符交替', `${'1至'.repeat(length / 2)}元`],
    ] as const;

    const reference = await medianGuardTime('好'.repeat(length));
    for (const [name, input] of longCases) {
      expect(await medianGuardTime(input), name).toBeLessThanOrEqual(reference * 3 + 30);
    }
  },
);
