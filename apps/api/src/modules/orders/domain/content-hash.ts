// B1-08h（D10-35 第 7 条）：订单 content_hash = sha256 hex，对 UnionOrder 去掉 raw_payload_id、receive_seq（以及只供
// 展示的 display、只说明取数来源的 relation_unreported）、special_id 按空计（淘宝只在一路里给，订单不用它）后的
// 规范 JSON：对象键按码元排序（嵌套同样）、数组保序、bigint → 十进制字符串、Date → ISO、
// undefined 的键省略。同内容不同页（只有 raw_payload_id、receive_seq 不同）得到同一个 hash。
import { createHash } from 'node:crypto';
import { ranksReportsByTime } from './platform-rules/hash-time.ts';
import type { UnionOrder } from '../../union/index.ts';

function canonical(value: unknown): string | undefined {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'string':
    case 'number':
    case 'boolean':
      return JSON.stringify(value);
    case 'bigint':
      return JSON.stringify(value.toString(10));
    case 'object':
      break;
    default:
      return undefined;
  }
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonical(item) ?? 'null').join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of Object.keys(obj).sort()) {
    const text = canonical(obj[key]);
    if (text !== undefined) parts.push(`${JSON.stringify(key)}:${text}`);
  }
  return `{${parts.join(',')}}`;
}

/** Canonical JSON text hashed by orderContentHash (exported for unit tests and diagnostics). */
export function orderCanonicalJson(order: UnionOrder): string {
  const {
    raw_payload_id: _rawPayloadId,
    receive_seq: _receiveSeq,
    display: _display,
    relation_unreported: _relationUnreported,
    ...rest
  } = order;
  void _rawPayloadId;
  void _receiveSeq;
  void _display;
  void _relationUnreported;
  // B1-04zzzzt: only order scene 2 reports special_id and no order column is derived from it.
  const hashed = rest.special_id === undefined ? rest : { ...rest, special_id: null };
  return canonical(hashed) ?? '{}';
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

export function orderContentHash(order: UnionOrder): string {
  return sha256(orderCanonicalJson(order));
}

/**
 * B1-04zzzzt: a report on an order that keeps storedAt is current (dated storedAt or later), undated,
 * or behind (dated earlier). Returns the hash to store for it, then the hashes of the same content
 * from the ranks above, which it repeats too. A lower rank never passes for a higher one, which may
 * still have something to do (BR-CALC-27: a report from behind does not move the subsidy version). So
 * the same reports, in any order, stop writing once each has been seen.
 */
function contentHashes(
  order: UnionOrder,
  storedAt: Date | null,
): readonly [string, ...(readonly string[])] {
  const incomingAt = order.modified_at ?? null;
  if (
    storedAt === null ||
    !ranksReportsByTime(order.platform) ||
    (incomingAt !== null && incomingAt.getTime() >= storedAt.getTime())
  ) {
    return [orderContentHash(order)];
  }
  const undated = { ...order, modified_at: null };
  const above = [
    orderContentHash(undated),
    orderContentHash({ ...order, modified_at: storedAt }),
  ] as const;
  return incomingAt === null ? above : [sha256(`${orderCanonicalJson(undated)} behind`), ...above];
}

/** The hash to store for a report written over an order that keeps storedAt. */
export function syncedContentHash(order: UnionOrder, storedAt: Date | null): string {
  return contentHashes(order, storedAt)[0];
}

/** Whether the report brings nothing new to the order that keeps storedAt and storedHash. */
export function repeatsStoredContent(
  order: UnionOrder,
  storedAt: Date | null,
  storedHash: string | null,
): boolean {
  return storedHash !== null && contentHashes(order, storedAt).includes(storedHash);
}
