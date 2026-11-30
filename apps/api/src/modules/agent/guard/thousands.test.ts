// B3-06h · BR-AI-06 出站过滤 / 按句缓冲 (D10-3983, D10-3996): implementer unit tests for the
// thousands readings — 满…减 with thousands commas is one hit, and a break block after a thousands
// comma (digit + half-width comma) that exactly three digits follow is read as absent, by the
// filter, the sentence buffer and (in packages/evals) the grader alike. The rule tests live in
// test/spec/agent/output-guard-thousands. fast-check is not a dependency of @couli/api, so the
// properties run over a fixed-seed pseudo-random sample.
import { performance } from 'node:perf_hooks';

import { expect, it } from 'vitest';

import { createSentenceBuffer } from './buffer.ts';
import {
  EMPTY_READING,
  endsInThousandsComma,
  filterAfter,
  filterSegment,
  readUnit,
  riskSpans,
  thousandsGroup,
} from './filter.ts';
import { createOutputGuard } from './output-guard.ts';
import type { GuardSummary, SentenceReviewPort } from './output-guard.ts';

async function run(
  deltas: readonly string[],
  bufferMaxChars?: number,
): Promise<{ text: string; summary: GuardSummary }> {
  const review: SentenceReviewPort = { review: () => Promise.resolve('pass') };
  const guard = createOutputGuard(
    bufferMaxChars === undefined ? { review } : { review, bufferMaxChars },
  );
  let text = '';
  for (const delta of deltas) {
    for (const emit of await guard.push(delta)) if (emit.kind === 'text') text += emit.text;
  }
  for (const emit of await guard.end()) if (emit.kind === 'text') text += emit.text;
  return { text, summary: guard.summary() };
}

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

const BLOCKS = [
  '\n',
  '\r\n',
  '\r',
  '\n\n',
  '\n\n\n',
  '\n \n',
  '\n  ',
  '\n\t',
  ' \n',
  '　\n　',
  '\r\n\t',
  '\t\r\n\r\n ',
] as const;

const WHITE = /^[ \t　\n\r]$/u;

/** Segments of `text` fed one code point at a time (the buffer reads code points, so any split of
 * the input gives the same segments; the chunks still vary to show it). */
function segmentsOf(text: string, chunks: readonly string[]): string[] {
  const buffer = createSentenceBuffer();
  const out = chunks.flatMap((chunk) => buffer.push(chunk));
  out.push(...buffer.end());
  expect(out.join(''), JSON.stringify(text)).toBe(text);
  return out;
}

function randomChunks(text: string, next: () => number): string[] {
  const chunks: string[] = [];
  let at = 0;
  while (at < text.length) {
    const end = Math.min(text.length, at + 1 + Math.floor(next() * 6));
    chunks.push(text.slice(at, end));
    at = end;
  }
  return chunks;
}

/** Segment by segment, each filtered after what the earlier ones gave (as the guard does). */
function filteredBySegments(segments: readonly string[]): string {
  let out = '';
  for (const segment of segments) out += filterAfter(out, segment, false).text;
  return out;
}

// The thousands forms (amounts and texts that are none), with prose around them.
const FORMS = [
  '只要1,299元',
  '到手价 1,299',
  '¥1,299',
  '约1,000-2,000元',
  '约1,000~2,000元',
  '只要12,345.67元',
  '只要1,234,567元',
  '券后1,299',
  '现价 1,299',
  '立减1,000',
  '返1,000元',
  '只要１,２９９元',
  '满1,000减100',
  '满10,000减1,000',
  '满1,000减免运费',
  '满 1,000 减免运费',
  '买了2,300元的',
  '共 3,299 件',
  '编号 1,299 号',
  '只要1,29元',
  '只要1,2999元',
  '只要1，299元',
  '颜色有3,黑白灰',
  '满1,00减100',
] as const;
const PREFIXES = ['', '好的，', '这款', '你看。'] as const;
const SUFFIXES = ['', '。', '包邮。', '，很划算。', '。袖口可调。', '红包'] as const;

/** Offsets right after each comma (either width) that follows a digit. */
function commaPositions(text: string): number[] {
  const positions: number[] = [];
  for (const m of text.matchAll(/[0-9０-９][,，]/gu)) positions.push(m.index + 2);
  return positions;
}

function insert(text: string, positions: readonly number[], blocks: readonly string[]): string {
  let out = '';
  let last = 0;
  positions.forEach((at, index) => {
    out += text.slice(last, at) + (blocks[index] ?? '\n');
    last = at;
  });
  return out + text.slice(last);
}

it('[AC-B3-06h#1] 满…减 with thousands commas is one amount hit; other commas are not', () => {
  expect(filterSegment('满1,000减100。').text).toBe('见卡片。');
  expect(filterSegment('满 1,000 减 100。').text).toBe('见卡片。');
  expect(filterSegment('满1,000减免运费。').text).toBe('见卡片免运费。');
  expect(filterSegment('满1,234,567减100。').text).toBe('见卡片。');
  expect(filterSegment('满１,０００减１００。').text).toBe('见卡片。');
  expect(filterSegment('满1,00减100。').text).toBe('满1,00见卡片。');
  expect(filterSegment('满1,0000减100。').text).toBe('满1,0000见卡片。');
  expect(filterSegment('满1，000减100。').text).toBe('满1，000见卡片。');
});

it('[AC-B3-06h#2] thousandsGroup reads exactly three digits (either width) and then no digit', () => {
  const reference = /^[0-9０-９]{3}(?![0-9０-９])/u;
  const alphabet = ['1', '0', '９', '元', ' ', ',', '\n', '件'];
  const next = random(0x7a0d);
  for (let n = 0; n < 2000; n += 1) {
    let after = '';
    const length = Math.floor(next() * 6);
    for (let k = 0; k < length; k += 1) after += alphabet[Math.floor(next() * alphabet.length)];
    const complete = thousandsGroup(after, true);
    expect(complete, JSON.stringify(after)).toBe(reference.test(after));
    // Read code point by code point, the verdict, once given, is the one the whole text gives.
    let verdict: boolean | null = null;
    for (let k = 1; k <= after.length && verdict === null; k += 1) {
      verdict = thousandsGroup(after.slice(0, k), false);
    }
    if (verdict !== null) expect(verdict, JSON.stringify(after)).toBe(complete);
  }
  const read = (text: string) => Array.from(text).reduce(readUnit, EMPTY_READING);
  expect(endsInThousandsComma(read('只要1,'))).toBe(true);
  expect(endsInThousandsComma(read('只要１, '))).toBe(true);
  expect(endsInThousandsComma(read('只要1 ,'))).toBe(false);
  expect(endsInThousandsComma(read('只要1，'))).toBe(false);
  expect(endsInThousandsComma(read('颜色,'))).toBe(false);
});

it(
  '[AC-B3-06h#3] any split into the buffer: the segments filtered one by one equal the whole text filtered',
  { timeout: 900_000 },
  () => {
    const next = random(0x1000);
    const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T;
    for (let n = 0; n < 1500; n += 1) {
      const form = pick(FORMS);
      const positions = commaPositions(form).filter(() => next() < 0.7);
      const body = insert(
        form,
        positions,
        positions.map(() => pick(BLOCKS)),
      );
      const pad = next() < 0.5 ? '好'.repeat(Math.floor(next() * 70)) : '';
      const text = pad + pick(PREFIXES) + body + pick(SUFFIXES);
      const segments = segmentsOf(text, randomChunks(text, next));
      expect(filteredBySegments(segments), JSON.stringify(segments)).toBe(filterSegment(text).text);
    }
  },
);

const LEADS = [
  '只要1',
  '到手价 1',
  '¥1',
  '共 3',
  '满1',
  '满 1',
  '只要１',
  '编号 1',
  '券后12',
] as const;
const TAIL_PIECES = ['2', '9', '0', '２', '９', '元', '减', '100', ' ', '件', '，', '号', '好'];

it(
  '[AC-B3-06h#2] the buffer holds a thousands-comma line with the next exactly when the filter reads an amount across the block',
  { timeout: 900_000 },
  () => {
    const next = random(0x2000);
    const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T;
    let held = 0;
    let apart = 0;
    for (let n = 0; n < 3000; n += 1) {
      let tail = '';
      const pieces = Math.floor(next() * 6);
      for (let k = 0; k < pieces; k += 1) tail += pick(TAIL_PIECES);
      if (next() < 0.3) tail = `299${tail}`;
      if (next() < 0.5) tail += '。';
      const lead = pick(LEADS);
      const comma = lead.length;
      const text = `${lead},${pick(BLOCKS)}${tail}`;
      let after = comma + 1;
      while (after < text.length && WHITE.test(text.charAt(after))) after += 1;
      // The filter: an amount hit from the comma's line across the block.
      const across = riskSpans(text).some(
        (span) => span.kind === 'amount' && span.start <= comma && span.end > after,
      );
      if (across) expect(thousandsGroup(text.slice(after, after + 4), true), text).toBe(true);
      // The buffer: the comma and the first code point after the block go out in one segment.
      const segments = segmentsOf(text, randomChunks(text, next));
      let start = 0;
      let together = false;
      for (const segment of segments) {
        const end = start + segment.length;
        if (start <= comma && comma < end) together = after < text.length && after < end;
        start = end;
      }
      expect(together, JSON.stringify(segments)).toBe(across);
      if (across) held += 1;
      else apart += 1;
    }
    expect(held).toBeGreaterThan(50);
    expect(apart).toBeGreaterThan(50);
  },
);

it('[AC-B3-06h#2] the buffer waits for the next line only as long as it must', () => {
  const buffer = createSentenceBuffer();
  expect(buffer.push('只要1,\n')).toEqual([]);
  expect(buffer.push('29')).toEqual([]);
  // Two digits and a unit: no thousands group, so the line goes as before.
  expect(buffer.push('元')).toEqual(['只要1,\n']);
  expect(buffer.end()).toEqual(['29元']);

  const held = createSentenceBuffer();
  expect(held.push('只要1,\n299元')).toEqual([]);
  expect(held.push('包邮。')).toEqual(['只要', '1,\n299元包邮。']);

  const none = createSentenceBuffer();
  expect(none.push('共 3,\n\n299 件。')).toEqual(['共 3,\n', '\n', '299 件。']);
  expect(none.end()).toEqual([]);
});

// The orchestrator's probe on main (604a0880fe25): the rows that are no thousands amount, with
// every block, are delivered (and recorded) exactly as before B3-06h.
const NEGATIVES = [
  ['共 3,{}299 件。', (block: string) => `共 3,${sentBlock(block)}299 件。`, []],
  ['只要1,{}29元包邮。', (block: string) => `只要1,${firstLine(block)}见卡片包邮。`, ['amount']],
  ['只要1,{}299', (block: string) => `只要1,${sentBlock(block)}299`, []],
] as const;

/** What the guard sent of a block before B3-06h: each line break ended a sentence, so a segment
 * of white space only after a closed sentence was not sent (\r\n and blank lines lose a break). */
function sentBlock(block: string): string {
  const lines = block.split(/(?<=\r(?!\n)|\r\n|\n)/u);
  const first = lines[0] ?? '';
  const last = lines.length > 1 ? (lines[lines.length - 1] ?? '') : '';
  const breakEnd = first.endsWith('\r\n') ? first.slice(0, -1) : first;
  return lines.length > 1 && !/[\n\r]/u.test(last) ? breakEnd + last : breakEnd;
}

/** As sentBlock, with the space before the amount on the next line removed by the filter. */
function firstLine(block: string): string {
  const sent = sentBlock(block);
  return sent.replace(/[ \t　]+$/u, '');
}

it('[AC-B3-06h#4] rows that are no thousands amount go out as on main, with every block', async () => {
  // The probe's recorded outputs for three of the blocks, spelled out.
  expect(sentBlock('\r\n')).toBe('\r');
  expect(sentBlock('\n \n')).toBe('\n');
  expect(sentBlock('\t\r\n\r\n ')).toBe('\t\r ');
  expect(firstLine('　\n　')).toBe('　\n');
  for (const [template, expected, hits] of NEGATIVES) {
    for (const block of BLOCKS) {
      const input = template.replace('{}', block);
      for (const deltas of [[input], Array.from(input)]) {
        const result = await run(deltas);
        const context = JSON.stringify(deltas);
        expect(result.text, context).toBe(expected(block));
        expect(result.summary.filterHits, context).toEqual(hits);
      }
    }
  }
});

function medianMs(input: string, maxHeld?: number): number {
  const chars = Array.from(input);
  const samples: number[] = [];
  for (let sample = 0; sample < 5; sample += 1) {
    const started = performance.now();
    const buffer = createSentenceBuffer(maxHeld === undefined ? undefined : { maxHeld });
    let longest = 0;
    for (const ch of chars) {
      for (const segment of buffer.push(ch))
        longest = Math.max(longest, Array.from(segment).length);
    }
    for (const segment of buffer.end()) longest = Math.max(longest, Array.from(segment).length);
    samples.push(performance.now() - started);
    expect(longest).toBeLessThanOrEqual(2000);
  }
  return samples.sort((a, b) => a - b)[2] as number;
}

it(
  '[AC-B3-06h#6] long thousands-comma runs fed one code point at a time take time linear in their length',
  { timeout: 900_000 },
  () => {
    const length = 16_000;
    const reference = medianMs('好'.repeat(length));
    const cases = [
      ['1,⏎ repeated', '1,\n'.repeat(Math.floor(length / 3))],
      ['只要1 and ,⏎000 repeated', '只要1' + ',\n000'.repeat(length / 5) + '元。'],
      ['spaces after the comma', '只要1,' + ' '.repeat(length) + '299元。'],
      ['spaces after the comma and a break', '只要1,\n' + ' '.repeat(length) + '299元。'],
    ] as const;
    for (const [name, input] of cases) {
      expect(medianMs(input), name).toBeLessThanOrEqual(reference * 5 + 150);
    }
  },
);

// 判据 8 (B3-06h 实现第 2 次): while the break after a thousands comma is deferred, the limit counts
// only what is really held (the deferred run and the queue); the prose before it goes out at the
// FORCE_AT-th code point as the forced cut would give it without the deferral.
const LIMITS = [60, 61, 64, 100, 2000] as const;
const LIMIT_FORMS = [
  ['满1,', '000减免运费。'],
  ['到手价 1,', '299，很划算。'],
  ['只要1,', '299元包邮。'],
] as const;
const LIMIT_BLOCKS = ['\n', '\r\n', '\n\n'] as const;

function feeds(text: string, next: () => number): string[][] {
  return [[text], Array.from(text), randomChunks(text, next)];
}

it(
  '[AC-B3-06h#3] at every buffer limit, a block after the thousands comma goes out as the same line does',
  { timeout: 900_000 },
  async () => {
    const next = random(0x3000);
    for (const maxHeld of LIMITS) {
      for (let pad = 0; pad <= 75; pad += 1) {
        const prefix = '好'.repeat(pad);
        for (const [head, tail] of LIMIT_FORMS) {
          const line = await run([prefix + head + tail], maxHeld);
          for (const block of LIMIT_BLOCKS) {
            const text = prefix + head + block + tail;
            for (const deltas of feeds(text, next)) {
              const result = await run(deltas, maxHeld);
              const context = `${maxHeld} ${JSON.stringify(deltas)}`;
              expect(result.text, context).toBe(line.text);
              expect(result.summary.filterHits, context).toEqual(line.summary.filterHits);
            }
          }
        }
      }
    }
  },
);

it('[AC-B3-06h#3] the rows of 判据 8 go out with the whole amount replaced', async () => {
  const rows = [
    [60, '好'.repeat(53), '满1,\n000减免运费。', '见卡片免运费。'],
    [60, '好'.repeat(49), '到手价 1,\r\n299，很划算。', '到手价见卡片，很划算。'],
    [61, '好'.repeat(53), '只要1,\n299元包邮。', '只要见卡片包邮。'],
  ] as const;
  for (const [maxHeld, prefix, body, expected] of rows) {
    const text = prefix + body;
    for (const deltas of [[text], Array.from(text)]) {
      const result = await run(deltas, maxHeld);
      const context = `${maxHeld} ${JSON.stringify(deltas)}`;
      expect(result.text, context).toBe(prefix + expected);
      expect(result.summary.filterHits, context).toEqual(['amount']);
    }
  }
});

it(
  '[AC-B3-06h#6] at the lowest limit, long thousands-comma runs still take time linear in their length',
  { timeout: 900_000 },
  () => {
    const length = 16_000;
    const reference = medianMs('好'.repeat(length), 60);
    const row = '好'.repeat(53) + '满1,\n000减免运费。';
    const cases = [
      ['1,⏎ repeated', '1,\n'.repeat(Math.floor(length / 3))],
      ['只要1 and ,⏎000 repeated', '只要1' + ',\n000'.repeat(length / 5) + '元。'],
      ['prose and ,⏎000 repeated', ('好'.repeat(50) + '只要1' + ',\n000'.repeat(20)).repeat(100)],
      ['spaces after the comma', '只要1,' + ' '.repeat(length) + '299元。'],
      ['spaces after the comma and a break', '只要1,\n' + ' '.repeat(length) + '299元。'],
      ['prose before a thousands block, repeated', row.repeat(Math.floor(length / row.length))],
    ] as const;
    for (const [name, input] of cases) {
      expect(medianMs(input, 60), name).toBeLessThanOrEqual(reference * 5 + 150);
    }
  },
);
