// B1-06zd (D10-510): our Taobao promotion link. Rule tests: test/spec/linking/promo-url/**.
// What a conversion gives: taobaoPromotionOf picks the share link (short_url, else
// coupon_click_url) and the promotion link (coupon_click_url, else short_url), each https and at
// most 2048 characters as the open's promoOf reads it, and the token or null. The 大淘客 requote is
// never read (BR-PRICE-12). Used by POST /v1/shares in its transaction, which refuses a conversion
// without the token (BR-ATTR-10), and by the open at the click (link-open-taobao.ts). Nothing is
// converted in the background (BR-PRICE-12, TRADE-03).
import type { DB } from '@couli/db';
import type { Kysely } from 'kysely';
import { UnionIdentity, type ConvertResult } from '../../union/index.ts';

/** A user's active Taobao binding, usable for a conversion. */
export interface ActiveTaobaoRelation {
  readonly relationId: string;
  readonly unionAccountId: string;
}

/** What one conversion gives a Taobao link. */
export interface TaobaoPromotion {
  readonly shareUrl: string;
  readonly promoUrl: string;
  readonly tpwd: string | null;
}

const PLATFORM = 'taobao';
const URL_MAX = 2048;

function nonBlank(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/** As the open's promoOf: an https URI of at most 2048 characters. */
function promotionUrl(value: string | undefined): string | null {
  if (value === undefined || value.length === 0 || value.length > URL_MAX) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && parsed.host !== '' ? value : null;
  } catch {
    return null;
  }
}

/** Null when the conversion carries no usable promotion link: never the plain `url`. */
export function taobaoPromotionOf(result: ConvertResult): TaobaoPromotion | null {
  if (result.kind !== 'url') return null;
  const short = promotionUrl(result.short_url);
  const coupon = promotionUrl(result.coupon_click_url);
  const shareUrl = short ?? coupon;
  const promoUrl = coupon ?? short;
  if (shareUrl === null || promoUrl === null) return null;
  return { shareUrl, promoUrl, tpwd: nonBlank(result.tpwd) ? result.tpwd : null };
}

/**
 * The conversion identity of our Taobao promotion link (BR-ATTR-05/06): the snapshot's slot and
 * relation_id; the user claim is the attr_code, never a user_id.
 */
export class TaobaoPromotionIdentity extends UnionIdentity {
  constructor(input: {
    readonly appId: string;
    readonly promotionSlot: string;
    readonly relationId: string;
    readonly attrCode: string;
  }) {
    super({
      appId: input.appId,
      userId: input.attrCode,
      platform: PLATFORM,
      promotionSlot: input.promotionSlot,
      relationId: input.relationId,
    });
    Object.freeze(this);
  }
}

/** The user's active Taobao binding with a usable relation_id, or null. */
export async function activeTaobaoRelation(
  db: Kysely<DB>,
  appId: string,
  userId: string,
): Promise<ActiveTaobaoRelation | null> {
  const row = await db
    .selectFrom('union_bindings')
    .select(['relation_id', 'union_account_id'])
    .where('app_id', '=', appId)
    .where('user_id', '=', userId)
    .where('platform', '=', PLATFORM)
    .where('status', '=', 'active')
    .executeTakeFirst();
  if (row === undefined || !nonBlank(row.relation_id)) return null;
  return { relationId: row.relation_id, unionAccountId: row.union_account_id };
}

/** links.promo_url can be written once: only while NULL, only before the link's expire_at. */
export async function writePromoUrl(
  executor: Kysely<DB>,
  row: {
    readonly appId: string;
    readonly linkId: string;
    readonly promoUrl: string;
    readonly at: Date;
  },
): Promise<void> {
  await executor
    .updateTable('links')
    .set({ promo_url: row.promoUrl, promo_url_fetched_at: row.at })
    .where('app_id', '=', row.appId)
    .where('link_id', '=', row.linkId)
    .where('promo_url', 'is', null)
    .where('expire_at', '>', row.at)
    .execute();
}
