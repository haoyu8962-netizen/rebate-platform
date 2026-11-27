import { performance } from 'node:perf_hooks';
import { expect, it } from 'vitest';
import { createSentenceBuffer } from '../../../../apps/api/src/modules/agent/guard/index.ts';
import { reviewScript, runGuard, textOf } from '../output-guard/kit.ts';
import { createOutputGuardNext, createSentenceBufferNext } from './next-signatures.ts';

function longestSegment(segments: readonly string[]): number {
  return Math.max(...segments.map((segment) => Array.from(segment).length));
}

it('[AC-B3-06d#15] 等待复制配对最多保留 maxHeld 个 code point，默认为 2000', () => {
  const input = '复制' + '好'.repeat(2100);
  const limited = createSentenceBufferNext({ maxHeld: 100 });
  expect(limited.push(input)[0]).toBe('复制' + '好'.repeat(98));
  expect(createSentenceBuffer().push(input)[0]).toBe('复制' + '好'.repeat(1998));

  const withEmoji = '复制' + '😀'.repeat(2100);
  expect(createSentenceBufferNext({ maxHeld: 100 }).push(withEmoji)[0]).toBe(
    '复制' + '😀'.repeat(98),
  );
  expect(createSentenceBuffer().push(withEmoji)[0]).toBe('复制' + '😀'.repeat(1998));
});

it.each([
  ['连续数字', '9'.repeat(8000)],
  ['数字和空格', '1 '.repeat(4000)],
])('[AC-B3-06d#16] %s 的尾串在 push 中按上限下发，守卫也传递上限', async (_, input) => {
  const defaultBuffer = createSentenceBuffer();
  const defaultPushed = defaultBuffer.push(input);
  expect(defaultPushed.length).toBeGreaterThan(0);
  const defaultSegments = [...defaultPushed, ...defaultBuffer.end()];
  expect(defaultSegments.join('')).toBe(input);
  expect(longestSegment(defaultSegments)).toBeLessThanOrEqual(2000);

  const buffer = createSentenceBufferNext({ maxHeld: 100 });
  const pushed = buffer.push(input);
  expect(pushed.length).toBeGreaterThan(0);
  const segments = [...pushed, ...buffer.end()];
  expect(segments.join('')).toBe(input);
  expect(longestSegment(segments)).toBeLessThanOrEqual(100);

  const review = reviewScript();
  const guard = createOutputGuardNext({ review: review.port, bufferMaxChars: 100 });
  const emits = await guard.push(input);
  expect(textOf(emits).length).toBeGreaterThan(0);
  expect(textOf([...emits, ...(await guard.end())])).toBe(input);
  expect(longestSegment(review.calls)).toBeLessThanOrEqual(100);
});

it(
  '[AC-B3-06d#17] 无句末符长串分批输入时缓冲和守卫保持线性耗时',
  { timeout: 120_000 },
  async () => {
    const longInputs = [
      ['数字与空格前缀后接字母', ' 1 2 3' + 'a'.repeat(32_000)],
      ['连续数字', '9'.repeat(32_000)],
      ['连续字母', 'a'.repeat(32_000)],
      ['等待复制配对', '复制' + '好'.repeat(32_000)],
    ] as const;

    for (const [name, input] of longInputs) {
      const deltas = Array.from({ length: Math.ceil(input.length / 50) }, (_, index) =>
        input.slice(index * 50, (index + 1) * 50),
      );

      const bufferStart = performance.now();
      const buffer = createSentenceBuffer();
      const segments = [...deltas.flatMap((delta) => buffer.push(delta)), ...buffer.end()];
      expect(performance.now() - bufferStart, name).toBeLessThanOrEqual(1500);
      expect(segments.join(''), name).toBe(input);

      const guardStart = performance.now();
      const result = await runGuard(deltas);
      expect(performance.now() - guardStart, name).toBeLessThanOrEqual(3000);
      expect(result.text, name).toBe(input);
    }
  },
);
