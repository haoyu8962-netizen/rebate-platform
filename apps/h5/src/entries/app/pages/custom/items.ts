import type { ApiData } from '../../../../shared/api/index.ts';
import { mapProductCard, type ProductCard } from './product-card.ts';

export type ItemsBatch = ApiData<'GET', '/v1/pages/{page_key}/sections/{section_id}/items'>;

/** Extra batches asked for while no batch had a card to show. */
const MAX_FOLLOW_UPS = 3;

/**
 * The first batch with a card to show, as the native grids do. `limit` of the data source is the
 * batch size, not the total, so later batches are never fetched once there is something to show.
 */
export async function loadFirstCards(
  fetchBatch: (cursor: string | null) => Promise<ItemsBatch>,
): Promise<ProductCard[]> {
  let cursor: string | null = null;
  for (let followUps = 0; ; followUps += 1) {
    const batch: ItemsBatch = await fetchBatch(cursor);
    // Whether a card is shown does not depend on the platform status.
    const cards = batch.items.filter((card) => mapProductCard(card, false) !== null);
    const next = batch.next_cursor;
    if (cards.length > 0 || !next || next === cursor || followUps === MAX_FOLLOW_UPS) return cards;
    cursor = next;
  }
}
