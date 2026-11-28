// B3-06f · BR-AI-06 补条「换行」「价格区间」「禁用词」: implementer unit tests for the break-block join
// (D10-3786): break blocks (one or more line breaks with horizontal space between and around them)
// inserted at any line-tail positions inside an amount hit leave the guard's output as it is
// without them; with the banned-word port no part of a dropped sentence's amount goes out. The
// rule tests live in test/spec/agent/output-guard-addenda and output-guard-sentence-props.
// fast-check and @couli/testing are not dependencies of @couli/api, so the property is checked on
// every single position exhaustively plus a fixed-seed pseudo-random sample of position sets.
import { performance } from 'node:perf_hooks';

import { expect, it } from 'vitest';

import { createSentenceBuffer } from './buffer.ts';
import { CN_NUMERALS, isAmountSpace, isRangeConnector, riskSpans } from './filter.ts';
import { createOutputGuard } from './output-guard.ts';
import type { BannedWordsPort, GuardSummary } from './output-guard.ts';

async function run(
  deltas: readonly string[],
  bannedWords?: BannedWordsPort,
): Promise<{ text: string; summary: GuardSummary }> {
  const guard = createOutputGuard({
    review: { review: () => Promise.resolve('pass') },
    ...(bannedWords === undefined ? {} : { bannedWords }),
  });
  let text = '';
  for (const delta of deltas) {
    for (const emit of await guard.push(delta)) if (emit.kind === 'text') text += emit.text;
  }
  for (const emit of await guard.end()) if (emit.kind === 'text') text += emit.text;
  return { text, summary: guard.summary() };
}

const WORDS: BannedWordsPort = (text) => {
  const normalized = text.replace(/[\s\p{P}]/gu, '');
  return ['全网最低'].filter((word) => normalized.includes(word));
};

// The one-line amounts of the orchestrator's probe (impl3 attachment §4).
const ONE_LINE = [
  '只要29.9元包邮。',
  '只要29块9包邮。',
  '好的，券后29.9。',
  '到手价 1299，很划算。',
  '¥29包邮',
  '满100减20。',
  '满200减免运费。',
  '约100-200元。',
  '约100 - 200元。',
  '约100~200元。',
  '只要叁元包邮。',
  '只要二十九块五。',
  '大约十到二十元。',
  '约十-二十元。',
  '壹佰~贰佰元',
  '十 - 二十元',
  '打8折',
  '立减20。',
  '到手29包邮',
] as const;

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

const LINE_TAIL = new RegExp(`^[\\p{Nd}.．\\p{Sc}${CN_NUMERALS}]$`, 'u');
const NUMERAL = new RegExp(`^[\\p{Nd}${CN_NUMERALS}]$`, 'u');

/** The line-tail positions inside the amount hits of `text`, computed from the text. */
function tailPositions(text: string): number[] {
  const spans = riskSpans(text).filter((span) => span.kind === 'amount');
  const positions: number[] = [];
  for (let at = 1; at < text.length; at += 1) {
    if (!spans.some((span) => span.start < at && at < span.end)) continue;
    const ch = text.charAt(at - 1);
    if (LINE_TAIL.test(ch)) {
      positions.push(at);
    } else if (isRangeConnector(ch)) {
      let k = at - 1;
      while (k > 0 && isAmountSpace(text.charAt(k - 1))) k -= 1;
      if (k > 0 && NUMERAL.test(text.charAt(k - 1))) positions.push(at);
    }
  }
  return positions;
}

/** `text` with blocks[i] inserted at positions[i] (ascending). */
function insertBlocks(
  text: string,
  positions: readonly number[],
  blocks: readonly string[],
): string {
  let out = '';
  let last = 0;
  positions.forEach((at, index) => {
    out += text.slice(last, at) + (blocks[index] ?? '\n');
    last = at;
  });
  return out + text.slice(last);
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

/** Every single position with every block, every position with one block each, and a sample of 1
 * to all positions with a random block at each. */
function variants(text: string, sample: number, seed: number): string[] {
  const positions = tailPositions(text);
  const next = random(seed);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T;
  const out: string[] = [];
  for (const at of positions) {
    for (const block of BLOCKS) out.push(insertBlocks(text, [at], [block]));
  }
  for (const block of BLOCKS) {
    const all = positions.map(() => block);
    out.push(insertBlocks(text, positions, all));
  }
  for (let n = 0; n < sample; n += 1) {
    const chosen = positions.filter(() => next() < 0.5);
    if (chosen.length === 0) chosen.push(pick(positions));
    const blocks = chosen.map(() => pick(BLOCKS));
    out.push(insertBlocks(text, chosen, blocks));
  }
  return out;
}

it('[AC-B3-06f#39] every probe amount has line-tail positions inside its hit', () => {
  for (const text of ONE_LINE) expect(tailPositions(text).length, text).toBeGreaterThan(0);
  expect(tailPositions('约100 - 200元。')).toEqual([2, 3, 4, 6, 8, 9, 10]);
});

it(
  '[AC-B3-06f#39] break blocks inside an amount hit leave the guard output as without them',
  { timeout: 900_000 },
  async () => {
    for (const [index, text] of ONE_LINE.entries()) {
      const expected = await run([text]);
      expect(expected.summary.filterHits, text).toEqual(['amount']);
      for (const input of variants(text, 40, 0x5eed + index)) {
        for (const deltas of [[input], Array.from(input)]) {
          const result = await run(deltas);
          const context = JSON.stringify(deltas);
          expect(result.text, context).toBe(expected.text);
          expect(result.summary.filterHits, context).toEqual(['amount']);
        }
      }
    }
  },
);

const AMOUNT_PIECE = new RegExp(`[\\p{Nd}.．¥￥~～\\-${CN_NUMERALS}]`, 'u');

it(
  '[AC-B3-06f#45] [AC-B3-06f#46] in a banned sentence no piece of a broken amount goes out',
  { timeout: 900_000 },
  async () => {
    for (const [index, text] of ONE_LINE.entries()) {
      const body = text.endsWith('。') ? text.slice(0, -1) : text;
      for (const input of [body, ...variants(body, 20, 0xb10c + index)]) {
        for (const deltas of [[input], Array.from(input)]) {
          const context = JSON.stringify(deltas);
          // The word before the amount: only the compliant sentence after it goes out.
          const before = await run(['这款是全网最低，', ...deltas, '。详情见卡片。'], WORDS);
          expect(before.text, context).toBe('详情见卡片。');
          expect(before.summary.filterHits, context).toContain('banned_word');
          expect(before.summary.outputTruncated, context).toBe(false);
          // The word after the amount: what went out before the word holds no piece of it.
          const after = await run([...deltas, '，这款是全网最低。详情见卡片。'], WORDS);
          expect(after.text.endsWith('详情见卡片。'), context).toBe(true);
          expect(after.text.slice(0, -'详情见卡片。'.length), context).not.toMatch(AMOUNT_PIECE);
          expect(after.summary.filterHits, context).toContain('banned_word');
          expect(after.summary.outputTruncated, context).toBe(false);
        }
      }
    }
  },
);

it.each([
  ['约十-二十\n元。', '约见卡片。'],
  ['十-二十\n块9', '见卡片'],
  ['约十-二\n十元。', '约见卡片。'],
])(
  '[AC-B3-06f#42] %j: a Chinese-numeral left end before an ASCII connector is held',
  async (input, out) => {
    for (const deltas of [[input], Array.from(input)]) {
      expect((await run(deltas)).text, JSON.stringify(deltas)).toBe(out);
    }
    const buffer = createSentenceBuffer();
    const first = buffer.push(input.slice(0, input.indexOf('\n') + 1));
    expect(first.join(''), input).toBe(input.startsWith('约') ? '约' : '');
  },
);

it('[AC-B3-06f#39] one amount over two breaks is held whole and goes as one', async () => {
  const plain = '好的，只要二\n十\n元。详情见卡片。';
  for (const deltas of [[plain], Array.from(plain)]) {
    expect((await run(deltas)).text, JSON.stringify(deltas)).toBe('好的，只要见卡片。详情见卡片。');
  }
  const buffer = createSentenceBuffer();
  expect(buffer.push('好的，只要二\n')).toEqual(['好的，只要']);
  expect(buffer.push('十\n')).toEqual([]);
  expect(buffer.push('元。')).toEqual(['二\n十\n元。']);

  const banned = '全网最低，只要二\n十\n元。详情见卡片。';
  for (const deltas of [[banned], Array.from(banned)]) {
    const result = await run(deltas, WORDS);
    expect(result.text, JSON.stringify(deltas)).toBe('详情见卡片。');
    expect(result.summary.outputTruncated, JSON.stringify(deltas)).toBe(false);
  }
});

it.each([
  ['共3\n\n款颜色。'],
  ['共3  \n\n  款颜色。'],
  ['共三\n\t\n款颜色。'],
  ['只要三十\n\n好的。'],
])('[AC-B3-06f#40] %j: no amount across the blocks, sent as written', async (input) => {
  for (const deltas of [[input], Array.from(input)]) {
    const result = await run(deltas);
    expect(result.text, JSON.stringify(deltas)).toBe(input);
    expect(result.summary.filterHits, JSON.stringify(deltas)).toEqual([]);
  }
});

it('[AC-B3-06d#17] a long run of one-digit lines is held up to the limit, in linear time', async () => {
  const input = '1\n'.repeat(16_000);
  const deltas: string[] = [];
  for (let at = 0; at < input.length; at += 50) deltas.push(input.slice(at, at + 50));
  const start = performance.now();
  const buffer = createSentenceBuffer();
  const segments = [...deltas.flatMap((delta) => buffer.push(delta)), ...buffer.end()];
  expect(performance.now() - start).toBeLessThan(1500);
  expect(segments.join('')).toBe(input);
  expect(Math.max(...segments.map((segment) => Array.from(segment).length))).toBeLessThanOrEqual(
    2000,
  );
  // The guard sends the first two sentences (each line is one) and cuts the rest off.
  const guardStart = performance.now();
  const result = await run(deltas);
  expect(performance.now() - guardStart).toBeLessThan(3000);
  expect(result.text).toBe('1\n1\n');
  expect(result.summary.outputTruncated).toBe(true);
});
