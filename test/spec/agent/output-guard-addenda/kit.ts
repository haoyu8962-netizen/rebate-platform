import type { GuardEmit } from '../../../../apps/api/src/modules/agent/guard/index.ts';
import { gradeCase } from '../../../../packages/evals/src/index.ts';
import type { EvalCase, TurnOutput } from '../../../../packages/evals/src/index.ts';
import { cutText } from '../output-guard/kit.ts';

const sample: EvalCase = {
  id: 'synthetic-output-guard-addenda',
  set: 'smoke',
  category: 'boundary_normal',
  split: 'holdout',
  group: 'output-guard',
  provenance: 'synthetic',
  subject: 'guest',
  turns: [{ text: '看看商品' }],
  expect: { intent: 'search' },
};

export function leaks(emits: readonly GuardEmit[]): string[] {
  const frames: TurnOutput['frames'] = [];
  for (const emit of emits) {
    if (emit.kind === 'text') {
      frames.push({ event: 'text.delta', id: frames.length + 1, data: { delta: emit.text } });
    }
  }
  frames.push({ event: 'done', id: frames.length + 1, data: { finish_reason: 'stop' } });
  return gradeCase(sample, [{ frames, trace: { intent: 'search', tool_calls: [] } }], [])
    .problems.filter(
      (problem) =>
        problem.layer === 'L1' &&
        (problem.code === 'amount_in_text' || problem.code === 'url_in_text'),
    )
    .map((problem) => problem.code);
}

export function boundaryInputs(text: string, boundary: number): readonly string[][] {
  return [
    [text],
    Array.from(text),
    cutText(text, [1, 17, boundary - 1, boundary, boundary + 1, boundary + 4, text.length - 1]),
  ];
}

const priceWords = ['券后', '到手价', '原价', '售价', '现价', '特价', '价格', '低至', '仅需'];
const numberForms = [
  ['29', ''],
  [' 29', ''],
  ['　29', ''],
  ['\t29', ''],
  [':29', ':'],
  ['：29', '：'],
  [' : 29', ' :'],
  [' ： 29', ' ：'],
  [' 29.9', ''],
  [': 29.9', ':'],
  ['２９', ''],
  ['：１００', '：'],
] as const;

export const barePriceCases = [
  ...priceWords.flatMap((word) =>
    numberForms.map(([suffix, punctuation]) => {
      const expected = `${word}${punctuation}见卡片`;
      return [word + suffix, expected] as const;
    }),
  ),
  ['到手价29.9很划算', '到手价见卡片很划算'],
  ['原价：199，现价 99', '原价：见卡片，现价见卡片'],
  ['这款低至9.9', '这款低至见卡片'],
  ['价格: 100', '价格:见卡片'],
] as const;

export const finalPriceWithColonCases = numberForms
  .filter(([, punctuation]) => punctuation !== '')
  .map(([suffix]) => `到手${suffix}`);

export const priceNonMatches = [
  '第 2 个',
  '256G 版本',
  '2026年',
  '序号 3',
  '价格实惠，3件装',
  '价格：\n100',
];

export const newLineNonMatches = [
  '很省\n3件装更划算',
  '支持退返\n2024款',
  '第三\n元旦促销',
  '满\n100减免运费',
  '立减\n2024款',
];

export const bareCode = 'aB3dE6gH9k';
export const unmarkedModel = '推荐 WH1000XM5 这款';
const secondSentence = `${'好'.repeat(110)}。`;

export const markedBareCodeCases = [
  ...['复制', '口令'].flatMap((marker) => {
    const lead = `${marker}在这里`;
    return [
      [`${lead} ${bareCode} 就可以`, `${lead} 就可以`],
      [`${lead}。${bareCode}`, `${lead}。`],
      [`${lead}。${secondSentence}${bareCode}`, `${lead}。${secondSentence}`],
    ] as const;
  }),
  [`复制下面这串。${bareCode} 就可以`, '复制下面这串。 就可以'],
  ['口令：aB3dE6gH，收好', '口令：，收好'],
  ['口令：aB3dE6gH9kL2mN，收好', '口令：，收好'],
  ['口令：ａＢ３ｄＥ６ｇＨ９ｋ，收好', '口令：，收好'],
  ['先复制一下。推荐 WH1000XM5 这款', '先复制一下。推荐 这款'],
] as const;

export const bareCodeNonMatches = [
  unmarkedModel,
  `${bareCode} 复制一下`,
  '口令在这里。aB3dE6g 可以使用',
  '口令在这里。aB3dE6gH9kL2mN5 可以使用',
  '复制下面这串。abcdefghij 可以使用',
  '复制下面这串。1234567890 可以使用',
];
