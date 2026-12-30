// Product feedback list (contract adminListProductFeedbacks; feedback.view, read only): the
// conditions, what goes into the request and into the address.
import type { Schema } from '@couli/contracts-ts';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { productFeedbacksTexts as t } from '../../texts/product-feedbacks.ts';

export type Feedback = Schema<'AdminProductFeedbackListItem'>;
export type FeedbackPage = Schema<'AdminProductFeedbackPage'>;

export const FEEDBACKS_URL = '/admin/v1/product-feedbacks';
export const PAGE_SIZE = 20;
export const REASONS = Object.keys(t.reasons);
export const reasonName = (code: string): string => t.reasons[code] ?? code;

export const canReadFeedbacks = (access: Pick<AccessControl, 'can'>): boolean =>
  access.can('feedback.view');

/** Beijing wall-clock text, '' for none. */
export interface Filters {
  readonly platform: string | undefined;
  readonly reason: string | undefined;
  readonly from: string;
  readonly to: string;
}
export const NO_FILTERS: Filters = { platform: undefined, reason: undefined, from: '', to: '' };

/** Own names: the other tabs of the page keep their conditions in the same address. */
export const ADDRESS = {
  keys: ['fb_platform', 'fb_reason', 'fb_from', 'fb_to', 'fb_page'],
} as const;

const TIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
function isoOf(text: string): string | undefined {
  if (!TIME.test(text)) return undefined;
  const iso = `${text.replace(' ', 'T')}+08:00`;
  return Number.isNaN(Date.parse(iso)) ? undefined : iso;
}

/** A window whose start is not before its end matches nothing; the server refuses it. */
export function windowValid({ from, to }: Pick<Filters, 'from' | 'to'>): boolean {
  const start = isoOf(from);
  const end = isoOf(to);
  return start === undefined || end === undefined || Date.parse(start) < Date.parse(end);
}

export function queryOf(filters: Filters, page: number): Record<string, string | number> {
  const from = isoOf(filters.from);
  const to = isoOf(filters.to);
  return {
    page,
    page_size: PAGE_SIZE,
    ...(filters.platform === undefined ? {} : { platform: filters.platform }),
    ...(filters.reason === undefined ? {} : { reason: filters.reason }),
    ...(from === undefined ? {} : { from }),
    // The end is shown as the last second included; the server leaves out `to` itself.
    ...(to === undefined ? {} : { to: new Date(Date.parse(to) + 1000).toISOString() }),
  };
}

export function addressOf(filters: Filters, page: number): Record<string, string | undefined> {
  return {
    fb_platform: filters.platform,
    fb_reason: filters.reason,
    fb_from: filters.from,
    fb_to: filters.to,
    fb_page: page > 1 ? String(page) : undefined,
  };
}

/** Conditions read back from the address; anything unreadable is left out. */
export function startOf(
  values: Readonly<Record<string, string>>,
  platforms: readonly string[],
): { readonly filters: Filters; readonly page: number } {
  const time = (key: string) => (isoOf(values[key] ?? '') === undefined ? '' : (values[key] ?? ''));
  const filters: Filters = {
    platform: platforms.find((one) => one === values['fb_platform']),
    reason: REASONS.find((one) => one === values['fb_reason']),
    from: time('fb_from'),
    to: time('fb_to'),
  };
  const page = Number(values['fb_page']);
  return windowValid(filters)
    ? { filters, page: Number.isInteger(page) && page > 0 ? page : 1 }
    : { filters: NO_FILTERS, page: 1 };
}
