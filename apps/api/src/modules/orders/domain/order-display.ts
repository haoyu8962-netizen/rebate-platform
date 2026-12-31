// B1-08zzp: the display columns of an order (商品标题、商品图、店铺名、件数、佣金比例), taken from
// UnionOrder.display. What was bought is written once: on import, else the first time a report
// carries it; a stored value is never replaced, so what the buyer saw on the order stays. The
// commission rate follows the union as the commission does (BR-CALC-15): the report that sets the
// amount sets the rate, whatever its time (BR-ATTR-01: by default no report is dropped as older), so
// a rate the report carries always belongs to its amount. A report without a field clears nothing.
// They are outside the content hash and never decide status, attribution or an amount.
import type { UnionOrder } from '../../union/index.ts';

export interface OrderDisplayColumns {
  readonly title: string | null;
  readonly image_url: string | null;
  readonly shop_name: string | null;
  readonly quantity: number | null;
  readonly commission_rate_bp: number | null;
}

export type OrderDisplayPatch = {
  -readonly [K in keyof OrderDisplayColumns]?: NonNullable<OrderDisplayColumns[K]>;
};

const COLUMNS = ['title', 'image_url', 'shop_name', 'quantity', 'commission_rate_bp'] as const;

/** The columns this report changes: a null one it can fill, and a moved rate; empty = no write. */
export function orderDisplayPatch(
  stored: OrderDisplayColumns,
  order: Pick<UnionOrder, 'display'>,
): OrderDisplayPatch {
  const reported = order.display;
  if (reported === undefined) return {};
  return Object.fromEntries(
    COLUMNS.flatMap((column) => {
      const value = reported[column];
      const writes =
        value !== null &&
        (stored[column] === null || (column === 'commission_rate_bp' && stored[column] !== value));
      return writes ? [[column, value]] : [];
    }),
  );
}
