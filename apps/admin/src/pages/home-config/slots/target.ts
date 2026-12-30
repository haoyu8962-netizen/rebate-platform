// The jump targets offered by name (contracts/routes.json: in_app routes an operator links to) and
// the local check of a target. Core entries are not offered: the server refuses them on the slots
// of BR-TEXT-28. Any other route stays as it is and can be typed.
import { homeConfigTexts } from '../../../texts/home-config.ts';
import { isRecord, type Errors, type Json } from './convert.ts';

const t = homeConfigTexts.target;

export interface TargetParam {
  readonly key: 'q' | 'platform' | 'product_key' | 'article_id' | 'url' | 'title';
  readonly required?: true;
  readonly max?: number;
}

export const EXTERNAL_ROUTE = 'ExternalPage';

export const TARGET_ROUTES: Readonly<Record<string, readonly TargetParam[]>> = {
  Search: [{ key: 'q', max: 100 }, { key: 'platform' }],
  ProductDetail: [
    { key: 'platform', required: true },
    { key: 'product_key', required: true, max: 128 },
  ],
  Help: [{ key: 'article_id' }],
  Notice: [{ key: 'article_id' }],
  Rules: [],
  Messages: [],
  AgentChat: [],
  InviteBackfill: [],
  Home: [],
  Me: [],
  About: [],
  WebPage: [{ key: 'url', required: true, max: 2048 }],
  [EXTERNAL_ROUTE]: [
    { key: 'url', required: true, max: 2048 },
    { key: 'title', max: 20 },
  ],
};

/** The parameters of a route offered by name; undefined for any other route. */
export function paramsOf(
  route: unknown,
  allowExternal: boolean,
): readonly TargetParam[] | undefined {
  if (typeof route !== 'string' || !Object.hasOwn(TARGET_ROUTES, route)) return undefined;
  return route === EXTERNAL_ROUTE && !allowExternal ? undefined : TARGET_ROUTES[route];
}

const HTTPS_ADDRESS = /^https:\/\/[^\s/?#]+\S*$/;

/** Errors by path relative to the target; content rules (host, core entries) are the server's. */
export function targetErrors(
  value: Json | undefined,
  { allowExternal, required }: { readonly allowExternal: boolean; readonly required: boolean },
): Errors {
  if (value === undefined) return required ? { route: t.errors.required } : {};
  const route = value['route'];
  if (typeof route !== 'string' || route.trim() === '') return { route: t.errors.required };
  if (route === EXTERNAL_ROUTE && !allowExternal) return { route: t.errors.external };
  const params = isRecord(value['params']) ? value['params'] : {};
  const errors: Record<string, string> = {};
  for (const { key, required: needed } of paramsOf(route, allowExternal) ?? []) {
    const param = params[key];
    if (param === undefined) {
      if (needed) errors[`params.${key}`] = t.errors.param;
    } else if (key === 'url' && !(typeof param === 'string' && HTTPS_ADDRESS.test(param)))
      errors[`params.${key}`] = t.errors.url;
  }
  return errors;
}
