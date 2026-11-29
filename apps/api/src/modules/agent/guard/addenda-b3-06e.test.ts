// B3-06e · BR-AI-06 细则补条 (2026-11-12): implementer unit tests for the line-tail cut (a complete
// amount at a line end is never split), the NFKC-folded space and connector of the buffer, and the
// guard's banned-word sentence drop over an injected matcher. The rule tests live in
// test/spec/agent/output-guard-addenda and test/spec/agent/output-guard-banned-word. This file
// stays inside guard/'s import boundary (no content module, no word list, no file system).
import { expect, it } from 'vitest';

import { createSentenceBuffer } from './buffer.ts';
import { arabicNumberStart, isAmountSpace, isRangeConnector } from './filter.ts';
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

/** Whole, one code point at a time, and cut at every UTF-16 offset. */
async function everySplit(input: string, bannedWords?: BannedWordsPort): Promise<string[]> {
  const texts = [
    (await run([input], bannedWords)).text,
    (await run(Array.from(input), bannedWords)).text,
  ];
  for (let cut = 1; cut < input.length; cut += 1) {
    texts.push((await run([input.slice(0, cut), input.slice(cut)], bannedWords)).text);
  }
  return texts;
}

/** A synthetic matcher: the listed words, after removing spaces and punctuation. */
function matcher(words: readonly string[]): BannedWordsPort & { readonly seen: string[] } {
  const seen: string[] = [];
  const port = (text: string): readonly string[] => {
    seen.push(text);
    const normalized = text.replace(/[\s\p{P}]/gu, '');
    return words.filter((word) => normalized.includes(word));
  };
  return Object.assign(port, { seen });
}

const WORDS = matcher(['全网最低', '稳赚']);

it.each([
  ['只要29块9\n包邮', '只要见卡片\n包邮'],
  ['3块5\n一斤', '见卡片\n一斤'],
  ['二十九元5\n包邮', '见卡片\n包邮'],
  ['29元5\n下一行', '见卡片\n下一行'],
  ['9块 9\n包邮', '见卡片\n包邮'],
  ['满100减20\n包邮', '见卡片\n包邮'],
  ['到手 29\n包邮', '见卡片\n包邮'],
  ['立减 20\n包邮', '见卡片\n包邮'],
  ['返5\n包邮', '见卡片\n包邮'],
  ['很省 10\n包邮', '很见卡片\n包邮'],
  ['￥ 29.9\n包邮', '见卡片\n包邮'],
  ['只要29块9 \n包邮', '只要见卡片 \n包邮'],
  ['只要29块9\r\n包邮', '只要见卡片\r\n包邮'],
  ['满100减20\r\n包邮', '见卡片\r\n包邮'],
  ['约1,000 - 2,000\n元', '约见卡片'],
  ['券后 29\n包邮', '券后见卡片\n包邮'],
  ['到手价 29\n包邮', '到手价见卡片\n包邮'],
])('[AC-B3-06e#1] %j: a complete amount at the line end goes whole', async (input, out) => {
  for (const text of await everySplit(input)) expect(text, JSON.stringify(input)).toBe(out);
  expect((await run([input])).summary.filterHits).toEqual(['amount']);
});

it('[AC-B3-06e#1] the line-tail cut steps back to the start of the hit it would split', () => {
  const cases: readonly (readonly [string, readonly string[]])[] = [
    ['只要29块9\n', ['只要']],
    ['满100减20\n', []],
    ['很省 10\n', ['很']],
    ['到手 29\n', []],
    ['只要 29块9\n', ['只要']],
    // Unchanged: no hit around the cut.
    ['共3\n', ['共']],
    ['到手价 29\n', ['到手价']],
    ['价位100 - 200\n', ['价位']],
  ];
  for (const [input, pushed] of cases) {
    const buffer = createSentenceBuffer();
    expect(buffer.push(input), JSON.stringify(input)).toEqual(pushed);
    expect([...pushed, ...buffer.end()].join(''), JSON.stringify(input)).toBe(input);
  }
});

it('[AC-B3-06e#4] a range left end is held whole, thousands commas included', () => {
  const buffer = createSentenceBuffer();
  expect(buffer.push('约1,000 - 2,000\n')).toEqual(['约']);
  expect(buffer.end()).toEqual(['1,000 - 2,000\n']);

  expect(arabicNumberStart('约1,000', 6)).toBe(1);
  expect(arabicNumberStart('9.9', 3)).toBe(0);
  expect(arabicNumberStart('好１，０００', 6)).toBe(3);
  expect(arabicNumberStart('1,00', 4)).toBe(2);
  expect(arabicNumberStart('好', 1)).toBe(1);
});

it('[AC-B3-06e#7] space and connector are read after NFKC, as the filter reads them', () => {
  for (const ch of [' ', '\t', '　', ' ', ' ']) expect(isAmountSpace(ch)).toBe(true);
  for (const ch of ['\n', '\v', '好', '-']) expect(isAmountSpace(ch)).toBe(false);
  for (const ch of ['-', '~', '～', '到', '至', '－']) expect(isRangeConnector(ch)).toBe(true);
  for (const ch of ['—', '+', ' ']) expect(isRangeConnector(ch)).toBe(false);
});

it.each([
  ['只要29 \n块9包邮', '只要见卡片包邮'],
  ['只要29 \n块9包邮', '只要见卡片包邮'],
  ['好'.repeat(54) + '100 - 200 元', '好'.repeat(54) + '见卡片'],
  ['好'.repeat(54) + '100 － 200 元', '好'.repeat(54) + '见卡片'],
])('[AC-B3-06e#7] %j: folded space or connector keeps the left number', async (input, out) => {
  for (const text of await everySplit(input)) expect(text).toBe(out);
  expect((await run([input])).summary.filterHits).toEqual(['amount']);
});

it('[AC-B3-06e#14] without the port nothing is judged and the text goes as before', async () => {
  const input = '这款是全网最低。质量不错。';
  const plain = await run([input]);
  expect(plain.text).toBe(input);
  expect(plain.calls).toEqual(['这款是全网最低。', '质量不错。']);
  expect(plain.summary.filterHits).toEqual([]);
});

it.each([
  ['这款是全网最低。质量不错。', '质量不错。'],
  ['质量不错。这款是全网最低。', '质量不错。'],
  ['全 网 最 低！值得买。', '值得买。'],
  ['稳赚不赔', ''],
])(
  '[AC-B3-06e#14] [AC-B3-06e#15] %j: only the banned sentence is dropped, unreviewed',
  async (input, kept) => {
    for (const text of await everySplit(input, WORDS)) expect(text).toBe(kept);
    const result = await run([input], WORDS);
    expect(result.calls).toEqual(kept === '' ? [] : [kept]);
    expect(result.summary.filterHits).toEqual(['banned_word']);
    expect(result.summary.outputFiltered).toBe(true);
  },
);

it('[AC-B3-06e#16] a word cut by the forced flush is judged with the sentence tail', async () => {
  const input = '好'.repeat(57) + '全网最低，值得买。下一句照常。';
  const result = await run([input], WORDS);
  expect(result.text).toBe('好'.repeat(57) + '全网最下一句照常。');
  expect(result.calls).toEqual(['好'.repeat(57) + '全网最', '下一句照常。']);

  const later = '好'.repeat(60) + '这款是全网最低' + '好'.repeat(60) + '。下一句照常。';
  const dropped = await run(Array.from(later), WORDS);
  expect(dropped.text).toBe('好'.repeat(60) + '下一句照常。');
  expect(dropped.calls).toEqual(['好'.repeat(60), '下一句照常。']);
});

it('[AC-B3-06e#16] [AC-B3-06g#12] the sentence tail starts after the last sentence end', async () => {
  const words = matcher(['最低']);
  // 最 ends the first sentence and 低 opens the next: the raw tail of the second sentence starts
  // after 。, so the first sentence goes. B3-06g: the second one, read after the delivered 好最。,
  // reads 好最低 as the user sees it, so it is dropped (it keeps its place: nothing is truncated).
  const result = await run(['好最。低' + '好'.repeat(70) + '。'], words);
  expect(result.text).toBe('好最。');
  expect(result.calls).toEqual(['好最。']);
  expect(result.summary.filterHits).toEqual(['banned_word']);
  expect(result.summary.outputTruncated).toBe(false);
});

it('[AC-B3-06e#17] a dropped sentence keeps its place among the two', async () => {
  const result = await run(['这款是全网最低。第二句。第三句。'], WORDS);
  expect(result.text).toBe('第二句。');
  expect(result.summary.outputTruncated).toBe(true);
});

it('[AC-B3-06e#18] 复制 and 口令 in a dropped sentence still mark the run', async () => {
  const bare = await run(['全网最低，复制这串。aB3dE6gH9k 就可以。'], WORDS);
  expect(bare.text).toBe(' 就可以。');
  expect(bare.summary.filterHits).toEqual(['banned_word', 'tpwd']);

  const open = await run(['全网最低，复制这段。', '打开淘宝看看。'], WORDS);
  expect(open.text).toBe('看看。');
  expect(open.summary.filterHits).toEqual(['banned_word', 'tpwd']);
});

it('[AC-B3-06e#19] [AC-B3-06g#10] a sentence with a word and an amount or link goes whole', async () => {
  // B3-06g: the dropped sentence records the filter's hit types in it too.
  const amount = await run(['全网最低 99 元，很划算。后一句。'], WORDS);
  expect(amount.text).toBe('后一句。');
  expect([...amount.summary.filterHits].sort()).toEqual(['amount', 'banned_word']);

  const link = await run(['链接 https://example.com/全网最低 供参考。后一句。'], WORDS);
  expect(link.text).toBe('后一句。');
  expect([...link.summary.filterHits].sort()).toEqual(['banned_word', 'url']);
});

it('[AC-B3-06e#14] [AC-B3-06g#9] the matcher sees raw text, then the filtered sentence; a throwing matcher drops the sentence', async () => {
  const words = matcher([]);
  await run(['到手价 29 元。'], words);
  // B3-06g: the filtered same sentence is judged too, when the filter changed it.
  expect(words.seen).toEqual(['到手价 29 元。', '到手价见卡片。']);
  const clean = matcher([]);
  await run(['质量不错。'], clean);
  expect(clean.seen).toEqual(['质量不错。']);

  const failing = await run(['好的。'], () => {
    throw new Error('synthetic matcher failure');
  });
  expect(failing.text).toBe('');
  expect(failing.calls).toEqual([]);
  expect(failing.summary.filterHits).toEqual(['banned_word']);
});

it.each([
  ['这款是全网最低. 可以看看。', ' 可以看看。'],
  ['This is 全网最低. Next one is fine.', ' Next one is fine.'],
  // Unchanged: a sentence end other than a `.` before white space.
  ['这款是全网最低。可以看看。', '可以看看。'],
  ['这款是全网最低.\n可以看看。', '可以看看。'],
  ['这款是全网最低! 可以看看。', ' 可以看看。'],
])('[AC-B3-06e#14] %j: a `.` confirmed by the next segment ends the drop', async (input, kept) => {
  for (const text of await everySplit(input, WORDS)) expect(text, JSON.stringify(input)).toBe(kept);
  const result = await run([input], WORDS);
  expect(result.calls).toEqual([kept]);
  expect(result.summary.filterHits).toEqual(['banned_word']);
});

it('[AC-B3-06e#16] a decimal point or a `.` before text does not end a sentence cut at 60', async () => {
  const input = '这款是全网最低' + '好'.repeat(55) + '型号v2.0好用ver.x，价格29.9 元左右。下一句。';
  for (const text of await everySplit(input, WORDS)) expect(text).toBe('下一句。');
  const result = await run(Array.from(input), WORDS);
  expect(result.calls).toEqual(['下一句。']);
  // B3-06g: the amount of the dropped sentence (价格29.9 元) is recorded too.
  expect([...result.summary.filterHits].sort()).toEqual(['amount', 'banned_word']);
});

it('[AC-B3-06e#17] a banned sentence the filter empties is still dropped and counted', async () => {
  const input = '复制这条全网最低的商品口令打开淘宝。第二句。第三句。';
  for (const text of await everySplit(input, WORDS)) expect(text).toBe('第二句。');
  const result = await run([input], WORDS);
  expect(result.calls).toEqual(['第二句。']);
  expect(result.summary.filterHits).toContain('banned_word');
  expect(result.summary.outputTruncated).toBe(true);

  // Without the port: as before (the passcode is deleted, the sentence of only 。 takes no place).
  const plain = await run(['复制这条好商品口令打开淘宝。第二句。第三句。']);
  expect(plain.text).toBe('第二句。第三句。');
  expect(plain.summary.filterHits).toEqual(['tpwd']);
  expect(plain.summary.outputTruncated).toBe(false);
});

// 60 characters, banned at its start, no sentence end: the forced flush at 60 cuts right after it.
const AT_FLUSH =
  '这款是全网最低，轻便好收纳，平时放在桌上不占地方，出门随手就能带上，日常使用也方便，想了解更多细节可以先看看商品详细介绍';

it('[AC-B3-06e#17] the banned line ending at the forced flush is 60 characters long', () => {
  expect(Array.from(AT_FLUSH)).toHaveLength(60);
});

it.each([
  [AT_FLUSH + '\n详情见卡片。', '详情见卡片。', false, ['banned_word']],
  [AT_FLUSH + '\r\n详情见卡片。', '详情见卡片。', false, ['banned_word']],
  [AT_FLUSH + '好'.repeat(60) + '\n详情见卡片。', '详情见卡片。', false, ['banned_word']],
  [AT_FLUSH + '\n\n详情见卡片。', '详情见卡片。', false, ['banned_word']],
  [AT_FLUSH + '\n第二句。第三句。', '第二句。', true, ['banned_word']],
  // Unchanged: the line break is not a segment of its own, or the sentence ends otherwise.
  [AT_FLUSH.slice(0, 59) + '\n详情见卡片。', '详情见卡片。', false, ['banned_word']],
  [AT_FLUSH + '好\n详情见卡片。', '详情见卡片。', false, ['banned_word']],
  [AT_FLUSH + '。详情见卡片。', '详情见卡片。', false, ['banned_word']],
  ['这款是全网最低\n详情见卡片。', '详情见卡片。', false, ['banned_word']],
  ['这款是全网最低. 可以看看。', ' 可以看看。', false, ['banned_word']],
  // B3-06g: the dropped sentence's passcode (复制…打开淘宝) is recorded too.
  [
    '复制这条全网最低的商品口令打开淘宝。第二句。第三句。',
    '第二句。',
    true,
    ['banned_word', 'tpwd'],
  ],
])(
  '[AC-B3-06e#17] [AC-B3-06g#10] %j: a line break sent alone after a banned sentence ends it, unfilled',
  async (input, kept, truncated, hits) => {
    for (const deltas of [[input], Array.from(input)]) {
      const result = await run(deltas, WORDS);
      expect(result.text, JSON.stringify(deltas)).toBe(kept);
      expect(result.calls, JSON.stringify(deltas)).toEqual([kept]);
      expect([...result.summary.filterHits].sort(), JSON.stringify(deltas)).toEqual(hits);
      expect(result.summary.outputTruncated, JSON.stringify(deltas)).toBe(truncated);
    }
  },
);

// A banned sentence the filter empties (the passcode and what it opens go) and a plain banned one.
const EMPTIED = '复制这条全网最低的商品口令打开淘宝';
const PLAIN = '这款是全网最低';

// B3-06g: a dropped EMPTIED sentence records its passcode (tpwd) too.
it.each([
  [EMPTIED + '\n第二句。第三句。', '第二句。', true, ['banned_word', 'tpwd']],
  [
    'Next one is fine. ' + EMPTIED + '。' + PLAIN + '！',
    'Next one is fine.',
    true,
    ['banned_word', 'tpwd'],
  ],
  [PLAIN + '. ' + EMPTIED + '\n好好好！', '', true, ['banned_word', 'tpwd']],
  // Unchanged.
  ['第一句。' + EMPTIED + '。' + PLAIN + '！', '第一句。', true, ['banned_word', 'tpwd']],
  [EMPTIED + '。第二句。第三句。', '第二句。', true, ['banned_word', 'tpwd']],
  [PLAIN + '. 可以看看。', ' 可以看看。', false, ['banned_word']],
])(
  '[AC-B3-06e#17] [AC-B3-06g#10] %j: a dropped segment is counted on its raw text, as written',
  async (input, kept, truncated, hits) => {
    for (const deltas of [[input], Array.from(input)]) {
      const result = await run(deltas, WORDS);
      expect(result.text, JSON.stringify(deltas)).toBe(kept);
      expect([...result.summary.filterHits].sort(), JSON.stringify(deltas)).toEqual(hits);
      expect(result.summary.outputTruncated, JSON.stringify(deltas)).toBe(truncated);
    }
  },
);

it.each([
  ['1至', '至'],
  ['1到', '到'],
])('[AC-B3-06e#4] %j × 6,000 + 1元: a long range chain is cut in linear time', async (unit) => {
  const input = unit.repeat(6000) + '1元';
  const deltas = chunks(input, 50);
  const start = performance.now();
  const buffer = createSentenceBuffer();
  const segments = [...deltas.flatMap((delta) => buffer.push(delta)), ...buffer.end()];
  expect(performance.now() - start).toBeLessThan(1500);
  expect(segments.join('')).toBe(input);
  // Held whole up to the default limit (2,000 code points), as before.
  expect(segments.map((segment) => segment.length)).toEqual([
    2000, 2000, 2000, 2000, 2000, 2000, 2,
  ]);
  const guardStart = performance.now();
  await run(deltas);
  expect(performance.now() - guardStart).toBeLessThan(3000);
});

it.each([
  ['1至2至3元', '见卡片'],
  ['1-2-3元', '见卡片'],
  ['买1到2件', '买1到2件'],
])('[AC-B3-06e#4] %j: short range chains go as before', async (input, out) => {
  for (const text of await everySplit(input)) expect(text).toBe(out);
});

function chunks(input: string, size: number): string[] {
  const deltas: string[] = [];
  for (let at = 0; at < input.length; at += size) deltas.push(input.slice(at, at + size));
  return deltas;
}
