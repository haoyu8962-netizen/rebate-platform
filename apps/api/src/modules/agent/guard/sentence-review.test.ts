// B3-06j 实现第 2 次 · BR-AI-06 细则「按句缓冲」(2026-12-04, 一句话到句末才下发): implementer unit
// tests for a segment the buffer gives with a held line break in it. When the filter reads no amount
// across the break, each sentence is filtered, judged, reviewed and delivered on its own (a sentence
// that passes goes out even when the next one is blocked); an amount across the break keeps the
// segment whole, reviewed once. The rule tests live in test/spec/agent/output-guard-whole-sentence.
// Synthetic matcher only (guard/'s import boundary).
import { expect, it } from 'vitest';

import { createOutputGuard } from './output-guard.ts';
import type { BannedWordsPort, GuardEmit, GuardSummary, ReviewVerdict } from './output-guard.ts';

async function run(
  deltas: readonly string[],
  options: {
    readonly bannedWords?: BannedWordsPort;
    readonly verdict?: (text: string) => ReviewVerdict;
  } = {},
): Promise<{ emits: GuardEmit[]; text: string; calls: string[]; summary: GuardSummary }> {
  const calls: string[] = [];
  const verdict = options.verdict ?? (() => 'pass');
  const guard = createOutputGuard({
    review: {
      review: (text) => {
        calls.push(text);
        return Promise.resolve(verdict(text));
      },
    },
    ...(options.bannedWords === undefined ? {} : { bannedWords: options.bannedWords }),
  });
  const emits: GuardEmit[] = [];
  for (const delta of deltas) emits.push(...(await guard.push(delta)));
  emits.push(...(await guard.end()));
  let text = '';
  for (const emit of emits) if (emit.kind === 'text') text += emit.text;
  return { emits, text, calls, summary: guard.summary() };
}

/** A synthetic matcher: the listed words, after removing white space and punctuation. */
const WORDS: BannedWordsPort = (text) => {
  const normalized = text.replace(/[\s\p{P}]/gu, '');
  return ['全网最低', '稳赚'].filter((word) => normalized.includes(word));
};

/** Whole, and by code point; with and without the matcher. */
function variants(input: string): [string, readonly string[], BannedWordsPort | undefined][] {
  const out: [string, readonly string[], BannedWordsPort | undefined][] = [];
  for (const [mode, deltas] of [
    ['whole', [input]],
    ['by code point', Array.from(input)],
  ] as const) {
    out.push([mode, deltas, undefined], [mode + ' words', deltas, WORDS]);
  }
  return out;
}

const blockSleeve = (text: string): ReviewVerdict => (text.includes('袖口') ? 'block' : 'pass');

it('[AC-B3-06j#7] 尺码可选29⏎袖口可调。: the first sentence passes and goes, the second is blocked', async () => {
  const input = '尺码可选29\n袖口可调。';
  for (const [mode, deltas, bannedWords] of variants(input)) {
    const result = await run(deltas, {
      verdict: blockSleeve,
      ...(bannedWords === undefined ? {} : { bannedWords }),
    });
    expect(result.calls, mode).toEqual(['尺码可选29\n', '袖口可调。']);
    expect(result.emits, mode).toEqual([
      { kind: 'text', text: '尺码可选29\n' },
      { kind: 'fixed', key: 'agent.refuse.output_blocked' },
    ]);
    expect(result.summary.safety, mode).toBe('blocked');
    expect(result.summary.filterHits, mode).toEqual([]);
  }
});

it.each([
  ['尺码可选29\n袖口可调。', '尺码可选29\n袖口可调。', ['尺码可选29\n', '袖口可调。'], false],
  [
    '这款很好29\n袖口可调。面料偏薄。',
    '这款很好29\n袖口可调。',
    ['这款很好29\n', '袖口可调。'],
    true,
  ],
])(
  '[AC-B3-06j#7] %j: every review passing, the delivered text is unchanged, reviewed sentence by sentence',
  async (input, text, calls, truncated) => {
    for (const [mode, deltas, bannedWords] of variants(input)) {
      const result = await run(deltas, bannedWords === undefined ? {} : { bannedWords });
      expect(result.text, mode).toBe(text);
      expect(result.calls, mode).toEqual(calls);
      expect(result.calls.join(''), mode).toBe(result.text);
      expect(result.summary.outputTruncated, mode).toBe(truncated);
      expect(result.summary.filterHits, mode).toEqual([]);
      expect(result.summary.safety, mode).toBe('none');
    }
  },
);

it.each([
  ['只要29\n元包邮。', 'next line'],
  ['只要29\n￥AbCd1234Ef￥\n元包邮。', 'passcode line'],
])(
  '[AC-B3-06j#2] %j (%s): an amount across the held break keeps the segment whole, reviewed once',
  async (input) => {
    for (const [mode, deltas, bannedWords] of variants(input)) {
      const options = bannedWords === undefined ? {} : { bannedWords };
      const passed = await run(deltas, options);
      expect(passed.text, mode).toBe('只要见卡片包邮。');
      expect(passed.calls, mode).toEqual(['只要见卡片包邮。']);
      expect(passed.summary.filterHits, mode).toContain('amount');

      // Blocked: nothing of the segment goes, not even the line before the break.
      const blocked = await run(deltas, { ...options, verdict: () => 'block' });
      expect(blocked.calls, mode).toEqual(['只要见卡片包邮。']);
      expect(blocked.emits, mode).toEqual([{ kind: 'fixed', key: 'agent.refuse.output_blocked' }]);
    }
  },
);

// B3-06j 实现第 3 次 (资金评审 r2 S1): a passcode or link deleted from the first line shows an amount
// the filter reads only then, and the second line has a link or passcode of its own. The whole
// segment and its sentences meet the hit types in another order (passcode, link, amount against
// passcode, amount, link); the sentences still stand on their own, so each is reviewed by itself.
it.each([
  [
    '券后(AbCd1234Ef)29\n袖口可调 https://e.com/a 。',
    ['券后见卡片\n', '袖口可调 。'],
    ['amount', 'tpwd', 'url'],
  ],
  [
    '券后 https://e.com/x 29\n袖口可调￥AbCd1234Ef￥。',
    ['券后见卡片\n', '袖口可调。'],
    ['amount', 'tpwd', 'url'],
  ],
])(
  '[AC-B3-06j#7] %j: hit types met in another order keep the sentences apart, the first goes before the block',
  async (input, calls, hits) => {
    for (const [mode, deltas, bannedWords] of variants(input)) {
      const options = bannedWords === undefined ? {} : { bannedWords };
      const blocked = await run(deltas, { ...options, verdict: blockSleeve });
      expect(blocked.calls, mode).toEqual(calls);
      expect(blocked.emits, mode).toEqual([
        { kind: 'text', text: calls[0] },
        { kind: 'fixed', key: 'agent.refuse.output_blocked' },
      ]);
      expect(blocked.summary.safety, mode).toBe('blocked');
      expect([...blocked.summary.filterHits].sort(), mode).toEqual(hits);

      // Every review passing: the same text as the whole segment gave, reviewed sentence by sentence.
      const passed = await run(deltas, options);
      expect(passed.text, mode).toBe(calls.join(''));
      expect(passed.calls, mode).toEqual(calls);
      expect([...passed.summary.filterHits].sort(), mode).toEqual(hits);
      expect(passed.summary.outputTruncated, mode).toBe(false);
      expect(passed.summary.safety, mode).toBe('none');
    }
  },
);
