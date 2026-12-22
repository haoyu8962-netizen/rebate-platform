// 劳务协议页的纯逻辑（F1-08czf，契约 adminListAgreementVersions / adminGetAgreementVersion /
// adminPublishAgreementVersion，BR-WDR-31）：接口地址、正文 JSON 的规整、填写检查、发布结果的核对。
// 文案在 texts/labor-agreement.ts。
import {
  LABOR_AGREEMENT_TEXT_MAX_BYTES,
  renderLaborAgreementText,
  type Schema,
} from '@couli/contracts-ts';
import type { JSONContent } from '@tiptap/core';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';

export type AgreementVersion = Schema<'AdminAgreementVersion'>;
export type AgreementDetail = Schema<'AdminAgreementVersionDetail'>;
export type AgreementList = Schema<'AdminAgreementVersionList'>;
export type PublishRequest = Schema<'AdminAgreementPublishRequest'>;

export const CONTENT_MENU_ID = 'content';
export const LABOR_AGREEMENT_ROUTE = 'content/labor-agreement';
export const LIST_URL = '/admin/v1/agreements';
export const VERSIONS_URL = `${LIST_URL}/labor_agreement/versions`;
export const versionUrl = (version: number): string => `${VERSIONS_URL}/${String(version)}`;
export const PAGE_SIZE = 20;

/** Reading and publishing both need content.agreement (04 §11.2). */
export function canManageAgreements(access: AccessControl): boolean {
  return access.can('content.agreement');
}

export function codeOf(cause: unknown): number | undefined {
  return cause instanceof AdminApiError ? cause.code : undefined;
}

/** Last 6 characters of the failed request's trace id. */
export function traceTail(cause: unknown): string | undefined {
  return cause instanceof AdminApiError ? cause.traceId?.slice(-6) : undefined;
}

export function fieldsOf(cause: unknown): string[] {
  const data: unknown = cause instanceof AdminApiError ? cause.data : undefined;
  if (typeof data !== 'object' || data === null) return [];
  const fields = (data as Record<string, unknown>)['fields'];
  return Array.isArray(fields) ? fields.filter((f): f is string => typeof f === 'string') : [];
}

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

/** Beijing time YYYY-MM-DD HH:mm; the value itself when it cannot be read. */
export function beijingTime(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  return new Date(ms + BEIJING_OFFSET_MS).toISOString().slice(0, 16).replace('T', ' ');
}

/** Today's date in Beijing, YYYY-MM-DD. */
export function beijingToday(nowMs: number): string {
  return new Date(nowMs + BEIJING_OFFSET_MS).toISOString().slice(0, 10);
}

type Plain = Record<string, unknown>;

function isPlain(value: unknown): value is Plain {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function attr(node: Plain, name: string): unknown {
  return isPlain(node['attrs']) ? node['attrs'][name] : undefined;
}

export const isHttpsLink = (href: string): boolean => /^https:\/\/[^/\s]/i.test(href);

const CONTAINERS: ReadonlySet<string> = new Set([
  'doc',
  'paragraph',
  'bulletList',
  'listItem',
  'blockquote',
]);

interface Cleaned {
  readonly doc: JSONContent;
  readonly images: number;
}

/**
 * Rebuilds a body from the nodes the editor and the server both know, with only the attributes the
 * server accepts (tiptap adds others: orderedList.type, link.title). Bold and italic go (the apps
 * show plain text), links other than https lose the link but keep their words, images are counted
 * and left out. undefined: not a body, or a node nobody knows (it must not vanish silently: the
 * editor would open such a body empty).
 */
export function cleanBody(value: unknown): Cleaned | undefined {
  let images = 0;
  let known = true;
  const node = (raw: unknown): JSONContent | undefined => {
    const type = isPlain(raw) ? raw['type'] : undefined;
    if (!isPlain(raw) || typeof type !== 'string') {
      known = false;
      return undefined;
    }
    if (type === 'image') {
      images += 1;
      return undefined;
    }
    if (type === 'text') {
      const text = raw['text'];
      if (typeof text !== 'string' || text === '') return undefined;
      const marks = Array.isArray(raw['marks']) ? (raw['marks'] as unknown[]) : [];
      const link = marks.find((mark): mark is Plain => isPlain(mark) && mark['type'] === 'link');
      const href = link === undefined ? undefined : attr(link, 'href');
      return typeof href === 'string' && isHttpsLink(href)
        ? { type, text, marks: [{ type: 'link', attrs: { href } }] }
        : { type, text };
    }
    if (type === 'horizontalRule' || type === 'hardBreak') return { type };
    const children = Array.isArray(raw['content'])
      ? (raw['content'] as unknown[]).map(node).filter((child) => child !== undefined)
      : [];
    const content = children.length === 0 ? {} : { content: children };
    if (type === 'heading') {
      const level = attr(raw, 'level');
      return { type, attrs: { level: level === 1 || level === 2 ? level : 3 }, ...content };
    }
    if (type === 'orderedList') {
      const start = attr(raw, 'start');
      const first = typeof start === 'number' && Number.isInteger(start) && start >= 1 ? start : 1;
      return { type, attrs: { start: first }, ...content };
    }
    if (CONTAINERS.has(type)) return { type, ...content };
    known = false;
    return undefined;
  };
  const doc = isPlain(value) && value['type'] === 'doc' ? node(value) : undefined;
  return doc === undefined || !known ? undefined : { doc, images };
}

const PLAIN_LIST_STYLES: ReadonlySet<string> = new Set(
  'decimal disc circle square none inherit initial inside outside'.split(' '),
);

/** True when pasted HTML says something by its form alone, which plain text cannot keep. */
export function losesMeaning(pasted: string): boolean {
  // What Word and web pages put around the text says nothing about the text itself.
  const html = pasted
    .replace(/<head[\s>][\s\S]*?<\/head>|<style[\s>][\s\S]*?<\/style>|<!--[\s\S]*?-->/gi, '')
    .replace(/<(?:link|meta)\s[^>]*>/gi, '');
  const listStyles = [...html.matchAll(/list-style(?:-type)?:([^;"'!}]*)/gi)].flatMap((found) =>
    (found[1] ?? '').trim().toLowerCase().split(/\s+/),
  );
  return (
    /<(?:table|s|strike|del|sup|sub|img|picture|svg|object)[\s>]|line-through|vertical-align:\s*(?:super|sub)/i.test(
      html,
    ) ||
    listStyles.some((style) => style !== '' && !PLAIN_LIST_STYLES.has(style)) ||
    /<ol\s(?:[^>]*\s)?reversed(?=[\s=>/])/i.test(html) ||
    /<ol\s[^>]*(?:type=["']?[ai]|start=["']?(?:0|-))|<li\s[^>]*(?:value=|type=["']?[ai])/i.test(
      html,
    ) ||
    // The editor takes such an item apart, and the numbers after it change.
    /<li(?:\s[^>]*)?>\s*<(?:h[1-3]|ol|ul|blockquote|hr)[\s>]/i.test(html) ||
    /<a\s(?:[^>]*\s)?href=["']?(?!https:|#|["'\s>])/i.test(html)
  );
}

/** A published body for the editor; undefined when it cannot be read into it. */
export function readBody(body: string): Cleaned | undefined {
  try {
    return cleanBody(JSON.parse(body));
  } catch {
    return undefined;
  }
}

/** What the apps will show, or why this body cannot be published. */
export type BodyText =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: 'empty' | 'unsupported' | 'too_long' };

/** adminPublishAgreementVersion body.maxLength. */
const MAX_BODY_LENGTH = 200_000;

export function bodyText(title: string, body: string): BodyText {
  const rendered = renderLaborAgreementText(title, body);
  if (!rendered.ok) return { ok: false, reason: rendered.path === '' ? 'empty' : 'unsupported' };
  const bytes = new TextEncoder().encode(rendered.text).byteLength;
  return body.length > MAX_BODY_LENGTH || bytes > LABOR_AGREEMENT_TEXT_MAX_BYTES
    ? { ok: false, reason: 'too_long' }
    : rendered;
}

export interface Draft {
  readonly title: string;
  /** tiptap JSON as it will be sent. */
  readonly body: string;
  /** undefined: not chosen yet. The first version always has to be signed. */
  readonly resign: boolean | undefined;
  readonly confirmedBy: string;
  /** YYYY-MM-DD, '' when not chosen. */
  readonly confirmedOn: string;
  readonly confirmNote: string;
}

export type DraftField = keyof Draft;
export type DraftErrorKey =
  | 'name'
  | 'body'
  | 'bodyUnsupported'
  | 'bodyTooLong'
  | 'bodyLink'
  | 'resign'
  | 'resignRaised'
  | 'confirmedBy'
  | 'confirmedOn'
  | 'confirmNote';
export type DraftErrors = Partial<Record<DraftField, DraftErrorKey>>;

const BODY_ERRORS = {
  empty: 'body',
  unsupported: 'bodyUnsupported',
  too_long: 'bodyTooLong',
} as const;

const within = (text: string, max: number): boolean => text !== '' && [...text].length <= max;

/** The newest published version as this page knows it: the base of the next one. */
export type Latest = Pick<AgreementVersion, 'version' | 'min_version'> | undefined;

/** The request for `draft` on top of `latest`, or what still has to be filled in. */
export function requestOf(
  draft: Draft,
  latest: Latest,
  today: string,
): { readonly request: PublishRequest } | { readonly errors: DraftErrors } {
  const errors: DraftErrors = {};
  const title = draft.title.trim();
  const by = draft.confirmedBy.trim();
  const note = draft.confirmNote.trim();
  if (!within(title, 100)) errors.title = 'name';
  const text = bodyText(title, draft.body);
  if (!text.ok) errors.body = BODY_ERRORS[text.reason];
  if (latest !== undefined && draft.resign === undefined) errors.resign = 'resign';
  if (!within(by, 64)) errors.confirmedBy = 'confirmedBy';
  if (!within(note, 500)) errors.confirmNote = 'confirmNote';
  if (draft.confirmedOn === '' || draft.confirmedOn > today) errors.confirmedOn = 'confirmedOn';
  if (Object.keys(errors).length > 0) return { errors };
  const current = latest?.version ?? 0;
  const resign = latest === undefined || draft.resign === true;
  return {
    request: {
      title,
      body: draft.body,
      // BR-WDR-31: signatures below min_version are redone; it never goes down.
      min_version: resign ? current + 1 : latest.min_version,
      requires_resign: resign,
      legal_confirmed_by: by,
      legal_confirm_note: note,
      legal_confirmed_on: draft.confirmedOn,
      expected_version: current,
    },
  };
}

/** 20001 data.fields beside their fields; the body's own paths (`content[…]…`) belong to it. */
export function serverErrors(fields: readonly string[]): DraftErrors {
  const errors: DraftErrors = {};
  for (const field of fields) {
    if (field === 'title') errors.title = 'name';
    else if (field === 'legal_confirmed_by') errors.confirmedBy = 'confirmedBy';
    else if (field === 'legal_confirm_note') errors.confirmNote = 'confirmNote';
    else if (field === 'legal_confirmed_on') errors.confirmedOn = 'confirmedOn';
    else if (field === 'min_version') errors.resign = 'resignRaised';
    else if (field === 'requires_resign') errors.resign = 'resign';
    else if (field.startsWith('content['))
      errors.body = field.includes('.marks') ? 'bodyLink' : 'bodyUnsupported';
    else if (field === 'body') errors.body ??= 'bodyUnsupported';
  }
  return errors;
}

/** True when `found` is what `request` asked for (the confirmation date is not in the answer). */
export function sameAsRequest(found: AgreementDetail, request: PublishRequest): boolean {
  return (
    found.version === request.expected_version + 1 &&
    found.title === request.title &&
    found.body === request.body &&
    found.min_version === request.min_version &&
    found.requires_resign === request.requires_resign &&
    found.legal_confirmed_by === request.legal_confirmed_by &&
    found.legal_confirm_note === request.legal_confirm_note
  );
}
