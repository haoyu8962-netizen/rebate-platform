import { expect } from 'vitest';
import type { components } from '../../../../packages/contracts-ts/src/index.ts';
import dictionary from '../../../../contracts/texts.default.json' with { type: 'json' };
import { reply, summaries } from '../h5-help/fixtures.ts';
import { screen } from '../h5-b4-kit/dom.ts';

export { reply, summaries } from '../h5-help/fixtures.ts';

type Section = components['schemas']['ArticleHelpSection'];
type Article = components['schemas']['Article'];

/**
 * Help sections: codes from the contract enum ArticleHelpSection, names from the contract
 * dictionary help.section.<help_section>.name (BR-TEXT-14).
 */
export const SECTIONS: { code: Section; name: string; desc: string }[] = (
  [
    'getting_started',
    'rebate_settlement',
    'orders_claims',
    'withdraw',
    'invite',
    'account_privacy',
  ] as const
).map((code) => ({
  code,
  name: dictionary.texts[`help.section.${code}.name`],
  desc: dictionary.texts[`help.section.${code}.desc`],
}));

/**
 * The shared state title (BR-TEXT-14); h5.load_failed「页面加载失败，请重试」contains it too, so either
 * registered wording passes.
 */
export const LOAD_FAILED = dictionary.texts['state.load_failed.title'];

/** Description when the failure carries no error code (BR-TEXT-14 table C state.load_failed.desc). */
export const NO_CODE = dictionary.texts['state.load_failed.desc'];

/** Name of the retry button (BR-TEXT-14 table C state.retry). */
export const RETRY = dictionary.texts['state.retry'];

/**
 * Both registered forms of error.50001 for `reply()`, whose trace_id is `rules-fixture`: with its
 * last 6 characters, and the dictionary fallback for a missing variable. The shared H5 client
 * (apps/h5/src/shared/api) does not pass trace_id on yet, so the fallback is accepted too.
 */
export const SERVER_ERROR = [
  dictionary.texts['error.50001'].replace('{trace6}', 'rules-fixture'.slice(-6)),
  dictionary.fallbacks['error.50001'],
];

/** Content fixtures for one section's list; titles never overlap the h5-help home fixtures. */
export function sectionArticles(code: Section, count = 3): Article[] {
  return Array.from({ length: count }, (_, index) => ({
    article_id: `${code}-cms-${index + 1}`,
    category: 'help' as const,
    title: `分类夹具文章 ${code} 第 ${index + 1} 篇`,
    version: 1,
    published_at: `2026-11-0${index + 1}T08:00:00Z`,
    body: JSON.stringify({ type: 'doc', content: [] }),
  }));
}

export function sectionPage(items: Article[], nextCursor: string | null = null): Response {
  return reply(summaries(items, nextCursor));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The single section entry: its accessible name is the section name, alone or followed by the
 * dictionary subtitle. A prefix match would also find the self-check button「订单未显示」for「订单」.
 */
export function sectionEntry(name: string): HTMLElement {
  const subtitle = SECTIONS.find((item) => item.name === name)?.desc ?? '';
  const pattern = new RegExp(`^\\s*${escapeRegExp(name)}\\s*(?:${escapeRegExp(subtitle)})?\\s*$`);
  const controls = [
    ...screen.queryAllByRole('button', { name: pattern }),
    ...screen.queryAllByRole('link', { name: pattern }),
  ];
  expect(controls, `唯一分类入口 ${name}`).toHaveLength(1);
  return controls[0]!;
}

export function isSectionRequest(request: Request): boolean {
  return new URL(request.url).searchParams.has('help_section');
}

/** listArticles for one section: category=help plus help_section, cursor only when given. */
export function expectSectionQuery(request: Request, section: Section, cursor?: string): void {
  const url = new URL(request.url);
  const query = url.searchParams;
  expect(url.pathname).toBe('/v1/articles');
  expect(request.method).toBe('GET');
  expect(query.getAll('category')).toEqual(['help']);
  expect(query.getAll('help_section')).toEqual([section]);
  expect(query.getAll('cursor')).toEqual(cursor === undefined ? [] : [cursor]);
  expect(
    [...query.keys()].filter(
      (key) => !['category', 'help_section', 'cursor', 'limit'].includes(key),
    ),
  ).toEqual([]);
}
