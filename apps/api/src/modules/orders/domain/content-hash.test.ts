import { expect, it } from 'vitest';
import type { UnionOrder } from '../../union/index.ts';
import { orderCanonicalJson, orderContentHash } from './content-hash.ts';

const order: UnionOrder = {
  platform: 'jd',
  order_id: 'o-1',
  item_id: null,
  paid_fen: 100n,
  commission_fen: 1n,
  sub_order_id: 's-1',
  raw_payload_id: null,
};

// 错实现：receive_seq 进哈希，归档失败的同内容报文被当成内容变了；或按名字前缀多排除了别的字段。
it('[AC-B2-19c-UNIT#10] receive_seq 与 raw_payload_id 一样不进内容哈希，其余字段照旧', () => {
  const received = { ...order, receive_seq: '41' };
  expect(orderCanonicalJson(received)).toBe(orderCanonicalJson(order));
  expect(orderContentHash(received)).toBe(orderContentHash(order));
  expect(orderContentHash({ ...order, receive_seq: '42' })).toBe(orderContentHash(received));
  expect(orderContentHash({ ...order, raw_payload_id: '41' })).toBe(orderContentHash(received));
  expect(orderContentHash({ ...received, paid_fen: 101n })).not.toBe(orderContentHash(received));
  expect(Object.keys(JSON.parse(orderCanonicalJson(received)) as object)).toEqual([
    'commission_fen',
    'item_id',
    'order_id',
    'paid_fen',
    'platform',
    'sub_order_id',
  ]);
});
