import { expect } from 'vitest';
import { inputVariants, runGuardInput } from '../output-guard-sentence-props/kit.ts';

export const amountCases = [
  ['只要29.9元包邮。', '29.9元', '只要见卡片包邮。'],
  ['只要29块9包邮。', '29块9', '只要见卡片包邮。'],
  ['好的，券后29.9。', '29.9', '好的，券后见卡片。'],
  ['到手价 1299，很划算。', '1299', '到手价见卡片，很划算。'],
  ['¥29包邮', '¥29', '见卡片包邮'],
  ['满100减20。', '满100减20', '见卡片。'],
  ['满200减免运费。', '满200减', '见卡片免运费。'],
  ['约100-200元。', '100-200元', '约见卡片。'],
  ['约100 - 200元。', '100 - 200元', '约见卡片。'],
  ['约100~200元。', '100~200元', '约见卡片。'],
  ['只要叁元包邮。', '叁元', '只要见卡片包邮。'],
  ['只要二十九块五。', '二十九块五', '只要见卡片。'],
  ['大约十到二十元。', '十到二十元', '大约见卡片。'],
  ['约十-二十元。', '十-二十元', '约见卡片。'],
  ['壹佰~贰佰元', '壹佰~贰佰元', '见卡片'],
  ['十 - 二十元', '十 - 二十元', '见卡片'],
  ['打85折', '85折', '打见卡片'],
  ['立减20。', '立减20', '见卡片。'],
  ['到手29包邮', '到手29', '见卡片包邮'],
  ['约100-2,000元。', '100-2,000元', '约见卡片。'],
  ['约1,000-2,000元。', '1,000-2,000元', '约见卡片。'],
  ['只要1,299元包邮。', '1,299元', '只要见卡片包邮。'],
  ['到手价 1,299，很划算。', '1,299', '到手价见卡片，很划算。'],
  ['¥1,299包邮', '¥1,299', '见卡片包邮'],
  ['约1,000~2,000元。', '1,000~2,000元', '约见卡片。'],
  ['返15元红包', '返15元', '见卡片红包'],
  ['省10块钱', '省10块', '见卡片钱'],
  ['券 20 可用', '券 20', '见卡片 可用'],
  ['原价：99，很值', '99', '原价：见卡片，很值'],
  ['售价 88 起', '88', '售价见卡片 起'],
  ['特价9.9', '9.9', '特价见卡片'],
  ['价格: 1,299', '1,299', '价格:见卡片'],
  ['低至9.9', '9.9', '低至见卡片'],
  ['仅需 59', '59', '仅需见卡片'],
  ['现价 59', '59', '现价见卡片'],
  ['直降50%', '50%', '直降见卡片'],
  ['８.５折起', '８.５折', '见卡片起'],
  ['只要２９元', '２９元', '只要见卡片'],
  ['￥ 29.9 起', '￥ 29.9', '见卡片 起'],
  ['约100至200元', '100至200元', '约见卡片'],
  ['约100～200元', '100～200元', '约见卡片'],
  ['约100－200元', '100－200元', '约见卡片'],
  ['两万元以内', '两万元', '见卡片以内'],
  ['1万5千元', '1万5千元', '见卡片'],
  ['只要 29 元 5 包邮', '29 元 5', '只要见卡片 包邮'],
  ['只要30毛', '30毛', '只要见卡片'],
  ['只要15角', '15角', '只要见卡片'],
  ['貳拾圓', '貳拾圓', '见卡片'],
  ['三十塊', '三十塊', '见卡片'],
  ['９９圆', '９９圆', '见卡片'],
  ['满 100 减 20', '满 100 减 20', '见卡片'],
  ['只要29　元', '29　元', '只要见卡片'],
  ['直降50％', '50％', '直降见卡片'],
] as const;

export const lineBreakBlocks = [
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

const numeral =
  /[0-9０-９零〇一二两兩三四五六七八九十百千万萬亿億壹贰貳叁叄參肆伍陆陸柒捌玖拾佰仟]/u;

export function retentionPositions(text: string, start: number, end: number): number[] {
  const positions: number[] = [];
  for (let position = start + 1; position < end; position += 1) {
    const preceding = text.charAt(position - 1);
    if (numeral.test(preceding) || '.．¥￥'.includes(preceding)) {
      positions.push(position);
    } else if ('-~～－到至'.includes(preceding)) {
      const beforeConnector = text.slice(0, position - 1).replace(/[ \t　]+$/u, '');
      if (numeral.test(beforeConnector.slice(-1))) positions.push(position);
    }
  }
  return positions;
}

export function insertLineBreaks(
  text: string,
  insertions: readonly (readonly [position: number, block: string])[],
): string {
  let from = 0;
  let result = '';
  for (const [position, block] of insertions) {
    result += text.slice(from, position) + block;
    from = position;
  }
  return result + text.slice(from);
}

export async function expectAmountOutput(input: string, expected: string) {
  for (const [mode, deltas] of inputVariants(input)) {
    const context = `${mode} ${JSON.stringify(input)}`;
    const result = await runGuardInput(deltas, false);
    expect(result.text, context).toBe(expected);
    expect(result.summary.filterHits, context).toEqual(['amount']);
  }
}
