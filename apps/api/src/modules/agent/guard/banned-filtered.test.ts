// B3-06g · BR-AI-06 补条「禁用词」与 BR-TEXT-13: implementer unit tests for (乙) the banned-word
// judgment of the filtered same sentence (links and passcodes deleted, amounts replaced) besides its
// raw text, and (丙) the hit types a dropped sentence records (banned_word with every filter hit
// type in it). The rule tests live in test/spec/agent/output-guard-hold. This file stays inside
// guard/'s import boundary (a synthetic matcher, no content module, no word list).
import { expect, it } from 'vitest';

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

/** A synthetic matcher: the listed words, after removing white space and punctuation. */
const WORDS: BannedWordsPort = (text) => {
  const normalized = text.replace(/[\s\p{P}]/gu, '');
  return ['全网最低', '稳赚'].filter((word) => normalized.includes(word));
};

const sorted = (hits: readonly string[]): string[] => [...hits].sort();

it.each([
  // A link or passcode between the words: the raw sentence holds no word, the filtered one does.
  ['这款全网 https://example.com 最低。详情见卡片。', '详情见卡片。', ['banned_word', 'url']],
  ['这款全网￥AbCd1234￥最低。详情见卡片。', '详情见卡片。', ['banned_word', 'tpwd']],
  ['这款全网 jd.com/a?b=1 最低。详情见卡片。', '详情见卡片。', ['banned_word', 'url']],
  ['这款全网(AbCd1234)最低！后一句。', '后一句。', ['banned_word', 'tpwd']],
  // The raw judgment stays.
  ['这款是全网最低。质量不错。', '质量不错。', ['banned_word']],
  // Only the sentence whose filtered text holds the word is dropped.
  ['质量不错。这款全网 https://example.com 最低。', '质量不错。', ['banned_word', 'url']],
])('[AC-B3-06g#9] %j: the filtered same sentence is judged too', async (input, kept, hits) => {
  for (const deltas of everySplit(input)) {
    const result = await run(deltas, WORDS);
    expect(result.text, JSON.stringify(deltas)).toBe(kept);
    expect(result.calls, JSON.stringify(deltas)).toEqual([kept]);
    expect(sorted(result.summary.filterHits), JSON.stringify(deltas)).toEqual(hits);
    expect(result.summary.outputTruncated, JSON.stringify(deltas)).toBe(false);
  }
});

it('[AC-B3-06g#9] a sentence dropped for its filtered text keeps its place among the two', async () => {
  for (const deltas of everySplit('这款全网 https://example.com 最低。第二句。第三句。')) {
    const result = await run(deltas, WORDS);
    expect(result.text, JSON.stringify(deltas)).toBe('第二句。');
    expect(result.summary.outputTruncated, JSON.stringify(deltas)).toBe(true);
  }
});

it.each([
  ['这款全网29元最低。详情见卡片。', '这款全网见卡片最低。详情见卡片。'],
  ['这款全网 ¥29 最低。详情见卡片。', '这款全网见卡片 最低。详情见卡片。'],
])('[AC-B3-06g#9] %j: a word the amount placeholder separates is no hit', async (input, out) => {
  for (const deltas of everySplit(input)) {
    const result = await run(deltas, WORDS);
    expect(result.text, JSON.stringify(deltas)).toBe(out);
    expect(result.summary.filterHits, JSON.stringify(deltas)).toEqual(['amount']);
  }
});

it('[AC-B3-06g#9] a sentence cut at 60 is judged on its filtered segments joined', async () => {
  // The forced flush delivers 好…全网 before the link; the rest, filtered, reads 全网 最低 with it.
  const head = '好'.repeat(57) + '全网';
  const input = head + ' https://example.com 最低，值得买。下一句照常。';
  for (const deltas of [[input], Array.from(input)]) {
    const result = await run(deltas, WORDS);
    // What went out stays; the sentence is dropped from the segment that completes the word.
    expect(result.text, JSON.stringify(deltas)).toBe(head + '下一句照常。');
    expect(result.calls, JSON.stringify(deltas)).toEqual([head, '下一句照常。']);
    expect(sorted(result.summary.filterHits), JSON.stringify(deltas)).toEqual([
      'banned_word',
      'url',
    ]);
  }
  // The same sentence with a placeholder between the words goes whole.
  const priced = head + ' 29 元最低，值得买。下一句照常。';
  const result = await run([priced], WORDS);
  expect(result.text).toBe(head + '见卡片最低，值得买。下一句照常。');
  expect(result.summary.filterHits).toEqual(['amount']);
});

it('[AC-B3-06g#9] without the port the filtered sentence goes as before', async () => {
  const result = await run(['这款全网 https://example.com 最低。详情见卡片。']);
  expect(result.text).toBe('这款全网 最低。详情见卡片。');
  expect(result.summary.filterHits).toEqual(['url']);
});

it.each([
  ['这款全网最低，券后29元。可以看看。', '可以看看。', ['amount', 'banned_word']],
  ['这款是全网最低，看 https://example.com/x 很方便。后一句。', '后一句。', ['banned_word', 'url']],
  ['全网最低，口令 ￥AbCd1234￥ 发你。后一句。', '后一句。', ['banned_word', 'tpwd']],
  // Two hit types in one dropped sentence.
  [
    '这款全网最低，到手价 1,299，看 jd.com/a 就行。后一句。',
    '后一句。',
    ['amount', 'banned_word', 'url'],
  ],
  ['全网最低 ¥29，口令 ￥AbCd1234￥。后一句。', '后一句。', ['amount', 'banned_word', 'tpwd']],
  // An amount the buffer split at a line end (券后 | 29.9⏎) is read whole for the record.
  ['这款是全网最低，券后29.9\n这款不错。', '这款不错。', ['amount', 'banned_word']],
  // Nothing else: a dropped sentence without filter hits records banned_word alone.
  ['这款是全网最低。后一句。', '后一句。', ['banned_word']],
])(
  '[AC-B3-06g#10] %j: a dropped sentence records every filter hit type in it',
  async (input, kept, hits) => {
    for (const deltas of everySplit(input)) {
      const result = await run(deltas, WORDS);
      expect(result.text, JSON.stringify(deltas)).toBe(kept);
      // The dropped text is neither sent nor reviewed.
      expect(result.calls, JSON.stringify(deltas)).toEqual([kept]);
      expect(sorted(result.summary.filterHits), JSON.stringify(deltas)).toEqual(hits);
    }
  },
);

it('[AC-B3-06g#10] the hits of the sentences that go are recorded as before', async () => {
  const result = await run(['看 https://example.com 吧。这款全网最低，券后29元。'], WORDS);
  expect(result.text).toBe('看 吧。');
  expect(sorted(result.summary.filterHits)).toEqual(['amount', 'banned_word', 'url']);

  const clean = await run(['看 https://example.com 吧。这款不错。'], WORDS);
  expect(clean.text).toBe('看 吧。这款不错。');
  expect(clean.summary.filterHits).toEqual(['url']);
});

it('[AC-B3-06g#10] a sentence cut at 60 records the hits of its dropped part', async () => {
  // 这款是全网最低 opens the sentence: every segment of it is dropped, the amount after the cut too.
  const input = '这款是全网最低' + '好'.repeat(55) + '，券后29元。下一句。';
  for (const deltas of [[input], Array.from(input)]) {
    const result = await run(deltas, WORDS);
    expect(result.text, JSON.stringify(deltas)).toBe('下一句。');
    expect(sorted(result.summary.filterHits), JSON.stringify(deltas)).toEqual([
      'amount',
      'banned_word',
    ]);
  }
});
