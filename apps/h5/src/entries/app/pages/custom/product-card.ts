import type { Schema } from '@couli/contracts-ts';
import { formatYuan } from '@couli/money';
import type { PlatformKey } from '../../../../components/platform/index.ts';
import { t } from '../../../../shared/texts.ts';
import { customTexts } from '../../../../texts/custom.ts';

// ProductCard → what the campaign page shows, with the same wording as the native cards
// (BR-PRICE-04, 05, 07, 08, 17, 22; BR-PROD-04; BR-TEXT-10). Formatting only, no amount is computed.

export type ProductCard = Schema<'ProductCard'>;

/** The disclaimer keys this page has a text for; other keys are not shown. */
export type DisclaimerKey =
  'price_basis' | 'price_basis.general' | 'rebate_estimate' | 'rebate_compare';

export interface ProductCardView {
  card: ProductCard;
  platform: PlatformKey | null;
  title: string;
  image: string | null;
  adLabel: string | null;
  tags: string[];
  price: { label: string; amount: string; detail: string };
  /** Short sentences beside the price: presale, spec. */
  notes: string[];
  rebate: { text: string; isAmount: boolean } | null;
  disclaimerKeys: DisclaimerKey[];
}

const DISCLAIMERS: Readonly<Record<DisclaimerKey, () => string>> = {
  price_basis: () => t('price_basis'),
  'price_basis.general': () => t('price_basis.general'),
  rebate_estimate: () => t('rebate_estimate'),
  rebate_compare: () => t('rebate_compare'),
};

export function disclaimerText(key: DisclaimerKey): string {
  return DISCLAIMERS[key]();
}

function isDisclaimerKey(key: string): key is DisclaimerKey {
  return Object.hasOwn(DISCLAIMERS, key);
}

function platformName(platform: string): string {
  switch (platform) {
    case 'taobao':
      return t('platform.tag.taobao');
    case 'jd':
      return t('platform.tag.jd');
    case 'pdd':
      return t('platform.tag.pdd');
    default:
      return '';
  }
}

function badgePlatform(card: ProductCard): PlatformKey | null {
  switch (card.platform) {
    case 'taobao':
      return card.shop_type === 'tmall' ? 'tmall' : 'taobao';
    case 'jd':
    case 'pdd':
      return card.platform;
    default:
      return null;
  }
}

function fen(value: unknown): bigint | null {
  return typeof value === 'number' && Number.isSafeInteger(value) ? BigInt(value) : null;
}

function nonEmpty(value: string | null | undefined): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/** A malformed list costs the card its labels, not the page. */
function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && item !== '')
    : [];
}

function mapPrice(card: ProductCard): ProductCardView['price'] | null {
  const before = fen(card.price_fen);
  const coupon = fen(card.coupon_fen);
  const final = fen(card.final_price_fen);
  if (before === null || coupon === null || final === null) return null;
  const words = card.platform === 'pdd' ? customTexts.pddPrice : customTexts.price;
  const hasCoupon = coupon > 0n;
  const from = card.price_spec_hint === 'price_from' ? ` ${customTexts.priceFrom}` : '';
  return {
    label: hasCoupon ? words.afterCoupon : words.plain,
    amount: formatYuan(final) + from,
    detail: hasCoupon
      ? `${words.beforeCoupon} ${formatYuan(before)} · ${customTexts.coupon} ${formatYuan(coupon)}`
      : customTexts.noCoupon,
  };
}

function mapRebate(card: ProductCard): ProductCardView['rebate'] {
  switch (card.rebate_basis) {
    case 'normal':
    case 'price_compare_risk': {
      const min = fen(card.rebate_min_fen);
      const max = fen(card.rebate_max_fen);
      if (min === null || max === null || min < 0n || min > max || max === 0n) return null;
      const from = min === max ? '' : `${formatYuan(min)}–`;
      return { text: `${t('tag.rebate')} ${from}${formatYuan(max)}`, isAmount: true };
    }
    case 'login_required':
      return { text: t('rebate_login_to_view'), isAmount: false };
    default:
      return null;
  }
}

/**
 * Cards never shown, whatever the column count and with no text in their place (BR-PRICE-08): no
 * product to open or amount unknown, neither title nor image, no rebate. A missing price is the
 * other case, see mapProductCard.
 */
function isLeftOut(card: ProductCard): boolean {
  return (
    nonEmpty(card.product_key) === null ||
    card.rebate_basis === 'amount_unknown' ||
    card.availability === 'price_unavailable' ||
    (nonEmpty(card.title) === null && nonEmpty(card.image) === null) ||
    card.rebate_basis === 'no_rebate' ||
    (card.rebate_basis === 'normal' && card.rebate_max_fen === 0)
  );
}

/**
 * null: the card is not shown at all. `notLaunched`: features.platform_status of the card's
 * platform is not_launched.
 */
export function mapProductCard(card: ProductCard, notLaunched: boolean): ProductCardView | null {
  const price = mapPrice(card);
  if (price === null || isLeftOut(card)) return null;
  const presale = t('tag.presale');
  const notes: string[] = [];
  if (card.is_presale) notes.push(t('presale.price_note'));
  if (card.price_spec_hint === 'spec_uncertain') notes.push(t('spec_min_price_note'));
  const rebate = notLaunched
    ? {
        text: t('error.50301.not_launched', { platform_name: platformName(card.platform) }),
        isAmount: false,
      }
    : mapRebate(card);
  return {
    card,
    platform: badgePlatform(card),
    title: card.title ?? '',
    image: nonEmpty(card.image),
    adLabel: nonEmpty(card.ad_label),
    // is_presale alone decides the presale label, so it never shows twice.
    tags: [
      ...(card.is_presale ? [presale] : []),
      ...strings(card.benefit_tags).filter((tag) => tag !== presale),
    ],
    price,
    notes,
    rebate,
    disclaimerKeys: [...new Set(strings(card.disclaimer_keys))].filter(
      (key): key is DisclaimerKey =>
        isDisclaimerKey(key) && !(notLaunched && key === 'rebate_estimate'),
    ),
  };
}

/**
 * Keys of the full text at the end of the page (BR-PRICE-03, BR-PRICE-17), merged like the native
 * lists: price sentence first and only the general one when both occur; rebate_estimate always
 * with a normal card that shows an amount, never when no card shows one.
 */
export function footerKeys(views: readonly ProductCardView[]): DisclaimerKey[] {
  const keys = new Set(views.flatMap((view) => view.disclaimerKeys));
  if (keys.has('price_basis.general')) keys.delete('price_basis');
  const withAmount = views.filter((view) => view.rebate?.isAmount === true);
  if (withAmount.length === 0) keys.delete('rebate_estimate');
  if (withAmount.some((view) => view.card.rebate_basis === 'normal')) keys.add('rebate_estimate');
  const isPrice = (key: DisclaimerKey): boolean => key.startsWith('price_basis');
  return [...[...keys].filter(isPrice), ...[...keys].filter((key) => !isPrice(key))];
}
