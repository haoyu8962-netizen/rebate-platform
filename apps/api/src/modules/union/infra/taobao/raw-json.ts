// B1-04zzzzj：淘宝报文「数字保原文」的解析树与写回只在这里一份（原 orders.ts rawJsonText、
// punishments.ts / refunds.ts 两份 literalJson 逐字相同，合一后输出逐字节不变）。类放这里而不是
// orders.ts，是为了 orders.ts 引用写回函数时不成环（no-circular）；orders.ts 照旧再导出它。
// 维权、违规两处坏行共用的行内容指纹（taobaoRowHash）与「数据库存得下的单号文本」判断
// （taobaoStorableText）也在这里。
import { createHash } from 'node:crypto';

/** A JSON number of the order body, kept as its literal (only made by parseTaobaoOrderBody). */
export class TaobaoRawNumber {
  readonly text: string;

  constructor(text: string) {
    this.text = text;
  }
}

/**
 * B1-04zzzzj: JSON text of a parseTaobaoRawData tree, every TaobaoRawNumber written as its literal
 * (replaces orders.ts rawJsonText and the two literalJson copies in punishments.ts / refunds.ts).
 */
export function taobaoRawJsonText(value: unknown): string {
  if (value instanceof TaobaoRawNumber) return value.text;
  if (Array.isArray(value)) return `[${value.map(taobaoRawJsonText).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const members = Object.entries(value).map(
      ([name, member]) => `${JSON.stringify(name)}:${taobaoRawJsonText(member)}`,
    );
    return `{${members.join(',')}}`;
  }
  return JSON.stringify(value);
}

/** `value` with the members of every object sorted by name; number literals are kept. */
function sortedMembers(value: unknown): unknown {
  if (value instanceof TaobaoRawNumber) return value;
  if (Array.isArray(value)) return value.map(sortedMembers);
  if (typeof value !== 'object' || value === null) return value;
  const record = value as Readonly<Record<string, unknown>>;
  return Object.fromEntries(
    Object.keys(record)
      .sort()
      .map((name) => [name, sortedMembers(record[name])]),
  );
}

/**
 * JSON text of a parseTaobaoRawData value, whatever the order of its members (number literals as
 * received): two values taobaoRowHash holds for the same give the same text.
 */
export function taobaoSortedJsonText(value: unknown): string {
  return taobaoRawJsonText(sortedMembers(value));
}

/**
 * The first 32 hex digits of the sha256 of a parseTaobaoRawData row, whatever the order of its
 * members (number literals as received): the content mark of a refused refund / punishment row.
 */
export function taobaoRowHash(row: unknown): string {
  return createHash('sha256').update(taobaoSortedJsonText(row)).digest('hex').slice(0, 32);
}

/**
 * Whether a key text of a refund / punishment row (an order number, a refund number, a settle
 * month) can be stored as it is: PostgreSQL text and jsonb hold no NUL (U+0000), so a value with one
 * is read as a bad one (the row is skipped and warned). A lone surrogate is not refused here: the
 * driver sends it as U+FFFD.
 */
export function taobaoStorableText(text: string): boolean {
  return !text.includes('\u0000');
}
