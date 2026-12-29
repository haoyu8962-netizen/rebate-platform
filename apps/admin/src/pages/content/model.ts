// 内容管理两个页签共用的纯函数：契约类型、接口地址、权限、枚举名称、北京时间、错误字段的归类。
import type { Schema } from '@couli/contracts-ts';
import type { StatusMapping } from '../../components/status-tag/index.ts';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { dictName } from '../../providers/dict/index.ts';
import { contentTexts as t } from '../../texts/content.ts';

export type ArticleCategory = Schema<'ArticleCategory'>;
export type ArticleStatus = Schema<'ArticleVersionStatus'>;
export type HelpSection = Schema<'ArticleHelpSection'>;
export type AgreementType = Schema<'AgreementType'>;

export const canReadArticles = (access: AccessControl): boolean => access.can('content.article');
export const canReadAgreements = (access: AccessControl): boolean =>
  access.can('content.agreement');

export const ARTICLES_URL = '/admin/v1/articles';
export const AGREEMENTS_URL = '/admin/v1/agreements';
export const articleUrl = (articleId: string, action?: 'draft' | 'publish' | 'offline'): string =>
  `${ARTICLES_URL}/${encodeURIComponent(articleId)}${action === undefined ? '' : `/${action}`}`;
export const agreementVersionsUrl = (type: AgreementType): string =>
  `${AGREEMENTS_URL}/${type}/versions`;
export const agreementVersionUrl = (type: AgreementType, version: number): string =>
  `${agreementVersionsUrl(type)}/${String(version)}`;

export const PAGE_SIZE = 20;

// Names: the dictionary first; until it has these keys, the contract's own words (texts).
const nameOf =
  <Code extends string>(kind: string, names: Readonly<Record<Code, string>>) =>
  (code: Code): string =>
    dictName(kind, code) ?? (Object.hasOwn(names, code) ? names[code] : code);

export const categoryName = nameOf<ArticleCategory>('articles.category', t.names.category);
export const helpSectionName = nameOf<HelpSection>('articles.help_section', t.names.helpSection);
/** The dictionary has these rows: a missing one shows its code (BR-TEXT-25). */
export const agreementName = (type: AgreementType): string =>
  dictName('agreements.type', type) ?? type;

/** What setting the new version as the minimum does, per type (contract min_version). */
export const MIN_EFFECT = {
  privacy: 'consentAgain',
  agreement: 'consentVoid',
  labor_agreement: 'signAgain',
  sdk_list: 'noticeOnly',
  collect_list: 'noticeOnly',
} as const satisfies Record<AgreementType, keyof typeof t.agreementEditor.minEffects>;

export const CATEGORIES = Object.keys(t.names.category) as readonly ArticleCategory[];
export const HELP_SECTIONS = Object.keys(t.names.helpSection) as readonly HelpSection[];
export const ARTICLE_STATUSES: readonly ArticleStatus[] = ['draft', 'published', 'offline'];

/** What one version row is to the operator: a published one not yet due is scheduled. */
export type VersionState = ArticleStatus | 'scheduled';

export const VERSION_STATE = {
  draft: { label: t.names.status.draft, color: 'default' },
  scheduled: { label: t.names.status.scheduled, color: 'processing' },
  published: { label: t.names.status.published, color: 'success' },
  offline: { label: t.names.status.offline, color: 'default' },
} as const satisfies StatusMapping;

/**
 * The server says which version is current (the largest published one already due), so a larger
 * published one is still waiting for its time; no clock of this browser takes part.
 */
export function versionState(
  row: { readonly version: number; readonly status: ArticleStatus },
  current: number | null,
): VersionState {
  return row.status === 'published' && row.version > (current ?? 0) ? 'scheduled' : row.status;
}

// Time: shown and typed as Beijing time, whatever zone the browser is in.
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

/** `YYYY-MM-DD HH:mm:ss` in Beijing; text that is not a time is shown as is. */
export function beijingTime(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  return new Date(ms + BEIJING_OFFSET_MS).toISOString().slice(0, 19).replace('T', ' ');
}

export const beijingToday = (nowMs: number): string =>
  new Date(nowMs + BEIJING_OFFSET_MS).toISOString().slice(0, 10);

/** The instant of a Beijing `YYYY-MM-DD HH:mm:ss`; undefined when it is not one. */
export function instantOf(text: string): number | undefined {
  const ms = Date.parse(`${text.replace(' ', 'T')}+08:00`);
  return Number.isNaN(ms) ? undefined : ms;
}

/** A lowercase canonical UUIDv7 (contract adminCreateArticle) from a time and 10 random bytes. */
export function uuidV7(nowMs: number, random: Uint8Array): string {
  const hex = (value: number, digits: number): string => value.toString(16).padStart(digits, '0');
  const byte = (index: number): number => random[index] ?? 0;
  const time = hex(nowMs, 12);
  const node = [4, 5, 6, 7, 8, 9].map((index) => hex(byte(index), 2)).join('');
  return [
    time.slice(0, 8),
    time.slice(8),
    `7${hex(((byte(0) & 0x0f) << 8) | byte(1), 3)}`,
    hex(((byte(2) & 0x3f) << 8) | byte(3) | 0x8000, 4),
    node,
  ].join('-');
}

export function codeOf(cause: unknown): number | undefined {
  return cause instanceof AdminApiError ? cause.code : undefined;
}

/** 20001 `data.fields`. */
export function fieldsOf(cause: unknown): string[] {
  const data: unknown = cause instanceof AdminApiError ? cause.data : undefined;
  if (typeof data !== 'object' || data === null) return [];
  const fields = (data as Record<string, unknown>)['fields'];
  return Array.isArray(fields) ? fields.filter((f): f is string => typeof f === 'string') : [];
}

/** What to say about a definite refusal that names no field. */
export function refusalText(cause: unknown): string {
  switch (codeOf(cause)) {
    case 10403:
      return t.errors.noPermission;
    case 42901:
      return t.errors.tooFast;
    case 30701:
      return t.errors.missing;
    case 20001:
      return t.errors.invalid;
    default:
      return cause instanceof AdminApiError && cause.kind === 'api' && cause.msg.trim() !== ''
        ? t.errors.refused(cause.msg)
        : t.errors.failed;
  }
}

export interface SplitFields {
  /** Names of request fields. */
  readonly named: readonly string[];
  /** Forbidden words hit. */
  readonly words: readonly string[];
  /** What is wrong with the body, or undefined when nothing is. */
  readonly body: string | undefined;
}

const NAMED: ReadonlySet<string> = new Set([
  'article_id',
  'category',
  'title',
  'body',
  'version',
  'published_at',
  'notice_end_at',
  'help_section',
  'faq_rank',
  'min_version',
  'requires_resign',
  'legal_confirmed_by',
  'legal_confirm_note',
  'legal_confirmed_on',
]);
// Articles write body paths as `body.content[i]…`, agreements as `content[i]…`.
const BODY_PATH = /^(?:body\.|content(?:\[|$)|(?:attrs|type)(?:\.|$))/;
const TOP_BLOCK = /^(?:body\.)?content\[(\d+)\]/;

/**
 * 20001 `data.fields` is one flat list: field names, then the forbidden words, then paths inside the
 * body. A path ending in `.attrs.href` is a link; any other path marks a forbidden word when words
 * were hit, else something the body may not hold.
 */
export function splitFields(fields: readonly string[]): SplitFields {
  const named = fields.filter((field) => NAMED.has(field));
  const paths = fields.filter((field) => !NAMED.has(field) && BODY_PATH.test(field));
  const words = fields.filter(
    (field) => field !== '' && !NAMED.has(field) && !BODY_PATH.test(field),
  );
  const at = (some: readonly string[]): string => {
    const blocks = some.flatMap((path) => {
      const index = TOP_BLOCK.exec(path)?.[1];
      return index === undefined ? [] : [Number(index) + 1];
    });
    return blocks.length === 0 ? '' : t.errors.blocks([...new Set(blocks)]);
  };
  const links = paths.filter((path) => path.endsWith('.attrs.href'));
  const others = paths.filter((path) => !path.endsWith('.attrs.href'));
  const parts: string[] = [];
  if (links.length > 0) parts.push(t.errors.bodyLinks(at(links)));
  if (others.length > 0)
    parts.push((words.length > 0 ? t.errors.bodyWords : t.errors.bodyUnsupported)(at(others)));
  if (parts.length === 0 && named.includes('body')) parts.push(t.errors.bodyUnsupported(''));
  return { named, words, body: parts.length === 0 ? undefined : t.errors.join(parts) };
}
