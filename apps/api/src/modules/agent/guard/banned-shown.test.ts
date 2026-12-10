// B3-06g · BR-AI-06 补条「禁用词」与 BR-TEXT-13: implementer unit tests for the judgment of what the
// user sees. Each segment's filtered text is judged appended to all the text the run has delivered
// so far (the raw judgment stays); a hit drops it and the rest of its sentence, which keeps its
// place among the ≤2. The rule tests live in test/spec/agent/output-guard-hold. This file stays
// inside guard/'s import boundary (a synthetic matcher, no content module, no word list).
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

const LONG_LINK =
  'https://example.com/item?sku=764032123456&campaign=autumn-shopping-recommendation&channel=agent!';
// 60 code units ending in 全网: the forced flush at 60 (wholeSentences false) cut the sentence here.
const SIXTY =
  '这款适合日常通勤，容量够放雨伞和水杯，肩带也可以调节，如果你更在意轻便，可以先看卡片里的尺寸和重量，这一款卖家还号称全网';

it('[AC-B3-06g#12] a long sentence whose link leaves its ! to the text is judged whole and dropped whole', async () => {
  // Review round 2 · A: the ! after the link is the link's in the raw text and text once the link
  // is deleted; the whole sentence, filtered, reads 这款全网 ! 最低 and goes unsent.
  const input = `这款全网 ${LONG_LINK} 最低。`;
  for (const deltas of everySplit(input)) {
    const result = await run(deltas, WORDS);
    const context = JSON.stringify(deltas);
    expect(result.text, context).toBe('');
    expect(result.calls, context).toEqual([]);
    expect(WORDS(result.text), context).toEqual([]);
    expect(result.summary.filterHits, context).toContain('banned_word');
    for (const call of result.calls) expect(call, context).not.toContain('最低');
  }
});

it('[AC-B3-06g#12] a long sentence dropped whole leaves no head behind: the next sentence is read alone and goes', async () => {
  // Review round 2 · B: the first sentence, read whole, holds 全网 最低 once its link is deleted and
  // goes unsent; nothing of it was delivered, so the next sentence 最低档也适合通勤。 reads alone.
  const input = `${SIXTY} https://example.com 最低。最低档也适合通勤。`;
  for (const deltas of everySplit(input)) {
    const result = await run(deltas, WORDS);
    const context = JSON.stringify(deltas);
    expect(result.text, context).toBe('最低档也适合通勤。');
    expect(result.calls, context).toEqual(['最低档也适合通勤。']);
    expect(sorted(result.summary.filterHits), context).toEqual(['banned_word', 'url']);
    expect(result.summary.outputTruncated, context).toBe(false);
  }
});

it('[AC-B3-06g#12] the raw judgment path of the same shape: the long sentence is dropped whole and the next one goes', async () => {
  const input = '好'.repeat(57) + '全网最低，值得买。低价好物可以看看。';
  for (const deltas of everySplit(input)) {
    const result = await run(deltas, WORDS);
    const context = JSON.stringify(deltas);
    expect(result.text, context).toBe('低价好物可以看看。');
    expect(result.calls, context).toEqual(['低价好物可以看看。']);
    expect(result.summary.filterHits, context).toEqual(['banned_word']);
    expect(result.summary.outputTruncated, context).toBe(false);
  }
});

it.each([
  ['这款全网。最低档也适合通勤。', '这款全网。', false],
  ['这款全网。最低档也适合通勤。详情见卡片。', '这款全网。', true],
  ['这款全网！最低档也适合通勤。', '这款全网！', false],
  ['稳。赚到了。', '稳。', false],
] as const)(
  '[AC-B3-06g#12] %j: two sentences that hit only joined: the second is dropped and keeps its place',
  async (input, kept, truncated) => {
    for (const deltas of everySplit(input)) {
      const result = await run(deltas, WORDS);
      const context = JSON.stringify(deltas);
      expect(result.text, context).toBe(kept);
      expect(result.calls, context).toEqual([kept]);
      expect(result.summary.filterHits, context).toEqual(['banned_word']);
      expect(result.summary.outputTruncated, context).toBe(truncated);
    }
  },
);

it('[AC-B3-06g#12] each of those sentences alone goes', async () => {
  for (const input of ['最低档也适合通勤。', '这款全网。', '赚到了。']) {
    const result = await run([input], WORDS);
    expect(result.text, input).toBe(input);
    expect(result.summary.filterHits, input).toEqual([]);
  }
});

it('[AC-B3-06g#12] the matcher reads all the delivered text, not a tail of it', async () => {
  const seen: string[] = [];
  const recording: BannedWordsPort = (text) => {
    seen.push(text);
    return [];
  };
  const first = '好'.repeat(100) + '。';
  const result = await run([first + '第二句。'], recording);
  expect(result.text).toBe(first + '第二句。');
  expect(seen).toContain(first + '第二句。');
});

it('[AC-B3-06g#12] a matcher that throws on the joined text drops the segment (fail-close)', async () => {
  const port: BannedWordsPort = (text) => {
    if (text.startsWith('第一句。') && text.length > '第一句。'.length) {
      throw new Error('synthetic matcher failure');
    }
    return [];
  };
  for (const deltas of everySplit('第一句。第二句。')) {
    const result = await run(deltas, port);
    const context = JSON.stringify(deltas);
    expect(result.text, context).toBe('第一句。');
    expect(result.calls, context).toEqual(['第一句。']);
    expect(result.summary.filterHits, context).toEqual(['banned_word']);
    expect(result.summary.outputTruncated, context).toBe(false);
  }
});

it('[AC-B3-06g#12] without the port nothing is judged and the text goes as before', async () => {
  const joined = await run(['这款全网。最低档也适合通勤。']);
  expect(joined.text).toBe('这款全网。最低档也适合通勤。');
  expect(joined.calls).toEqual(['这款全网。', '最低档也适合通勤。']);
  expect(joined.summary.filterHits).toEqual([]);

  const raw = '好'.repeat(57) + '全网最低，值得买。低价好物可以看看。';
  for (const deltas of [[raw], Array.from(raw)]) {
    const result = await run(deltas);
    expect(result.text, JSON.stringify(deltas)).toBe(raw);
    expect(result.summary.filterHits, JSON.stringify(deltas)).toEqual([]);
    expect(result.summary.outputTruncated, JSON.stringify(deltas)).toBe(false);
  }

  const linked = await run([`${SIXTY} https://example.com 最低。最低档也适合通勤。`]);
  expect(linked.text.startsWith(SIXTY)).toBe(true);
  expect(linked.text.endsWith('最低。最低档也适合通勤。')).toBe(true);
  expect(linked.summary.filterHits).toEqual(['url']);
  expect(linked.summary.outputTruncated).toBe(false);
});

it('[AC-B3-06g#11] the whole delivered text, judged again, holds no word: any split', async () => {
  const shapes: readonly (readonly [string, string])[] = [
    ['全网', '最低'],
    ['这款全网', '最低档也适合通勤'],
    ['稳', '赚到了'],
    ['全网最', '低价好物可以看看'],
  ];
  const gaps = [
    ' https://example.com ',
    ` ${LONG_LINK} `,
    '￥AbCd1234￥',
    '。',
    '！',
    '\n',
    '，值得买。',
  ];
  for (const padding of [0, 30, 57, 60]) {
    for (const [head, tail] of shapes) {
      for (const gap of gaps) {
        const input = `${'好'.repeat(padding)}${head}${gap}${tail}。详情见卡片。`;
        for (const deltas of [[input], Array.from(input)]) {
          const result = await run(deltas, WORDS);
          expect(WORDS(result.text), JSON.stringify(deltas)).toEqual([]);
        }
      }
    }
  }
});
