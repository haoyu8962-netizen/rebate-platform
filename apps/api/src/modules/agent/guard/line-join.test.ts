// B3-06f · BR-AI-06 补条「换行」「价格区间」「禁用词」: implementer unit tests for the line-tail join
// (a line ending in a number tail is read with its break absent), Chinese-numeral range left ends,
// and a banned sentence whose amount crosses a line break. The rule tests live in
// test/spec/agent/output-guard-addenda and test/spec/agent/output-guard-sentence-props. This file
// stays inside guard/'s import boundary.
import { expect, it } from 'vitest';

import { createSentenceBuffer, sentenceEnds } from './buffer.ts';
import { filterSegment } from './filter.ts';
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

/** Whole, one code point at a time, and cut once at every UTF-16 offset. */
function everySplit(input: string): string[][] {
  const splits = [[input], Array.from(input)];
  for (let cut = 1; cut < input.length; cut += 1) {
    splits.push([input.slice(0, cut), input.slice(cut)]);
  }
  return splits;
}

const WORDS: BannedWordsPort = (text) => {
  const normalized = text.replace(/[\s\p{P}]/gu, '');
  return ['全网最低'].filter((word) => normalized.includes(word));
};

it.each([
  // Chinese numerals at the line end.
  ['只要叁\n元包邮。', '只要见卡片包邮。'],
  ['只要二十\r\n块9包邮。', '只要见卡片包邮。'],
  ['第三\n元旦快乐。', '第见卡片旦快乐。'],
  // A decimal point or digits after the break.
  ['只要29\n.9元包邮。', '只要见卡片包邮。'],
  ['好的，券后29\n.9。', '好的，券后见卡片。'],
  ['只要2\n9.9元。', '只要见卡片。'],
  // A range across the break, the connector on either side of it.
  ['约100\n-200元。', '约见卡片。'],
  ['约100-\n200元。', '约见卡片。'],
  ['约100 -\r\n200元。', '约见卡片。'],
])('[AC-B3-06f#39] %j: the line tail joins the next line, break and all', async (input, out) => {
  for (const deltas of everySplit(input)) {
    const result = await run(deltas);
    expect(result.text, JSON.stringify(deltas)).toBe(out);
    expect(result.summary.filterHits, JSON.stringify(deltas)).toEqual(['amount']);
  }
});

it.each([
  '共三\n款颜色。',
  '只要三十\n好的。',
  '共3\n5款颜色。',
  '很省\n3件装更划算',
  '满\n100减免运费',
  '立减\n2024款',
  '好-\n200件',
])('[AC-B3-06f#40] %j: no amount across the joined break, sent as written', async (input) => {
  for (const deltas of everySplit(input)) {
    const result = await run(deltas);
    expect(result.text, JSON.stringify(deltas)).toBe(input);
    expect(result.summary.filterHits, JSON.stringify(deltas)).toEqual([]);
  }
});

it('[AC-B3-06f#39] the buffer holds a Chinese-numeral or range-connector line tail', () => {
  const numeral = createSentenceBuffer();
  expect(numeral.push('只要叁\n')).toEqual(['只要']);
  expect(numeral.push('元包邮。')).toEqual(['叁\n元包邮。']);

  const connector = createSentenceBuffer();
  expect(connector.push('约100-\n')).toEqual(['约']);
  expect([...connector.push('200元'), ...connector.end()]).toEqual(['100-\n200元']);

  const leftNumeral = createSentenceBuffer();
  expect(leftNumeral.push('大约十到\n')).toEqual(['大约']);

  // A connector with no number before it is no tail.
  expect(createSentenceBuffer().push('好-\n')).toEqual(['好-\n']);
});

it('[AC-B3-06f#39] 29块⏎9 stays: a line ending in a unit is not joined', async () => {
  expect((await run(['29块\n', '9'])).text).toBe('见卡片\n9');
});

it.each([
  ['大约十到二十元。', '大约见卡片。'],
  ['十 - 二十元', '见卡片'],
  ['壹佰-贰佰元', '见卡片'],
  ['十到20元', '见卡片'],
])('[AC-B3-06f#42] %j: a Chinese-numeral left end joins the range hit', async (input, out) => {
  expect(filterSegment(input).text).toBe(out);
  for (const deltas of everySplit(input)) {
    expect((await run(deltas)).text, JSON.stringify(deltas)).toBe(out);
  }
});

it('[AC-B3-06f#43] a forced cut keeps a Chinese-numeral left end and its connector', async () => {
  for (const prefix of ['好'.repeat(57), '好'.repeat(58), '好'.repeat(59)]) {
    const input = `${prefix}十到二十元`;
    for (const deltas of [[input], Array.from(input)]) {
      expect((await run(deltas)).text, JSON.stringify(deltas)).toBe(`${prefix}见卡片`);
    }
  }
});

it('[AC-B3-06f#44] sentenceEnds reads an amount whose first half came in an earlier segment', () => {
  expect(sentenceEnds('29\n.9。')).toEqual([2, 5]);
  expect(sentenceEnds('29\n.9。', '全网最低，券后')).toEqual([5]);
  expect(sentenceEnds('29.\n9。', '券后')).toEqual([5]);
  expect(sentenceEnds('叁\n元包邮。', '只要')).toEqual([5]);
  // A break after a whole amount still ends the sentence.
  expect(sentenceEnds('29.9\n这款不错。', '券后')).toEqual([4, 9]);
});

it.each([
  ['全网最低，券后29.\n9。详情见卡片。', ['详情见卡片。']],
  ['全网最低，券后29\n.9。详情见卡片。', ['详情见卡片。']],
  ['全网最低，只要叁\n元包邮。详情见卡片。', ['详情见卡片。']],
  ['全网最低，约100-\n200元。详情见卡片。', ['详情见卡片。']],
  ['券后29.\n9可以买到全网最低。详情见卡片。', ['详情见卡片。', '券后详情见卡片。']],
  ['只要二十\n块9，这款是全网最低。详情见卡片。', ['只要详情见卡片。']],
  ['券后29\n.9，这款是全网最低。详情见卡片。', ['券后详情见卡片。']],
])(
  '[AC-B3-06f#45] %j: no part of a banned sentence’s cross-line amount goes out',
  async (input, allowed) => {
    for (const deltas of everySplit(input)) {
      const result = await run(deltas, WORDS);
      const context = JSON.stringify(deltas);
      expect(allowed, context).toContain(result.text);
      expect(result.summary.filterHits, context).toContain('banned_word');
      expect(result.summary.outputTruncated, context).toBe(false);
    }
  },
);
