// F1-18a: activity pages, page_key custom:<slug> (BR-TEXT-28). Pure.
import { h5PageBase } from '../h5-base-url.ts';

const PREFIX = 'custom:';

export function isCustomPage(pageKey: string): boolean {
  return pageKey.startsWith(PREFIX);
}

/**
 * `<base>/custom?slug=<slug>` of a custom:<slug> page; null when the stored h5_base_url is missing
 * or unusable. The slug needs no escaping (contract AdminPageKey: [a-z0-9_-]).
 */
export function customPageUrl(h5BaseUrl: unknown, pageKey: string): string | null {
  const base = typeof h5BaseUrl === 'string' ? h5PageBase(h5BaseUrl) : null;
  return base === null ? null : `${base}/custom?slug=${pageKey.slice(PREFIX.length)}`;
}
