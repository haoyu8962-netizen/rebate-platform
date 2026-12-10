import { propParams } from '@couli/testing';
import fc from 'fast-check';
import { expect, it, vi } from 'vitest';
import { modelTextBannedWords } from '../../../../apps/api/src/modules/agent/stream/mount/banned-words.ts';
import { createOutputGuardNext } from '../output-guard-addenda/next-signatures.ts';
import { reviewScript, textOf } from '../output-guard/kit.ts';
import { chunkVariants, cutOffsets, fixtureExamples, runChunks } from './kit.ts';

const longSentence = '好'.repeat(121);
const second = '袖口可调。';
const reviews = [
  { input: longSentence + '只要29元。' + second, calls: [longSentence + '只要见卡片。', second] },
  { input: '这款很好29\n...\n' + second, calls: ['这款很好29\n', second] },
  { input: '好。尺码偏大29\n\n* ', calls: ['好。', '尺码偏大29\n'] },
];

it(
  '[AC-B3-06j#7] 每句送审一次，纯标点句和余句不送审，通过后按送审顺序下发',
  { timeout: 900_000 },
  async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...reviews), cutOffsets, async (fixture, cuts) => {
        for (const [mode, deltas] of chunkVariants(fixture.input, cuts)) {
          const result = await runChunks(deltas);
          const context = mode + ' ' + JSON.stringify(fixture.input);
          expect(result.calls, '[AC-B3-06j#7#1] ' + context).toEqual(fixture.calls);
          expect(result.calls.join(''), '[AC-B3-06j#7#2] ' + context).toBe(result.text);
        }
        return true;
      }),
      { ...propParams(), examples: fixtureExamples(reviews) },
    );
  },
);

it(
  '[AC-B3-06j#8] 整句送审超时后扣住后续文字，end 复审的文字等于最终下发全文',
  { timeout: 900_000 },
  async () => {
    const input = longSentence + '尾29元。' + second + '第三句。';
    const firstReview = longSentence + '尾见卡片。';
    const expected = firstReview + second;
    await fc.assert(
      fc.asyncProperty(cutOffsets, async (cuts) => {
        for (const [mode, deltas] of chunkVariants(input, cuts)) {
          const review = reviewScript(['timeout', 'pass']);
          const guard = createOutputGuardNext({
            review: review.port,
            bannedWords: modelTextBannedWords,
          });
          for (const delta of deltas) {
            expect(await guard.push(delta), '[AC-B3-06j#8#1] ' + mode).toEqual([]);
          }
          expect(review.calls, '[AC-B3-06j#8#2] ' + mode).toEqual([firstReview]);
          const delivered = textOf(await guard.end());
          expect(review.calls, '[AC-B3-06j#8#3] ' + mode).toEqual([firstReview, expected]);
          expect(delivered, '[AC-B3-06j#8#3] ' + mode).toBe(review.calls[1]);
        }
        return true;
      }),
      { ...propParams(), examples: [[[58, 59, 60, 61, 120, 121, 122]]] },
    );
  },
);

it('[AC-B3-06j#9] 句内和跨行金额未读完时暂存正文，到句末才过滤、判词、送审和下发', async () => {
  const head = '好'.repeat(61) + '这款29元，另一个只要';
  const review = reviewScript();
  const bannedWords = vi.fn(modelTextBannedWords);
  const guard = createOutputGuardNext({ review: review.port, bannedWords });

  expect(await guard.push(head), '[AC-B3-06j#9#1]').toEqual([]);
  expect(await guard.push('½\n'), '[AC-B3-06j#9#1]').toEqual([]);
  expect(review.calls, '[AC-B3-06j#9#2]').toEqual([]);
  expect(bannedWords, '[AC-B3-06j#9#2]').not.toHaveBeenCalled();
  expect(guard.summary().outputFiltered, '[AC-B3-06j#9#2]').toBe(false);

  const filtered = '好'.repeat(61) + '这款见卡片，另一个只要见卡片。';
  expect(textOf(await guard.push('元。')), '[AC-B3-06j#9#3]').toBe(filtered);
  expect(bannedWords, '[AC-B3-06j#9#3]').toHaveBeenCalled();
  expect(review.calls, '[AC-B3-06j#9#3]').toEqual([filtered]);
  expect(guard.summary().filterHits, '[AC-B3-06j#9#3]').toEqual(['amount']);
  expect(await guard.end(), '[AC-B3-06j#9#3]').toEqual([]);
});
