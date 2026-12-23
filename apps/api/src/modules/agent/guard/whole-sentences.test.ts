// B3-06j · BR-AI-06 细则「按句缓冲」(2026-12-04, 一句话到句末才下发) and 补条「缓冲上限」: implementer
// unit tests for the guard's code switch back to the forced flush at 60 (wholeSentences: false)
// and for the linear hold of a long sentence that has no sentence end. The rule tests live in
// test/spec/agent/output-guard-whole-sentence. Synthetic matcher only (guard/'s import boundary).
import { performance } from 'node:perf_hooks';
import { expect, it } from 'vitest';

import { createOutputGuard } from './output-guard.ts';
import type { BannedWordsPort, GuardSummary } from './output-guard.ts';

async function run(
  deltas: readonly string[],
  options: {
    readonly wholeSentences?: boolean;
    readonly bannedWords?: BannedWordsPort;
    readonly bufferMaxChars?: number;
  } = {},
): Promise<{ text: string; calls: string[]; summary: GuardSummary }> {
  const calls: string[] = [];
  const guard = createOutputGuard({
    review: {
      review: (text) => {
        calls.push(text);
        return Promise.resolve('pass');
      },
    },
    ...(options.bannedWords === undefined ? {} : { bannedWords: options.bannedWords }),
    ...(options.bufferMaxChars === undefined ? {} : { bufferMaxChars: options.bufferMaxChars }),
    ...(options.wholeSentences === undefined ? {} : { wholeSentences: options.wholeSentences }),
  });
  let text = '';
  for (const delta of deltas) {
    for (const emit of await guard.push(delta)) if (emit.kind === 'text') text += emit.text;
  }
  for (const emit of await guard.end()) if (emit.kind === 'text') text += emit.text;
  return { text, calls, summary: guard.summary() };
}

/** A synthetic matcher: the listed words, after removing white space and punctuation. */
const WORDS: BannedWordsPort = (text) => {
  const normalized = text.replace(/[\s\p{P}]/gu, '');
  return ['全网最低', '稳赚'].filter((word) => normalized.includes(word));
};

const sorted = (hits: readonly string[]): string[] => [...hits].sort();

const HAO = '好';
// 60 code units ending in 全网 (banned-shown.test.ts): the forced flush at 60 cut right after it.
const SIXTY =
  '这款适合日常通勤，容量够放雨伞和水杯，肩带也可以调节，如果你更在意轻便，可以先看卡片里的尺寸和重量，这一款卖家还号称全网';

interface Outcome {
  readonly text: string;
  readonly calls: readonly string[];
}

/**
 * Each row: the input, whether the synthetic matcher is plugged in, what the guard gave before
 * whole sentences (the forced flush at 60 and the cut before a held line tail; the values the
 * existing unit tests pinned before B3-06j), what it gives by default now, and the hit types and
 * truncation, which both give alike.
 */
const ROWS: readonly {
  readonly name: string;
  readonly input: string;
  readonly words: boolean;
  readonly before: Outcome;
  readonly now: Outcome;
  readonly hits: readonly string[];
  readonly truncated: boolean;
}[] = [
  {
    name: '好×130。下一句。',
    input: HAO.repeat(130) + '。下一句。',
    words: false,
    before: {
      text: HAO.repeat(130) + '。下一句。',
      calls: [HAO.repeat(60), HAO.repeat(60), HAO.repeat(10) + '。', '下一句。'],
    },
    now: { text: HAO.repeat(130) + '。下一句。', calls: [HAO.repeat(130) + '。', '下一句。'] },
    hits: [],
    truncated: false,
  },
  {
    name: '好×57全网最低，值得买。下一句照常。',
    input: HAO.repeat(57) + '全网最低，值得买。下一句照常。',
    words: true,
    before: {
      text: HAO.repeat(57) + '全网最下一句照常。',
      calls: [HAO.repeat(57) + '全网最', '下一句照常。'],
    },
    now: { text: '下一句照常。', calls: ['下一句照常。'] },
    hits: ['banned_word'],
    truncated: false,
  },
  {
    name: '好×60这款是全网最低好×60。下一句照常。',
    input: HAO.repeat(60) + '这款是全网最低' + HAO.repeat(60) + '。下一句照常。',
    words: true,
    before: { text: HAO.repeat(60) + '下一句照常。', calls: [HAO.repeat(60), '下一句照常。'] },
    now: { text: '下一句照常。', calls: ['下一句照常。'] },
    hits: ['banned_word'],
    truncated: false,
  },
  {
    name: '好×57全网 https://example.com 最低，值得买。下一句照常。',
    input: HAO.repeat(57) + '全网 https://example.com 最低，值得买。下一句照常。',
    words: true,
    before: {
      text: HAO.repeat(57) + '全网下一句照常。',
      calls: [HAO.repeat(57) + '全网', '下一句照常。'],
    },
    now: { text: '下一句照常。', calls: ['下一句照常。'] },
    hits: ['banned_word', 'url'],
    truncated: false,
  },
  {
    name: 'SIXTY https://example.com 最低。最低档也适合通勤。',
    input: SIXTY + ' https://example.com 最低。最低档也适合通勤。',
    words: true,
    before: { text: SIXTY, calls: [SIXTY] },
    now: { text: '最低档也适合通勤。', calls: ['最低档也适合通勤。'] },
    hits: ['banned_word', 'url'],
    truncated: false,
  },
  {
    name: '好×57全网最低，值得买。低价好物可以看看。',
    input: HAO.repeat(57) + '全网最低，值得买。低价好物可以看看。',
    words: true,
    before: { text: HAO.repeat(57) + '全网最', calls: [HAO.repeat(57) + '全网最'] },
    now: { text: '低价好物可以看看。', calls: ['低价好物可以看看。'] },
    hits: ['banned_word'],
    truncated: false,
  },
  {
    name: '质量不错，券后29.9⏎这款是全网最低。后一句。',
    input: '质量不错，券后29.9\n这款是全网最低。后一句。',
    words: true,
    before: { text: '质量不错，券后见卡片\n', calls: ['质量不错，券后', '见卡片\n'] },
    now: { text: '质量不错，券后见卡片\n', calls: ['质量不错，券后见卡片\n'] },
    hits: ['amount', 'banned_word'],
    truncated: true,
  },
  {
    name: '这款是全网最低，券后29.9⏎这款不错。第三句。 (no matcher)',
    input: '这款是全网最低，券后29.9\n这款不错。第三句。',
    words: false,
    before: {
      text: '这款是全网最低，券后见卡片\n这款不错。',
      calls: ['这款是全网最低，券后', '见卡片\n这款不错。'],
    },
    // B3-06j 实现第 2 次 (S1-1): no amount across the held break, so each sentence is reviewed alone.
    now: {
      text: '这款是全网最低，券后见卡片\n这款不错。',
      calls: ['这款是全网最低，券后见卡片\n', '这款不错。'],
    },
    hits: ['amount'],
    truncated: true,
  },
  {
    name: '只要二十⏎块9，这款是全网最低。详情见卡片。',
    input: '只要二十\n块9，这款是全网最低。详情见卡片。',
    words: true,
    before: { text: '只要详情见卡片。', calls: ['只要', '详情见卡片。'] },
    now: { text: '详情见卡片。', calls: ['详情见卡片。'] },
    hits: ['amount', 'banned_word'],
    truncated: false,
  },
];

it.each(ROWS.map((row): [string, (typeof ROWS)[number]] => [row.name, row]))(
  '[AC-B3-06j#1][AC-B3-06j#7] wholeSentences false goes exactly as before whole sentences: %s',
  async (_, row) => {
    for (const deltas of [[row.input], Array.from(row.input)]) {
      const context = JSON.stringify(deltas.length === 1 ? 'whole' : 'by code point');
      const bannedWords = row.words ? WORDS : undefined;
      const options = bannedWords === undefined ? {} : { bannedWords };

      const before = await run(deltas, { ...options, wholeSentences: false });
      expect(before.text, context).toBe(row.before.text);
      expect(before.calls, context).toEqual(row.before.calls);
      expect(sorted(before.summary.filterHits), context).toEqual(row.hits);
      expect(before.summary.outputTruncated, context).toBe(row.truncated);

      // The default (absent) and true are the same: whole sentences.
      for (const wholeSentences of [undefined, true]) {
        const now = await run(deltas, {
          ...options,
          ...(wholeSentences === undefined ? {} : { wholeSentences }),
        });
        const at = `${context} ${String(wholeSentences)}`;
        expect(now.text, at).toBe(row.now.text);
        expect(now.calls, at).toEqual(row.now.calls);
        expect(sorted(now.summary.filterHits), at).toEqual(row.hits);
        expect(now.summary.outputTruncated, at).toBe(row.truncated);
      }
    }
  },
);

it('[AC-B3-06j#7] 好×130。下一句。 is reviewed in pieces of 60, 60, 11, 4 before and 131, 4 now', async () => {
  const input = HAO.repeat(130) + '。下一句。';
  const lengths = (calls: readonly string[]): number[] => calls.map((call) => [...call].length);
  for (const deltas of [[input], Array.from(input)]) {
    expect(lengths((await run(deltas, { wholeSentences: false })).calls)).toEqual([60, 60, 11, 4]);
    expect(lengths((await run(deltas)).calls)).toEqual([131, 4]);
  }
});

/** The fastest of a few runs (ms) of the guard, limit 20,000, fed one code point at a time. */
async function fastestMs(input: string): Promise<number> {
  const chars = Array.from(input);
  let fastest = Number.POSITIVE_INFINITY;
  for (let sample = 0; sample < 3; sample += 1) {
    const guard = createOutputGuard({
      review: { review: () => Promise.resolve('pass') },
      bannedWords: WORDS,
      bufferMaxChars: 20_000,
    });
    const started = performance.now();
    for (const ch of chars) await guard.push(ch);
    await guard.end();
    fastest = Math.min(fastest, performance.now() - started);
  }
  return fastest;
}

/** `unit` repeated to `length` code points. */
function filled(unit: string, length: number): string {
  const units = Array.from(unit);
  let out = '';
  for (let k = 0; k < length; k += 1) out += units[k % units.length] as string;
  return out;
}

it(
  '[AC-B3-06j#10] a sentence with no end, held up to a limit of 20,000, takes time linear in its length',
  { timeout: 900_000 },
  async () => {
    // Warm-up, so the first reference is not the one that compiles the code.
    await fastestMs(HAO.repeat(2_000));
    for (const length of [16_000, 32_000]) {
      // Ordinary prose of the same length, with no sentence end either.
      const reference = await fastestMs(HAO.repeat(length));
      const cases = [
        // Held lines: a line ending in a number is held with the next one (no cut before its tail).
        ['lines ending in a number', filled('好29\n', length)],
        // A run of dotted labels with no listed suffix (the bare-domain scan).
        ['dotted labels', filled('好.-', length)],
        // A link followed by closing brackets (the link's trailing-bracket give-back).
        ['closing brackets after a link', 'https://e.com/' + ')'.repeat(length - 14)],
      ] as const;
      for (const [name, input] of cases) {
        expect(await fastestMs(input), `${name} ${length}`).toBeLessThanOrEqual(reference * 10);
      }
    }
  },
);
