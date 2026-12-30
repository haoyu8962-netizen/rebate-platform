// 内容管理的地址：/content 两个页签（?tab=agreements 为协议），/content/articles/new 新建文章，
// /content/articles/<article_id> 一篇文章，/content/agreements/<type> 一类协议。
import type { AgreementType } from './model.ts';

export const CONTENT_MENU_ID = 'content';
export const ARTICLES_PATH = `/${CONTENT_MENU_ID}`;
export const AGREEMENTS_PATH = `/${CONTENT_MENU_ID}?tab=agreements`;
export const NEW_ARTICLE_PATH = `/${CONTENT_MENU_ID}/articles/new`;

/** Every AgreementType, in the order the page lists them; a missing one does not compile. */
const TYPE_ORDER = {
  privacy: 0,
  agreement: 1,
  labor_agreement: 2,
  sdk_list: 3,
  collect_list: 4,
} as const satisfies Record<AgreementType, number>;
export const AGREEMENT_TYPES = Object.keys(TYPE_ORDER) as readonly AgreementType[];

export type ContentRoute =
  | { readonly kind: 'article-new' }
  | { readonly kind: 'article'; readonly articleId: string }
  | { readonly kind: 'agreement'; readonly type: AgreementType };

const SUBPAGE = /^content\/(articles|agreements)\/([^/]+)\/?$/;

/**
 * The subpage an address (without its leading slash) names, else undefined: the list itself, an
 * unknown agreement type and every other page.
 */
export function contentRouteOf(path: string): ContentRoute | undefined {
  const found = SUBPAGE.exec(path);
  if (found === null) return undefined;
  let name = found[2]!;
  try {
    name = decodeURIComponent(name);
  } catch {
    // Not valid percent-encoding: taken as it is, and the server knows no such article.
  }
  if (found[1] === 'agreements') {
    const type = AGREEMENT_TYPES.find((one) => one === name);
    return type === undefined ? undefined : { kind: 'agreement', type };
  }
  return name === 'new' ? { kind: 'article-new' } : { kind: 'article', articleId: name };
}

export const articlePath = (articleId: string): string =>
  `/${CONTENT_MENU_ID}/articles/${encodeURIComponent(articleId)}`;
export const agreementPath = (type: AgreementType): string =>
  `/${CONTENT_MENU_ID}/agreements/${type}`;
