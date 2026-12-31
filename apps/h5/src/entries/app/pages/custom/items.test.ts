import { expect, it } from 'vitest';
import { loadFirstCards, type ItemsBatch } from './items.ts';

/** A null key stands for a card that is not shown. */
function batch(keys: (string | null)[], next: string | null): ItemsBatch {
  return {
    items: keys.map((key) => ({
      product_key: key,
      title: '耳机',
      price_fen: 3990,
      coupon_fen: 0,
      final_price_fen: 3990,
      rebate_basis: 'normal',
      rebate_min_fen: 269,
      rebate_max_fen: 269,
      availability: 'ok',
    })),
    next_cursor: next,
    has_more: next !== null,
  } as unknown as ItemsBatch;
}

async function run(batches: ItemsBatch[]) {
  const cursors: (string | null)[] = [];
  const cards = await loadFirstCards((cursor) => {
    cursors.push(cursor);
    return Promise.resolve(batches[Math.min(cursors.length, batches.length) - 1]!);
  });
  return { cursors, keys: cards.map((card) => card.product_key) };
}

it.each([
  ['first batch has cards', [batch(['a', null], 'c1')], [null], ['a']],
  ['empty first batch', [batch([null], 'c1'), batch(['b'], 'c2')], [null, 'c1'], ['b']],
  ['no cursor', [batch([], null)], [null], []],
  ['empty cursor', [batch([], '')], [null], []],
  ['same cursor again', [batch([], 'c1'), batch([], 'c1')], [null, 'c1'], []],
  [
    'three follow-ups at most',
    [batch([], 'c1'), batch([], 'c2'), batch([], 'c3'), batch([], 'c4'), batch(['late'], null)],
    [null, 'c1', 'c2', 'c3'],
    [],
  ],
] as [string, ItemsBatch[], (string | null)[], string[]][])(
  '[AC-F1-18b-UNIT#9] %s',
  async (_name, batches, cursors, keys) => {
    expect(await run(batches)).toEqual({ cursors, keys });
  },
);
