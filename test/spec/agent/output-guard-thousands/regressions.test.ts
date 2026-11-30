import { expect, it } from 'vitest';
import { modelTextBannedWords } from '../../../../apps/api/src/modules/agent/stream/mount/banned-words.ts';
import { leaks } from '../output-guard-addenda/kit.ts';
import { expectAmountOutput, insertLineBreaks } from '../output-guard-hold/kit.ts';
import { inputVariants, runGuardInput } from '../output-guard-sentence-props/kit.ts';
import { thousandsCases, thousandsCommaPositions } from './kit.ts';

it('[AC-B3-06h#4] 只合并符合千分位定义的跨行金额，非金额原样下发', async () => {
  await expectAmountOutput('只要1,\n299元包邮。', '只要见卡片包邮。');

  const cases = [
    ['只要1,\n29元包邮。', '只要1,\n见卡片包邮。', ['amount']],
    ['只要1,\n2999元包邮。', '只要1,\n见卡片包邮。', ['amount']],
    ['只要1，\n299元包邮。', '只要1，\n见卡片包邮。', ['amount']],
    ['只要1,\n二百九十九元。', '只要1,\n见卡片。', ['amount']],
    ['共 3,\n299 件。', '共 3,\n299 件。', []],
    ['编号 1,\n299 号。', '编号 1,\n299 号。', []],
    ['只要1,\n299', '只要1,\n299', []],
    ['颜色有3,\n黑白灰。', '颜色有3,\n黑白灰。', []],
    ['一共1,299件，只要99元。', '一共1,299件，只要见卡片。', ['amount']],
    ['满1,00减100。', '满1,00见卡片。', ['amount']],
    ['满1,0000减100。', '满1,0000见卡片。', ['amount']],
    ['满1，000减100。', '满1，000见卡片。', ['amount']],
  ] as const;

  for (const [input, expected, hits] of cases) {
    for (const [mode, deltas] of inputVariants(input)) {
      const context = `${mode} ${JSON.stringify(input)}`;
      const result = await runGuardInput(deltas, false);
      expect(result.text, context).toBe(expected);
      expect(result.summary.filterHits, context).toEqual(hits);
    }
    expect(leaks([{ kind: 'text', text: expected }]), input).not.toContain('amount_in_text');
  }
});

it('[AC-B3-06h#5] 接生产禁用词判定时完整替换跨行金额并丢弃含禁用词的句子', async () => {
  for (const [input, amount, expected] of thousandsCases) {
    const positions = thousandsCommaPositions(input, amount);
    expect(positions.length, input).toBeGreaterThan(0);
    for (const block of ['\n', '\r\n\t']) {
      const variant = insertLineBreaks(input, [[positions[0]!, block]]);
      for (const [mode, deltas] of inputVariants(variant)) {
        const context = `${mode} ${JSON.stringify(variant)}`;
        const result = await runGuardInput(deltas, true);
        expect(result.text, context).toBe(expected);
        expect(result.summary.filterHits, context).toEqual(['amount']);
        expect(modelTextBannedWords(result.text), context).toEqual([]);
      }
    }
  }

  const input = '全网最低，只要1,\n299元。可以看看。';
  for (const [mode, deltas] of inputVariants(input)) {
    const result = await runGuardInput(deltas, true);
    expect(result.text, mode).toBe('可以看看。');
    expect(result.summary.outputTruncated, mode).toBe(false);
    expect([...result.summary.filterHits].sort(), mode).toEqual(['amount', 'banned_word']);
    expect(modelTextBannedWords(result.text), mode).toEqual([]);
  }
});
