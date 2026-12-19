// B3-06f · BR-AI-06 补条「禁用词」: implementer unit tests for the sentence ends of a dropped
// sentence. A dropped sentence ends where the sentence buffer ends one (sentenceEnds, shared with
// the buffer's own judgment), a segment dropped as part of a banned sentence is dropped only up to
// its sentence end, and without the port nothing changes. The rule tests live in
// test/spec/agent/output-guard-sentence-props. This file stays inside guard/'s import boundary.
import { expect, it } from 'vitest';

import { sentenceEnds } from './buffer.ts';
import { createOutputGuard } from './output-guard.ts';
import type { BannedWordsPort, GuardSummary } from './output-guard.ts';

async function run(
  deltas: readonly string[],
  bannedWords?: BannedWordsPort,
): Promise<{ text: string; calls: string[]; summary: GuardSummary }> {
  const calls: string[] = [];
  const guard = createOutputGuard({
    review: {
      review: (text) => {
        calls.push(text);
        return Promise.resolve('pass');
      },
    },
    ...(bannedWords === undefined ? {} : { bannedWords }),
  });
  let text = '';
  for (const delta of deltas) {
    for (const emit of await guard.push(delta)) if (emit.kind === 'text') text += emit.text;
  }
  for (const emit of await guard.end()) if (emit.kind === 'text') text += emit.text;
  return { text, calls, summary: guard.summary() };
}

/** Whole, one code point at a time, and cut once at every UTF-16 offset. */
function everySplit(input: string): string[][] {
  const splits = [[input], Array.from(input)];
  for (let cut = 1; cut < input.length; cut += 1) {
    splits.push([input.slice(0, cut), input.slice(cut)]);
  }
  return splits;
}

/** A synthetic matcher: the listed words, after removing spaces and punctuation. */
const WORDS: BannedWordsPort = (text) => {
  const normalized = text.replace(/[\s\p{P}]/gu, '');
  return ['全网最低', '稳赚'].filter((word) => normalized.includes(word));
};

it.each([
  ['看 https://a.cn/x?y!z。', [20]],
  ['29.9\n这款不错。', [4, 9]],
  ['29\n块9包邮。', [7]],
  ['只要29. 好. 下', [7]],
  ['a!b?c；d\r\ne', [1, 3, 5, 7, 8]],
])('[AC-B3-06f#1] sentenceEnds(%j): the buffer judgment of sentence ends', (text, ends) => {
  expect(sentenceEnds(text)).toEqual(ends);
});

// B3-06g: the dropped sentence also records the filter's hit types in it (a link: url; an amount,
// with its price word in an earlier dropped segment of the sentence: amount).
const B = ['banned_word'];
const BU = ['banned_word', 'url'];
const AB = ['amount', 'banned_word'];

it.each([
  // An ASCII ? or ! inside a link ends no sentence.
  ['这款是全网最低，链接 https://example.com/item?sku=1。第二句。第三句。', '第二句。', true, BU],
  ['这款是全网最低，看 https://a.cn/x?a=1!b。第二句。', '第二句。', false, BU],
  ['这款是全网最低，链接 https://example.com/item?sku=1；这款不错。', '这款不错。', false, BU],
  // A `.` after a digit ends no sentence; one after other text before white space does.
  ['全网最低只要29. 第二句。第三句。', '第三句。', false, B],
  ['这款是全网最低. 可以看看。', ' 可以看看。', false, B],
  // A line ending in a number (kept by the buffer with the next line) still ends the drop there.
  ['这款是全网最低，券后29.9\n这款不错。', '这款不错。', false, AB],
  ['这款是全网最低，券后29.9\n这款不错。第三句。', '这款不错。', true, AB],
  ['这款是全网最低29\n这款不错。', '这款不错。', false, B],
  ['这款是全网最低，券后29.9\r\n这款不错。', '这款不错。', false, AB],
  ['这款是全网最低，链接 https://example.com/item?sku=123\n这款不错。', '这款不错。', false, BU],
  // One amount across the line break: both lines are one sentence and go together.
  ['这款是全网最低，只要29\n块9包邮。第二句。', '第二句。', false, AB],
  // Half-width ! and ? and the Chinese semicolon end the drop.
  ['这款是全网最低! 质量不错。', ' 质量不错。', false, B],
  ['这款是全网最低?第二句。', '第二句。', false, B],
  ['这款是全网最低；质量不错。第三句。', '质量不错。', true, B],
])(
  '[AC-B3-06f#20] [AC-B3-06g#10] %j: a dropped sentence ends at the buffer sentence end',
  async (input, kept, truncated, hits) => {
    for (const deltas of everySplit(input)) {
      const result = await run(deltas, WORDS);
      expect(result.text, JSON.stringify(deltas)).toBe(kept);
      expect(result.calls, JSON.stringify(deltas)).toEqual([kept]);
      expect([...result.summary.filterHits].sort(), JSON.stringify(deltas)).toEqual(hits);
      expect(result.summary.outputTruncated, JSON.stringify(deltas)).toBe(truncated);
    }
  },
);

it('[AC-B3-06f#20] the clean line before a banned one in the same segment still goes', async () => {
  const input = '质量不错，券后29.9\n这款是全网最低。后一句。';
  for (const deltas of everySplit(input)) {
    const result = await run(deltas, WORDS);
    expect(result.text, JSON.stringify(deltas)).toBe('质量不错，券后见卡片\n');
    expect(result.calls, JSON.stringify(deltas)).toEqual(['质量不错，券后见卡片\n']);
    expect(result.summary.filterHits, JSON.stringify(deltas)).toEqual(['amount', 'banned_word']);
    expect(result.summary.outputTruncated, JSON.stringify(deltas)).toBe(true);
  }
});

it.each([
  [
    '这款是全网最低，券后29.9\n这款不错。第三句。',
    '这款是全网最低，券后见卡片\n这款不错。',
    // B3-06j 实现第 2 次 (S1-1): no amount across the held break, each sentence reviewed alone.
    ['这款是全网最低，券后见卡片\n', '这款不错。'],
    true,
  ],
  ['看 https://example.com/a?b=1。第二句。第三句。', '看。第二句。', ['看。', '第二句。'], true],
])(
  '[AC-B3-06f#27] %j: without the port the guard goes as before',
  async (input, out, calls, truncated) => {
    for (const deltas of everySplit(input)) {
      const result = await run(deltas);
      expect(result.text, JSON.stringify(deltas)).toBe(out);
      expect(result.summary.filterHits, JSON.stringify(deltas)).not.toContain('banned_word');
      expect(result.summary.outputTruncated, JSON.stringify(deltas)).toBe(truncated);
    }
    expect((await run([input])).calls).toEqual(calls);
  },
);
