import { expect, it } from 'vitest';
import { createSentenceBufferNext } from '../output-guard-addenda/next-signatures.ts';
import { expectAmountOutput } from '../output-guard-hold/kit.ts';
import { runGuardInput } from '../output-guard-sentence-props/kit.ts';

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
  '[AC-B3-06h#6] 逐字符输入含千分位逗号和换行的长串满足相对耗时阈值与缓冲上限',
  { timeout: 900_000 },
  async () => {
    await expectAmountOutput('只要1,\n299元。', '只要见卡片。');
    await expectAmountOutput('约1,000-2,\r\n000元。', '约见卡片。');

    const length = 16_000;
    const longCases = [
      ['数字逗号换行交替', '1,\n'.repeat(length / 4) + '元'],
      ['千分位长链', '只要1' + ',\n000'.repeat(length / 5) + '元。'],
      ['逗号后长空格', '只要1,' + ' '.repeat(length) + '299元。'],
      ['逗号换行后长空格', '只要1,\n' + ' '.repeat(length) + '299元。'],
    ] as const;

    const reference = await medianGuardTime('好'.repeat(length));
    for (const [name, input] of longCases) {
      expect(await medianGuardTime(input), name).toBeLessThanOrEqual(reference * 3 + 30);
    }

    const input = '只要1' + ',\n000'.repeat(700);
    const buffers = [
      [createSentenceBufferNext(), 2_000],
      [createSentenceBufferNext({ maxHeld: 100 }), 100],
    ] as const;
    for (const [buffer, maxHeld] of buffers) {
      const segments = [...Array.from(input).flatMap((char) => buffer.push(char)), ...buffer.end()];
      expect(segments.join(''), `上限 ${maxHeld}`).toBe(input);
      const longest = Math.max(...segments.map((segment) => Array.from(segment).length));
      expect(longest, `上限 ${maxHeld}`).toBeLessThanOrEqual(maxHeld);
    }
  },
);
