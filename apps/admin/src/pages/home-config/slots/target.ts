// The jump targets offered by name (contracts/routes.json: in_app routes an operator links to) and
// the local check of a target. Core entries are not offered: the server refuses them on the slots
// of BR-TEXT-28. Any other route stays as it is and can be typed.
import { platform } from '@couli/contracts-ts';
import { rawCodePointLength } from '../../../text-length.ts';
import { homeConfigTexts } from '../../../texts/home-config.ts';
import { isRecord, type Errors, type Json } from './convert.ts';

const t = homeConfigTexts.target;

/**
 * What the form checks of one parameter; a text unless `object`. The form checks only what it can
 * edit: a parameter without a field (`jsonOnly`) has its type checked and nothing else. Its value
 * can only come from the JSON editor; on the me, search and custom pages the server checks it
 * against contracts/routes.json at save, on the home page params are open.
 */
export interface ParamRule {
  readonly required?: true;
  readonly object?: true;
  /** Lengths in Unicode code points, as the server counts them. */
  readonly min?: number;
  readonly max?: number;
  readonly values?: readonly string[];
  readonly address?: true;
  /** The form has no field for it: it is shown as written. */
  readonly jsonOnly?: true;
}
type ParamRules = Readonly<Record<string, ParamRule>>;

export const EXTERNAL_ROUTE = 'ExternalPage';

const PLATFORM: ParamRule = { values: platform };
const ADDRESS: ParamRule = { required: true, max: 2048, address: true };
const ARTICLE: ParamRules = { article_id: { min: 1 } };

/**
 * Every parameter routes.json has for these routes; convert.test.ts compares the two. A custom page
 * is no route here: installed apps do not know one, so it is opened as WebPage with its address.
 */
export const TARGET_ROUTES: Readonly<Record<string, ParamRules>> = {
  Search: { q: { max: 100 }, platform: PLATFORM },
  ProductDetail: {
    platform: { ...PLATFORM, required: true },
    product_key: { required: true, min: 3, max: 128 },
    item_ref: { jsonOnly: true },
  },
  Help: ARTICLE,
  Notice: ARTICLE,
  Rules: {},
  Messages: {},
  AgentChat: { context: { object: true, jsonOnly: true } },
  InviteBackfill: { source: { jsonOnly: true } },
  Home: {},
  Me: {},
  About: {},
  WebPage: { url: ADDRESS },
  [EXTERNAL_ROUTE]: {
    url: ADDRESS,
    title: { max: 20 },
    nav_style: { jsonOnly: true },
  },
};

/** The parameters of a route offered by name; undefined for any other route. */
export function paramsOf(route: unknown, allowExternal: boolean): ParamRules | undefined {
  if (typeof route !== 'string' || !Object.hasOwn(TARGET_ROUTES, route)) return undefined;
  return route === EXTERNAL_ROUTE && !allowExternal ? undefined : TARGET_ROUTES[route];
}

// A host, then a path, a query, a fragment or the end.
const HTTPS_ADDRESS = /^https:\/\/[^\s/?#]+(?:[/?#]|\s*$)/;

export interface TargetProblem {
  readonly reason: keyof typeof t.errors;
  readonly text: string;
}

const problem = (reason: Exclude<TargetProblem['reason'], 'short' | 'long'>): TargetProblem => ({
  reason,
  text: t.errors[reason],
});

function paramProblem(rule: ParamRule | undefined, value: unknown): TargetProblem | undefined {
  if (rule === undefined) return problem('unknown');
  if (rule.object === true) return isRecord(value) ? undefined : problem('shape');
  if (typeof value !== 'string') return problem('shape');
  const length = rawCodePointLength(value);
  if (rule.min !== undefined && length < rule.min)
    return length === 0 ? problem('param') : { reason: 'short', text: t.errors.short(rule.min) };
  if (rule.address === true && !HTTPS_ADDRESS.test(value)) return problem('url');
  if (rule.max !== undefined && length > rule.max)
    return { reason: 'long', text: t.errors.long(rule.max) };
  return rule.values?.includes(value) === false ? problem('choice') : undefined;
}

/**
 * What is wrong with a target, by path relative to it. The parameters of a route offered by name
 * follow TARGET_ROUTES; content rules (host, core entries) and other routes are the server's.
 */
export function targetProblems(
  value: Json | undefined,
  { allowExternal, required }: { readonly allowExternal: boolean; readonly required: boolean },
): Readonly<Record<string, TargetProblem>> {
  if (value === undefined) return required ? { route: problem('required') } : {};
  const route = value['route'];
  if (typeof route !== 'string' || route.trim() === '') return { route: problem('required') };
  if (route === EXTERNAL_ROUTE && !allowExternal) return { route: problem('external') };
  const params = value['params'] === undefined ? {} : value['params'];
  if (!isRecord(params)) return { params: problem('shape') };
  const rules = paramsOf(route, allowExternal);
  if (rules === undefined) return {};
  const problems: Record<string, TargetProblem> = {};
  for (const [key, rule] of Object.entries(rules))
    if (rule.required === true && params[key] === undefined)
      problems[`params.${key}`] = problem('param');
  for (const [key, param] of Object.entries(params)) {
    const found = paramProblem(Object.hasOwn(rules, key) ? rules[key] : undefined, param);
    if (found !== undefined) problems[`params.${key}`] = found;
  }
  return problems;
}

/** The texts of `targetProblems`. */
export function targetErrors(...of: Parameters<typeof targetProblems>): Errors {
  return Object.fromEntries(
    Object.entries(targetProblems(...of)).map(([path, { text }]) => [path, text]),
  );
}
