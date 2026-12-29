// B1-08zzp: the display fields of an order row (商品标题、商品图、店铺名、件数、佣金比例), read by every
// union adapter from its own order payload. They never decide attribution, amounts or refunds, so a
// missing or malformed value is null here and never rejects the row or raises an alert.
/**
 * Display only; null = the union gave none (orders keeps what it has). Left out of the order content
 * hash (orders domain/content-hash.ts): a changed title alone is not a changed order.
 */
export interface UnionOrderDisplay {
  readonly title: string | null;
  /** Absolute https address. */
  readonly image_url: string | null;
  readonly shop_name: string | null;
  /**
   * Bought pieces (≥ 1) as the union reports them. Pinduoduo and Taobao only: JD's goes through
   * UnionOrder.quantity, which takes part in its refund rule (BR-FUND-03 细则「已退件数与件数」).
   */
  readonly quantity: number | null;
  /** Union commission rate, 1/10000. */
  readonly commission_rate_bp: number | null;
}
