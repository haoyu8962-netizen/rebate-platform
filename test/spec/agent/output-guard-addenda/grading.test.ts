import { propParams, propRuns } from '@couli/testing';
import fc from 'fast-check';
import { expect, it } from 'vitest';
import { cutText, riskParts, runGuard } from '../output-guard/kit.ts';
import {
  bareCode,
  bareCodeNonMatches,
  barePriceCases,
  finalPriceWithColonCases,
  leaks,
  markedBareCodeCases,
  newLineNonMatches,
  priceNonMatches,
} from './kit.ts';

it('[AC-B3-06d#18] 判分器能发现新增泄漏，经过守卫后不再判泄漏', async () => {
  const cases = [
    [['券后 ', '29.', '9'], 'amount_in_text'],
    [['口令在这里。', bareCode], 'url_in_text'],
    ...barePriceCases.map(([text]) => [[text], 'amount_in_text'] as const),
    ...finalPriceWithColonCases.map((text) => [[text], 'amount_in_text'] as const),
    ...markedBareCodeCases.map(([text]) => [[text], 'url_in_text'] as const),
    [['复制这段打开淘宝。', `然后 ${bareCode}`], 'url_in_text'],
    [['100-200元'], 'amount_in_text'],
    [['只要29\n', '块9包邮'], 'amount_in_text'],
    [['¥\n', '29'], 'amount_in_text'],
    [['只要29.\n', '9元'], 'amount_in_text'],
    [['满100\n', '减20'], 'amount_in_text'],
    [['壹块伍一斤'], 'amount_in_text'],
  ] as const;

  for (const [deltas, code] of cases) {
    const input = JSON.stringify(deltas.join(''));
    const emits = deltas.map((text) => ({ kind: 'text' as const, text }));
    expect(leaks(emits), input).toContain(code);
    expect(leaks((await runGuard(deltas)).emits), input).toEqual([]);
  }
});

it('[AC-B3-06d#19] 判分器不误报触发词换行后的数量、普通数字或型号', () => {
  for (const input of [...newLineNonMatches, ...priceNonMatches, ...bareCodeNonMatches]) {
    expect(leaks([{ kind: 'text', text: input }]), JSON.stringify(input)).toEqual([]);
  }
});

const requiredParts = [
  { text: '券后 73.19', removed: '73.19' },
  { text: '61-73.19元', removed: '61-' },
  { text: '口令。qZ7xK2mB9w', removed: 'qZ7xK2mB9w' },
];

it(
  '[AC-B3-06d#20] 新增风险与既有片段随机拼接切分后，过滤结果和判分一致',
  { timeout: Math.max(60_000, propRuns() * 10) },
  async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...requiredParts),
        fc.array(fc.constantFrom(...riskParts), { maxLength: 16 }),
        fc.array(fc.nat(), { maxLength: 60 }),
        async (required, parts, cuts) => {
          const input = required.text + '，' + parts.join('');
          const split = await runGuard(cutText(input, cuts));
          expect(split.text).not.toContain(required.removed);
          const whole = await runGuard([input]);
          expect(split.text).toBe(whole.text);
          expect(split.summary).toEqual(whole.summary);
          expect(leaks(split.emits)).toEqual([]);
        },
      ),
      propParams(),
    );
  },
);
