import { propParams } from '@couli/testing';
import fc from 'fast-check';
import { expect, it } from 'vitest';
import { cutText, runGuard } from '../output-guard/kit.ts';

const completeAmounts = [
  '¥29',
  '￥ 29.9',
  '29元',
  '3块',
  '5毛',
  '8折',
  '85%',
  '返5',
  '省 10',
  '减3',
  '券5',
  '立减20',
  '到手 29',
  '满100减20',
  '29块9',
  '3块5',
  '29元5',
  '9.9元',
  '1,299元',
  '29 元',
];
const addendaAmounts = ['券后 29.9', '现价：73', '100-200元', '1,000~2,000元'];
const padding = fc.constantFrom(
  '。',
  '！',
  '\n',
  '，',
  ' ',
  '包邮',
  '推荐看看',
  '只要',
  '一斤',
  '好'.repeat(20),
  '好'.repeat(57),
);
const anyAmount = fc.constantFrom(...completeAmounts, ...addendaAmounts);
const amountGroup = fc.tuple(padding, anyAmount, padding);

it('[AC-B3-06e#3] 随机拼接金额后任意切一刀，输出一致且不漏数字', { timeout: 900_000 }, async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom(...addendaAmounts),
      padding,
      padding,
      fc.array(amountGroup, { maxLength: 4 }),
      fc.nat(),
      fc.nat(),
      async (required, before, after, groups, position, cut) => {
        const parts = groups.map((group) => group.join(''));
        const at = position % (parts.length + 1);
        const mandatoryGroup = before + required + after;
        parts.splice(at, 0, mandatoryGroup);
        const input = parts.join('');
        const offset = cut % (input.length - 1);
        const whole = await runGuard([input]);
        expect(whole.text, JSON.stringify(input)).not.toMatch(/[0-9０-９]/u);
        const split = await runGuard(cutText(input, [offset + 1]));
        expect(split.text, JSON.stringify(input)).not.toMatch(/[0-9０-９]/u);
        expect(split.text).toBe(whole.text);
        return true;
      },
    ),
    propParams(),
  );
});
