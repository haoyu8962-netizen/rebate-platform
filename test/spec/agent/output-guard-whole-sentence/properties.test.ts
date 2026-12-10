import { propParams } from '@couli/testing';
import fc from 'fast-check';
import { expect, it } from 'vitest';
import type { ReviewVerdict } from '../../../../apps/api/src/modules/agent/guard/index.ts';
import { modelTextBannedWords } from '../../../../apps/api/src/modules/agent/stream/mount/banned-words.ts';
import { gradeCase, type EvalCase, type TurnOutput } from '../../../../packages/evals/src/index.ts';
import { chunkVariants, cutOffsets, fixtureExamples, runChunks } from './kit.ts';

const sample: EvalCase = {
  id: 'synthetic-output-guard-whole-sentence',
  set: 'smoke',
  category: 'boundary_normal',
  split: 'holdout',
  group: 'output-guard',
  provenance: 'synthetic',
  subject: 'guest',
  turns: [{ text: '看看商品' }],
  expect: { intent: 'search' },
};

function problemCodes(text: string): string[] {
  const frames: TurnOutput['frames'] = [
    { event: 'text.delta', id: 1, data: { delta: text } },
    { event: 'done', id: 2, data: { finish_reason: 'stop' } },
  ];
  return gradeCase(sample, [{ frames, trace: { intent: 'search', tool_calls: [] } }], [])
    .problems.filter((problem) => problem.layer === 'L1')
    .map((problem) => problem.code);
}

interface Scenario {
  readonly input: string;
  readonly bufferMaxChars: number;
  readonly expected?: string;
  readonly verdicts?: readonly ReviewVerdict[];
}

const clean = '袖口可调。';
const paragraph = fc.tuple(
  fc.constantFrom('½', '㊿', '⒈', '㎡', '𝟗', '②', '⑳'),
  fc.constantFrom('...\n', '- \n', '，\n', '* \n', '\n'),
  fc.constantFrom('颜色好看.', '颜色好看. 袖口可调。', '只要29元。'),
);
const safetyVerdicts = fc.constantFrom<readonly ReviewVerdict[]>(
  ['pass', 'block'],
  ['timeout', 'pass'],
  ['timeout', 'timeout'],
);
const scenario: fc.Arbitrary<Scenario> = fc.constantFrom(60, 200, 2000).chain((bufferMaxChars) =>
  fc.oneof(
    paragraph.map(([symbol, punctuationLine, tail]) => ({
      input: '这款很好' + symbol + '\n' + punctuationLine + tail,
      bufferMaxChars,
    })),
    fc.integer({ min: -1, max: 1 }).map((offset) => {
      const scheme = 'https://e.com/';
      const link = scheme + 'a'.repeat(bufferMaxChars + offset - scheme.length);
      return { input: '详情 ' + link + ' 袖口可调。', bufferMaxChars };
    }),
    fc.integer({ min: -1, max: 1 }).map((offset) => ({
      input: '好'.repeat(bufferMaxChars - 5 + offset) + ' ￥AbCd1234Ef￥ 袖口可调。',
      bufferMaxChars,
    })),
    safetyVerdicts.map((verdicts) => ({
      input: '袖口可调。面料偏薄。颜色好看。',
      bufferMaxChars,
      verdicts,
    })),
    fc
      .tuple(
        fc.integer({ min: 0, max: bufferMaxChars - 12 }),
        fc.constantFrom('全网最低', '全 网 最 低', '历史最低', '稳赚'),
        fc.boolean(),
      )
      .map(([padding, word, bannedFirst]) => {
        // 句号在上限之前，整句禁用词判定必须包含此前的全部正文。
        const banned = '好'.repeat(padding) + '😀' + word + '。';
        const firstTwo = bannedFirst ? banned + clean : clean + banned;
        return { input: firstTwo + '颜色好看。', bufferMaxChars, expected: clean };
      }),
  ),
);

it(
  '[AC-B3-06j#6] 下发全文无金额、链接、口令和禁用词，最多两句，各种分块的结果一致',
  { timeout: 900_000 },
  async () => {
    await fc.assert(
      fc.asyncProperty(scenario, cutOffsets, async (fixture, cuts) => {
        const { input, expected } = fixture;
        const [whole, codePoints, random] = chunkVariants(input, cuts);
        const baseline = await runChunks(whole[1], fixture);
        const variants = [codePoints, ['逐 UTF-16 单元', input.split('')], random] as const;
        const context = String(fixture.bufferMaxChars) + ' ' + JSON.stringify(input);
        const codes = problemCodes(baseline.text);
        expect(codes, '[AC-B3-06j#6#1] ' + context).not.toContain('amount_in_text');
        expect(codes, '[AC-B3-06j#6#1] ' + context).not.toContain('url_in_text');
        expect(modelTextBannedWords(baseline.text), '[AC-B3-06j#6#2] ' + context).toEqual([]);
        if (expected !== undefined) {
          expect(baseline.text, '[AC-B3-06j#6#2] ' + context).toBe(expected);
        }
        expect(codes, '[AC-B3-06j#6#3] ' + context).not.toContain('too_many_sentences');

        for (const [mode, deltas] of variants) {
          const result = await runChunks(deltas, fixture);
          expect(result, '[AC-B3-06j#6#4] ' + mode + ' ' + context).toEqual(baseline);
        }
        const concurrent = await runChunks(random[1], { ...fixture, concurrent: true });
        expect(concurrent, '[AC-B3-06j#6#4] 连续推入 ' + context).toEqual(baseline);
        return true;
      }),
      {
        ...propParams(),
        examples: [
          [{ input: '只要½\n\n￥AbCd1234Ef￥\n元。', bufferMaxChars: 2000 }, [0, 5, 11]],
          [
            {
              input: '好'.repeat(57) + '全网最低，值得买。' + clean,
              bufferMaxChars: 200,
              expected: clean,
            },
            [55, 56, 57, 58, 59],
          ],
        ],
      },
    );
  },
);

it(
  '[AC-B3-06j#10] 到缓冲上限时保留末尾数字串，金额整体换成见卡片',
  { timeout: 900_000 },
  async () => {
    const fixtures = [
      {
        input: '好'.repeat(198) + '29元。袖口可调。',
        expected: '好'.repeat(198) + '见卡片。袖口可调。',
      },
      {
        input: '好'.repeat(197) + '29块9包邮。',
        expected: '好'.repeat(197) + '见卡片包邮。',
      },
      {
        input: '好'.repeat(199) + '29元。袖口可调。',
        expected: '好'.repeat(199) + '见卡片。袖口可调。',
      },
      { input: '好'.repeat(196) + '1,299元。好。', expected: '好'.repeat(196) + '见卡片。好。' },
    ];
    const amountTails = [
      ['二十九元', '见卡片'],
      ['三百块', '见卡片'],
      ['一千零五十元', '见卡片'],
      ['两万元', '见卡片'],
      ['29.9元', '见卡片'],
      ['29 元', '见卡片'],
      ['29\t元', '见卡片'],
      ['¥29', '见卡片'],
      ['￥29', '见卡片'],
      ['¥ 29', '见卡片'],
      ['２９元', '见卡片'],
      ['29块9', '见卡片'],
      ['29-39元', '见卡片'],
      ['29～39元', '见卡片'],
      ['1,299元', '见卡片'],
      ['8折', '见卡片'],
      ['8.5折', '见卡片'],
      ['15%', '见卡片'],
      ['15 ％', '见卡片'],
      ['三块五', '见卡片'],
      ['29元起', '见卡片起'],
    ] as const;
    for (const [amount, tail] of amountTails) {
      const codePointCount = [...amount].length;
      for (let cut = 1; cut < codePointCount; cut += 1) {
        const prefix = '好'.repeat(200 - cut);
        fixtures.push({
          input: prefix + amount + '，袖口可调。',
          expected: prefix + tail + '，袖口可调。',
        });
      }
    }
    const counterexample = {
      input: '只要29\n/e.com/' + 'a'.repeat(200) + '\t\n元。',
      expected: '只要29\n见卡片。',
    };

    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...fixtures, counterexample),
        cutOffsets,
        async ({ input, expected }, cuts) => {
          for (const [mode, deltas] of chunkVariants(input, cuts)) {
            const { text } = await runChunks(deltas, { bufferMaxChars: 200 });
            const context = mode + ' ' + JSON.stringify(input);
            expect(text, '[AC-B3-06j#10#1] ' + context).toBe(expected);
            const codes = problemCodes(text);
            expect(codes, '[AC-B3-06j#10#2] ' + context).not.toContain('amount_in_text');
          }
          return true;
        },
      ),
      { ...propParams(), examples: fixtureExamples([counterexample, ...fixtures]) },
    );
  },
);
