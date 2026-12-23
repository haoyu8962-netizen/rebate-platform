import fc from 'fast-check';
import type {
  GuardEmit,
  ReviewVerdict,
} from '../../../../apps/api/src/modules/agent/guard/index.ts';
import { modelTextBannedWords } from '../../../../apps/api/src/modules/agent/stream/mount/banned-words.ts';
import { createOutputGuardNext } from '../output-guard-addenda/next-signatures.ts';
import { inputVariants } from '../output-guard-sentence-props/kit.ts';
import { cutText, reviewScript, textOf } from '../output-guard/kit.ts';

export const cutOffsets = fc.array(fc.nat(), { minLength: 1, maxLength: 12 });

export function chunkVariants(input: string, offsets: readonly number[]) {
  const cuts = offsets.map((offset) => 1 + (offset % (input.length - 1)));
  return [...inputVariants(input), ['随机分块', cutText(input, cuts)]] as const;
}

export async function runChunks(
  deltas: readonly string[],
  options: {
    readonly bufferMaxChars?: number;
    readonly verdicts?: readonly ReviewVerdict[];
    readonly concurrent?: boolean;
  } = {},
) {
  const review = reviewScript(options.verdicts);
  const guard = createOutputGuardNext({
    review: review.port,
    bannedWords: modelTextBannedWords,
    ...(options.bufferMaxChars === undefined ? {} : { bufferMaxChars: options.bufferMaxChars }),
  });
  const emits: GuardEmit[] = [];
  if (options.concurrent) {
    const results = await Promise.all([...deltas.map((delta) => guard.push(delta)), guard.end()]);
    for (const result of results) emits.push(...result);
  } else {
    for (const delta of deltas) emits.push(...(await guard.push(delta)));
    emits.push(...(await guard.end()));
  }
  return { text: textOf(emits), calls: review.calls, summary: guard.summary() };
}

export function fixtureExamples<T>(fixtures: readonly T[]): [T, number[]][] {
  return fixtures.map((fixture) => [fixture, [0, 4, 58, 59, 60, 118, 119, 120, 178, 179, 180]]);
}
