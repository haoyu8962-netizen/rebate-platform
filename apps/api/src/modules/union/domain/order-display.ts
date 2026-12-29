// B1-08zzp: the display fields of an order row (商品标题、商品图、店铺名、件数、佣金比例), read by every
// union adapter from its own order payload. They never decide attribution, amounts or refunds, so a
// missing or malformed value is null here and never rejects the row or raises an alert.
import { InvalidAmount, InvalidRatio, pctStrToBp } from '@couli/money';
import { normalizeItemImages } from './item-images.ts';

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

/** The raw values an adapter read; any of them may be missing or malformed. */
export interface RawOrderDisplay {
  readonly title?: unknown;
  readonly image_url?: unknown;
  readonly shop_name?: unknown;
  readonly quantity?: unknown;
  readonly commission_rate_bp?: bigint | null;
}

const INT4_MAX = 2_147_483_647;
const MAX_BP = 10_000n;

/** Trimmed text; NUL is dropped because PostgreSQL text cannot hold it. */
function text(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const clean = value.replaceAll('\u0000', '').trim();
  return clean === '' ? null : clean;
}

/** Taobao sends `//host/…` and some unions `http://…`; both are the same picture over https. */
function image(value: unknown): string | null {
  const url = text(value);
  if (url === null) return null;
  const https = url.startsWith('//') ? `https:${url}` : url.replace(/^http:\/\//u, 'https://');
  const clean = normalizeItemImages({ main_image_url: https }).main_image_url;
  // Parsed too: a stored address is never replaced, and the order pages show only one that parses.
  return clean !== undefined && URL.canParse(clean) ? clean : null;
}

function pieces(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= INT4_MAX
    ? value
    : null;
}

/** A percentage as the wire wrote it ("10.00") → bp; null when it is not one. */
export function displayPercentBp(value: string | null): bigint | null {
  if (value === null) return null;
  try {
    return pctStrToBp(value);
  } catch (error) {
    if (error instanceof InvalidRatio || error instanceof InvalidAmount) return null;
    throw error;
  }
}

export function orderDisplay(raw: RawOrderDisplay): UnionOrderDisplay {
  const bp = raw.commission_rate_bp ?? null;
  return Object.freeze({
    title: text(raw.title),
    image_url: image(raw.image_url),
    shop_name: text(raw.shop_name),
    quantity: pieces(raw.quantity),
    commission_rate_bp: bp !== null && bp >= 0n && bp <= MAX_BP ? Number(bp) : null,
  });
}
