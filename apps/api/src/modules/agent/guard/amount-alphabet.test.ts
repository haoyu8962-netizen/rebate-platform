// B3-06g · BR-AI-06 细则「按句缓冲」与补条「换行」「价格区间」: implementer property tests for the one
// amount reading shared by the filter and the sentence buffer. (a) Every character of every amount
// hit is in the amount alphabet the filter exports, so a hit is a run of alphabet characters. (b)
// The buffer, holding only the trailing alphabet run, never puts a segment boundary strictly inside
// a hit of the whole text, however the text is chunked. The rule tests live in
// test/spec/agent/output-guard-hold. fast-check is not a dependency of @couli/api, so the texts
// come from a fixed-seed generator (the same mulberry32 as line-join-blocks.test.ts).
import { expect, it } from 'vitest';

import { createSentenceBuffer } from './buffer.ts';
import { CN_NUMERALS, filterSegment, isAmountAlphabet, riskSpans } from './filter.ts';
import { createOutputGuard } from './output-guard.ts';

/** Fixed-seed PRNG (mulberry32), so every run checks the same sample. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Whole amounts of every kind the filter reads, and their pieces, so that generated texts also
// form amounts across atoms.
const AMOUNTS = [
  '29.9元',
  '29块9',
  '1,299元',
  '1,000-2,000元',
  '100 - 200元',
  '¥29',
  '￥ 29.9',
  '¥1,299',
  '满100减20',
  '满 100 减 20',
  '立减20',
  '到手29',
  '返15元',
  '省10块',
  '券 20',
  '85折',
  '50%',
  '50％',
  '叁元',
  '二十九块五',
  '十到二十元',
  '十-二十元',
  '壹佰~贰佰元',
  '貳拾圓',
  '三十塊',
  '两万元',
  '1万5千元',
  '30毛',
  '15角',
  '29 元 5',
  '２９元',
  '８.５折',
  '１，０００元',
  '100－200元',
  '100～200元',
  '100至200元',
  '29 元',
  '29 元',
  '①元',
  '¼元',
  '𝟗元',
  // Supplementary-plane digits (two UTF-16 units each, NFKC a digit): bold, double-struck,
  // sans-serif bold and monospace forms.
  '𝟐𝟗.𝟗元',
  '¥𝟐𝟗',
  '到手𝟐𝟗',
  '𝟏𝟎𝟎-𝟐𝟎𝟎元',
  '𝟗块𝟗',
  '𝟘𝟡元',
  '𝟱折',
  '满𝟭𝟬𝟬减𝟮𝟬',
  '𝟸𝟿 元',
] as const;
const PIECES = [
  '1',
  '29',
  '2,000',
  '0',
  '十',
  '叁',
  '万',
  '¥',
  '￥',
  '.',
  '．',
  ',',
  '元',
  '块',
  '折',
  '%',
  '-',
  '~',
  '到',
  '至',
  '－',
  '立减',
  '到手',
  '返',
  '省',
  '减',
  '券',
  '满',
  ' ',
  '\t',
  '　',
  ' ',
  '\n',
  '\r\n',
  '\n  ',
  ' \n',
  '\n\n',
  '𝟗',
  '𝟎',
  '𝟐𝟗',
  '𝟘',
  '𝟵',
  '𝟶',
] as const;
const PRICE_WORDS = [
  '券后',
  '到手价',
  '原价',
  '售价',
  '现价',
  '特价',
  '价格',
  '低至',
  '仅需',
  '价格：',
  '原价: ',
] as const;
const PROSE = ['好的，', '很划算', '包邮', '。', '看看', '这款', '第', '件', 'abc', 'ver'] as const;
// Links start after a space: a domain glued to CJK text by - or . is matched from the CJK text on,
// which the buffer cannot see before the suffix arrives (the filter still deletes the later part).
const LINKS = [' jd.com/a12', ' https://a.cn/x?id=12', ' www.x.cn', '看 abc12'] as const;
const ATOMS: readonly (readonly string[])[] = [AMOUNTS, PIECES, PRICE_WORDS, PROSE, LINKS];

/** A text of 1 to 12 atoms, each kind about equally likely. */
function generate(next: () => number): string {
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T;
  let text = '';
  const count = 1 + Math.floor(next() * 12);
  for (let n = 0; n < count; n += 1) text += pick(pick(ATOMS));
  return text;
}

const amountSpans = (text: string) => riskSpans(text).filter((span) => span.kind === 'amount');

const BLOCKS = ['\n', '\r\n', '\r', '\n\n', '\n \n', '\n  ', ' \n', '　\n　', '\t\r\n\r\n '];
// A character after which the filter reads a break block as absent (a number tail).
const TAIL = new RegExp(`^[\\p{Nd}.．\\p{Sc}${CN_NUMERALS}]$`, 'u');

/** The code point that ends right before `at` ('' at the start). */
function codePointBefore(text: string, at: number): string {
  return Array.from(text.slice(Math.max(0, at - 2), at)).pop() ?? '';
}

/**
 * `text` with a break block inserted at one line-tail position inside an amount hit, if any. The
 * positions are code point boundaries, so a supplementary digit (𝟗) is a line tail as a whole.
 */
function withBlock(text: string, next: () => number): string {
  const positions: number[] = [];
  for (const span of amountSpans(text)) {
    for (let at = span.start + 1; at < span.end; at += 1) {
      const unit = text.charCodeAt(at);
      if (unit >= 0xdc00 && unit <= 0xdfff) continue;
      if (TAIL.test(codePointBefore(text, at))) positions.push(at);
    }
  }
  if (positions.length === 0) return text;
  const at = positions[Math.floor(next() * positions.length)] as number;
  const block = BLOCKS[Math.floor(next() * BLOCKS.length)] as string;
  return text.slice(0, at) + block + text.slice(at);
}

it(
  '[AC-B3-06g#1] every character of every amount hit is in the exported amount alphabet',
  { timeout: 900_000 },
  () => {
    const next = random(0xa1fa);
    const texts: string[] = [...AMOUNTS, ...AMOUNTS.map((amount) => `只要${amount}包邮。`)];
    for (let n = 0; n < 4000; n += 1) texts.push(withBlock(generate(next), next));
    let hits = 0;
    for (const text of texts) {
      for (const span of amountSpans(text)) {
        hits += 1;
        for (const ch of text.slice(span.start, span.end)) {
          expect(isAmountAlphabet(ch), `${JSON.stringify(text)} ${JSON.stringify(ch)}`).toBe(true);
        }
      }
    }
    // The sample is not vacuous: every whole amount is a hit, and many generated ones are.
    for (const amount of AMOUNTS) expect(amountSpans(amount).length, amount).toBeGreaterThan(0);
    expect(hits).toBeGreaterThan(2000);
    // Price words and prose are not in it.
    for (const ch of ['价', '格', '后', '好', '，', '。', 'a', ':']) {
      expect(isAmountAlphabet(ch), ch).toBe(false);
    }
  },
);

/** Segments of `deltas` through a fresh buffer. */
function segmentsOf(deltas: readonly string[]): string[] {
  const buffer = createSentenceBuffer();
  return [...deltas.flatMap((delta) => buffer.push(delta)), ...buffer.end()];
}

/** `text` cut at random UTF-16 offsets (a lone surrogate half may end a delta). */
function randomChunks(text: string, next: () => number): string[] {
  const deltas: string[] = [];
  let at = 0;
  while (at < text.length) {
    const size = 1 + Math.floor(next() * 7);
    deltas.push(text.slice(at, at + size));
    at += size;
  }
  return deltas;
}

/** The first boundary strictly inside a hit of the whole text, or null. */
function splitHit(text: string, segments: readonly string[]): string | null {
  const spans = riskSpans(text);
  let boundary = 0;
  for (const segment of segments.slice(0, -1)) {
    boundary += segment.length;
    for (const span of spans) {
      if (span.start < boundary && boundary < span.end) {
        return `${span.kind} ${JSON.stringify(text.slice(span.start, span.end))} cut at ${boundary}`;
      }
    }
  }
  return null;
}

it(
  '[AC-B3-06g#5] no segment boundary falls inside a hit, whole, per code point or chunked',
  { timeout: 900_000 },
  () => {
    const next = random(0xb0dd);
    const texts: string[] = [];
    for (let n = 0; n < 1500; n += 1) {
      const text = withBlock(withBlock(generate(next), next), next);
      texts.push(text);
      // Prefixes that put the forced flush at the 60th code point at random places, and inside a hit.
      texts.push('好'.repeat(Math.floor(next() * 60)) + text);
      const spans = riskSpans(text);
      const span = spans[Math.floor(next() * spans.length)];
      if (span !== undefined) {
        const at = span.start + Math.floor(next() * (span.end - span.start + 1));
        const before = Array.from(text.slice(0, at)).length;
        if (before <= 60) texts.push('好'.repeat(60 - before) + text);
      }
    }
    let cuts = 0;
    for (const text of texts) {
      for (const deltas of [[text], Array.from(text), randomChunks(text, next)]) {
        const segments = segmentsOf(deltas);
        const context = JSON.stringify(deltas);
        expect(segments.join(''), context).toBe(text);
        expect(splitHit(text, segments), context).toBeNull();
        cuts += segments.length - 1;
      }
    }
    expect(cuts).toBeGreaterThan(1000);
  },
);

/** The guard's delivered text for `deltas` (review passes everything). */
async function guarded(deltas: readonly string[]): Promise<string> {
  const guard = createOutputGuard({ review: { review: () => Promise.resolve('pass') } });
  let text = '';
  for (const delta of deltas) {
    for (const emit of await guard.push(delta)) if (emit.kind === 'text') text += emit.text;
  }
  for (const emit of await guard.end()) if (emit.kind === 'text') text += emit.text;
  return text;
}

it.each([
  ['只要𝟗\n元。', '只要𝟗元。'],
  ['只要𝟗\r\n元。', '只要𝟗元。'],
  ['只要𝟗\n\n元。', '只要𝟗元。'],
  ['只要𝟗 \n  元。', '只要𝟗元。'],
  ['只要𝟐𝟗.\n𝟗元。', '只要𝟐𝟗.𝟗元。'],
  ['只要𝟐\n𝟗.𝟗元。', '只要𝟐𝟗.𝟗元。'],
  ['券后𝟐𝟗\n.𝟗元。', '券后𝟐𝟗.𝟗元。'],
  ['约𝟏𝟎𝟎-\n𝟐𝟎𝟎元。', '约𝟏𝟎𝟎-𝟐𝟎𝟎元。'],
  ['约𝟏𝟎𝟎\n-𝟐𝟎𝟎元。', '约𝟏𝟎𝟎-𝟐𝟎𝟎元。'],
  ['只要𝟘\n𝟡元。', '只要𝟘𝟡元。'],
  // Unchanged: basic-plane digits.
  ['只要9\n元。', '只要9元。'],
  ['只要２\n９元。', '只要２９元。'],
])(
  '[AC-B3-06g#5] %j: a supplementary digit at a line end is a line tail, read by code point',
  async (input, sameLine) => {
    const expected = filterSegment(sameLine).text;
    // The whole-text filter reads the break as absent, as on one line.
    expect(filterSegment(input).text).toBe(expected);
    const splits = [[input], Array.from(input)];
    for (let cut = 1; cut < input.length; cut += 1) {
      splits.push([input.slice(0, cut), input.slice(cut)]);
    }
    for (const deltas of splits) {
      expect(await guarded(deltas), JSON.stringify(deltas)).toBe(expected);
    }
  },
);

it('[AC-B3-06g#5] the buffer holds a supplementary digit with its line break', () => {
  const buffer = createSentenceBuffer();
  const segments = [...buffer.push('只要𝟗\n元。'), ...buffer.end()];
  expect(segments).toEqual(['只要', '𝟗\n元。']);
  expect(filterSegment('只要𝟗\n元。').text).toBe('只要见卡片。');
});
