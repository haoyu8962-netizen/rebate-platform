export const thousandsCases = [
  ['只要1,299元包邮。', '1,299元', '只要见卡片包邮。'],
  ['到手价 1,299，很划算。', '1,299', '到手价见卡片，很划算。'],
  ['¥1,299包邮', '¥1,299', '见卡片包邮'],
  ['约1,000-2,000元。', '1,000-2,000元', '约见卡片。'],
  ['约1,000~2,000元。', '1,000~2,000元', '约见卡片。'],
  ['只要12,345.67元。', '12,345.67元', '只要见卡片。'],
  ['只要1,234,567元。', '1,234,567元', '只要见卡片。'],
  ['券后1,299。', '1,299', '券后见卡片。'],
  ['现价 1,299', '1,299', '现价见卡片'],
  ['立减1,000。', '立减1,000', '见卡片。'],
  ['返1,000元红包', '返1,000元', '见卡片红包'],
  ['只要１,２９９元包邮。', '１,２９９元', '只要见卡片包邮。'],
  ['满1,000减100。', '满1,000减100', '见卡片。'],
  ['满10,000减1,000。', '满10,000减1,000', '见卡片。'],
  ['买了2,300元的那款更好。', '2,300元', '买了见卡片的那款更好。'],
] as const;

export function thousandsCommaPositions(input: string, amount: string): number[] {
  const start = input.indexOf(amount);
  if (start === -1) return [];

  const end = start + amount.length;
  const positions: number[] = [];
  for (const match of input.matchAll(/[0-9０-９],(?=[0-9０-９]{3}(?![0-9０-９]))/gu)) {
    const comma = match.index + 1;
    if (comma >= start && comma < end) positions.push(comma + 1);
  }
  return positions;
}
