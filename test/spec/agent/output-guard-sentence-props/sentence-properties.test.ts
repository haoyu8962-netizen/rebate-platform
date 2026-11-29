import { propParams } from '@couli/testing';
import fc from 'fast-check';
import { expect, it } from 'vitest';
import { cutText } from '../output-guard/kit.ts';
import {
  bannedBody,
  erasedBannedBody,
  inputVariants,
  longBannedBody,
  runGuardInput,
  withoutWhitespace,
} from './kit.ts';

interface Sentence {
  readonly raw: string;
  readonly delivered: string | null;
}

const linkEndings = ['。', '！', '？', '；', '\n', '\r\n', '。\n'];
const nonLinkEndings = [...linkEndings, '!', '?'];
const allEndings = [...nonLinkEndings, '. '];
const thirtyGoodChars = '好'.repeat(30);

function withEndings(
  raw: string,
  delivered: string | null,
  endings: readonly string[],
): Sentence[] {
  return endings.map((ending) => ({
    raw: raw + ending,
    delivered: delivered === null ? null : delivered + ending,
  }));
}

const compliantBodies = [
  ['详情见卡片', '详情见卡片'],
  ['第二句', '第二句'],
  ['可以看看', '可以看看'],
  ['这款不错', '这款不错'],
  ['只要29元', '只要见卡片'],
  ['券后29.9元', '券后见卡片'],
  ['Next one is fine', 'Nextoneisfine'],
  ['详情 https://example.com/item?sku=123 可以看看', '详情可以看看'],
  [thirtyGoodChars, thirtyGoodChars],
] as const;

const compliantSentence = fc.constantFrom(
  ...compliantBodies.flatMap(([raw, delivered]) => withEndings(raw, delivered, allEndings)),
);

const bannedSentence = fc.constantFrom(
  ...[
    bannedBody,
    '稳赚不赔',
    erasedBannedBody,
    '全网最低只要29元',
    longBannedBody,
    `${longBannedBody}好`,
    longBannedBody.slice(0, -1),
  ].flatMap((raw) => withEndings(raw, null, allEndings)),
  ...[
    `${bannedBody}，商品链接 https://example.com/item?sku=123`,
    `${bannedBody}，看 https://example.com/a?b=1&c=2!x`,
  ].flatMap((raw) => withEndings(raw, null, linkEndings)),
  ...withEndings(`${bannedBody}，券后29.9`, null, nonLinkEndings),
);

it(
  '[AC-B3-06f#26] 禁用句占一句，三种给法均只下发前两句中的合规句',
  { timeout: 900_000 },
  async () => {
    await fc.assert(
      fc.asyncProperty(
        bannedSentence,
        fc.array(fc.oneof(compliantSentence, bannedSentence), { maxLength: 3 }),
        fc.nat(),
        fc.array(fc.nat(), { minLength: 1, maxLength: 12 }),
        async (required, otherSentences, position, cuts) => {
          const sentences = [...otherSentences];
          sentences.splice(position % (sentences.length + 1), 0, required);
          const input = sentences.map((sentence) => sentence.raw).join('');

          const firstTwo = sentences.slice(0, 2);
          const expectedText = withoutWhitespace(
            firstTwo.map(({ delivered }) => delivered).join(''),
          );
          const expectedHit = firstTwo.some(({ delivered }) => delivered === null);
          const expectedTruncated = sentences.length > 2;

          const internalCuts = cuts.map((cut) => 1 + (cut % (input.length - 1)));
          const variants = [
            ...inputVariants(input),
            ['随机分块', cutText(input, internalCuts)],
          ] as const;
          for (const [mode, deltas] of variants) {
            const result = await runGuardInput(deltas, true);
            const context = `${mode} ${JSON.stringify(deltas)}`;
            if (expectedHit) expect(result.summary.filterHits, context).toContain('banned_word');
            expect(result.summary.outputTruncated, context).toBe(expectedTruncated);
            expect(withoutWhitespace(result.text), context).toBe(expectedText);
          }
          return true;
        },
      ),
      {
        ...propParams(),
        // 即便只跑一次，也覆盖前两句里有禁用词的情况。
        examples: [[{ raw: `${bannedBody}。`, delivered: null }, [], 0, [1, 2]]],
      },
    );
  },
);

const mixedPart = fc.constantFrom(
  '详情见卡片',
  '这款不错',
  '好',
  '好'.repeat(20),
  '只要29元',
  '券后29.9',
  '只要29',
  '第1',
  '9',
  '29',
  '1,299',
  bannedBody,
  '稳赚不赔',
  '全网最低',
  '复制这条好商品口令打开淘宝',
  '复制',
  '口令',
  '打开淘宝',
  'WH1000XM5',
  'https://example.com/item?sku=123',
  'https://a.cn/x',
  'https://a.cn/x!y',
  'Next one is fine',
  'ok',
  '块9',
  '元',
  '。',
  '！',
  '？',
  '；',
  '!',
  '?',
  '.',
  '. ',
  ' ',
  '\n',
  '\r\n',
  '，',
);

// 按评测口径数实际下发的文字，过滤后的文本里链接已移除。空白片段不计句。
function countDeliveredSentences(text: string): number {
  const parts = text.split(/[。！？；!?\r\n]|(?<!\p{Nd})\.(?=\s|$)/u);
  return parts.filter((part) => part.trim() !== '').length;
}

it(
  '[AC-B3-06f#27] 混拼输入在有无禁用词端口时下发文字均不超过两句',
  { timeout: 900_000 },
  async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(bannedBody, '稳赚不赔'),
        fc.array(mixedPart, { minLength: 2, maxLength: 12 }),
        async (first, parts) => {
          const input = first + parts.join('');
          for (const [mode, deltas] of inputVariants(input)) {
            for (const withBannedWords of [false, true]) {
              const result = await runGuardInput(deltas, withBannedWords);
              const port = withBannedWords ? '有端口' : '无端口';
              const context = `${mode} ${port} ${JSON.stringify(input)}`;
              expect(countDeliveredSentences(result.text), context).toBeLessThanOrEqual(2);
              if (withBannedWords) {
                expect(result.summary.filterHits, context).toContain('banned_word');
              }
            }
          }
          return true;
        },
      ),
      propParams(),
    );
  },
);
