// 文章编辑的纯函数：草稿与请求体、填写检查、服务端字段错误，以及写操作没有明确结果（或 20902）时，
// 用重新读到的文章判断这次写到底有没有生效。
import type { Schema } from '@couli/contracts-ts';
import { rawCodePointLength } from '../../text-length.ts';
import { contentTexts } from '../../texts/content.ts';
import { EMPTY_DOC, bodyError } from './body.ts';
import { openBody } from './editor-schema.ts';
import {
  beijingTime,
  instantOf,
  splitFields,
  type ArticleCategory,
  type HelpSection,
} from './model.ts';

const t = contentTexts.errors;

export type Article = Schema<'AdminArticle'>;
export type ArticleVersion = Schema<'AdminArticleVersion'>;
export type ArticleRow = Schema<'AdminArticleSummary'>;
export type ArticleList = Schema<'AdminArticleList'>;
export type CreateRequest = Schema<'AdminArticleCreateRequest'>;
export type DraftRequest = Schema<'AdminArticleDraftRequest'>;
export type PublishRequest = Schema<'AdminArticlePublishRequest'>;
export type OfflineRequest = Schema<'AdminArticleOfflineRequest'>;
type ContentFields = Omit<DraftRequest, 'expected_row_version'>;

/** Agreements are written on their own tab (the server refuses them here). */
export type EditableCategory = Exclude<ArticleCategory, 'agreement'>;
export const EDITABLE_CATEGORIES: readonly EditableCategory[] = ['help', 'rule', 'notice'];

export interface ArticleDraft {
  readonly category: EditableCategory;
  readonly title: string;
  /** The tiptap JSON string as it will be sent. */
  readonly body: string;
  readonly section: HelpSection | undefined;
  readonly rank: number | undefined;
  readonly closable: boolean;
  /** Beijing `YYYY-MM-DD HH:mm:ss`, '' for none. */
  readonly end: string;
}

const EMPTY_DRAFT: ArticleDraft = {
  category: 'help',
  title: '',
  body: JSON.stringify(EMPTY_DOC),
  section: undefined,
  rank: undefined,
  closable: true,
  end: '',
};

export interface OpenedDraft {
  readonly draft: ArticleDraft;
  /** The stored body does not fit the editor, which starts empty instead. */
  readonly unreadable: boolean;
}

/** The newest version as a draft, or an empty one for a new article. */
export function openDraft(article: Article | undefined): OpenedDraft {
  const newest = article?.versions[0];
  if (article === undefined || newest === undefined || article.category === 'agreement')
    return { draft: EMPTY_DRAFT, unreadable: false };
  const doc = openBody(newest.body);
  return {
    unreadable: doc === undefined,
    draft: {
      category: article.category,
      title: newest.title,
      body: JSON.stringify(doc ?? EMPTY_DOC),
      section: newest.help_section,
      rank: newest.faq_rank,
      closable: newest.notice_closable,
      end: newest.notice_end_at === null ? '' : beijingTime(newest.notice_end_at),
    },
  };
}

export type DraftField = keyof ArticleDraft;
export type DraftErrors = Partial<Record<DraftField, string>>;

/** The fields shown for this category; the others are neither sent nor counted. */
function fieldsFor(category: EditableCategory): readonly DraftField[] {
  const shared: readonly DraftField[] = ['category', 'title', 'body'];
  if (category === 'help') return [...shared, 'section', 'rank'];
  return category === 'notice' ? [...shared, 'closable', 'end'] : shared;
}

export function changedCount(draft: ArticleDraft, base: ArticleDraft): number {
  return fieldsFor(draft.category).filter((field) => draft[field] !== base[field]).length;
}

export function checkDraft(draft: ArticleDraft): DraftErrors {
  const errors: DraftErrors = {};
  const title = draft.title.trim();
  if (title === '' || rawCodePointLength(title) > 100) errors.title = t.title;
  const body = bodyError(draft.body);
  if (body !== undefined) errors.body = body;
  const { rank } = draft;
  if (draft.category === 'help' && rank !== undefined)
    if (!Number.isInteger(rank) || rank < 1 || rank > 999) errors.rank = t.rank;
  if (draft.category === 'notice' && !draft.closable && draft.end === '') errors.end = t.end;
  return errors;
}

/** What is sent of a checked draft: only the fields its category has. */
export function contentOf(draft: ArticleDraft): ContentFields {
  const end = draft.end === '' ? undefined : instantOf(draft.end);
  return {
    title: draft.title.trim(),
    body: draft.body,
    ...(draft.category === 'help'
      ? {
          ...(draft.section === undefined ? {} : { help_section: draft.section }),
          ...(draft.rank === undefined ? {} : { faq_rank: draft.rank }),
        }
      : {}),
    ...(draft.category === 'notice'
      ? {
          notice_closable: draft.closable,
          notice_end_at: end === undefined ? null : new Date(end).toISOString(),
        }
      : {}),
  };
}

const sameInstant = (a: string | null | undefined, b: string | null | undefined): boolean =>
  (a ?? null) === (b ?? null) ||
  (typeof a === 'string' && typeof b === 'string' && Date.parse(a) === Date.parse(b));

function holds(row: ArticleVersion | undefined, sent: ContentFields): boolean {
  return (
    row !== undefined &&
    row.title === sent.title &&
    row.body === sent.body &&
    row.help_section === sent.help_section &&
    row.faq_rank === sent.faq_rank &&
    row.notice_closable === (sent.notice_closable ?? true) &&
    sameInstant(row.notice_end_at, sent.notice_end_at)
  );
}

/** One write as it was sent. `version` of a save: the number its draft gets. */
export type ArticleWrite =
  | { readonly kind: 'create'; readonly request: CreateRequest }
  | { readonly kind: 'save'; readonly request: DraftRequest; readonly version: number }
  | { readonly kind: 'publish'; readonly request: PublishRequest }
  | { readonly kind: 'offline'; readonly request: OfflineRequest };

export const versionOf = (article: Article, version: number): ArticleVersion | undefined =>
  article.versions.find((row) => row.version === version);

/** `none`: nothing has changed (yet); `changed`: somebody else's write came first. */
export type WriteResult = 'done' | 'none' | 'changed';

/** What became of `write`, judged by the article as it is now. */
export function resultOf(write: ArticleWrite, article: Article): WriteResult {
  const otherwise = (expected: number): WriteResult =>
    article.row_version === expected ? 'none' : 'changed';
  switch (write.kind) {
    case 'create':
      return article.category === write.request.category &&
        holds(versionOf(article, 1), write.request)
        ? 'done'
        : 'changed';
    case 'save':
      return holds(versionOf(article, write.version), write.request)
        ? 'done'
        : otherwise(write.request.expected_row_version);
    case 'publish': {
      const row = versionOf(article, write.request.version);
      const at = write.request.published_at;
      return row?.status === 'published' && (at === undefined || sameInstant(row.published_at, at))
        ? 'done'
        : otherwise(write.request.expected_row_version);
    }
    case 'offline':
      return article.versions.some((row) => row.status === 'published')
        ? otherwise(write.request.expected_row_version)
        : 'done';
  }
}

export interface Refused {
  readonly errors: DraftErrors;
  /** The forbidden words hit, in words of the page; undefined for none. */
  readonly words: string | undefined;
  readonly named: readonly string[];
}

/** 20001 `data.fields` beside the fields of the form. */
export function refusedFields(fields: readonly string[]): Refused {
  const { named, words, body } = splitFields(fields);
  const errors: DraftErrors = {};
  if (named.includes('title')) errors.title = words.length > 0 ? t.titleWords : t.title;
  if (body !== undefined) errors.body = body;
  if (named.includes('notice_end_at')) errors.end = t.end;
  if (named.includes('help_section')) errors.section = t.section;
  if (named.includes('faq_rank')) errors.rank = t.rank;
  return { errors, words: words.length === 0 ? undefined : t.words(words), named };
}

/** The versions 【整篇下线】 takes offline, oldest first. */
export const publishedVersions = (article: Article): number[] =>
  article.versions
    .filter((row) => row.status === 'published')
    .map((row) => row.version)
    .reverse();
