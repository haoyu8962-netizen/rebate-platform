// 协议发布的纯函数：请求体（版本号、最低版本与需重签按契约规则推出）、填写检查、服务端字段错误、
// 结果不明时与读回的版本比对。
import type { Schema } from '@couli/contracts-ts';
import { rawCodePointLength } from '../../text-length.ts';
import { contentTexts } from '../../texts/content.ts';
import { bodyError } from './body.ts';
import { splitFields, type AgreementType } from './model.ts';

const t = contentTexts.errors;

export type AgreementVersion = Schema<'AdminAgreementVersion'>;
export type AgreementDetail = Schema<'AdminAgreementVersionDetail'>;
export type AgreementList = Schema<'AdminAgreementVersionList'>;
export type AgreementRequest = Schema<'AdminAgreementPublishRequest'>;

/** The newest published version as this page knows it; undefined before the first one. */
export type Latest = Pick<AgreementVersion, 'version' | 'min_version'> | undefined;

/** Public notices take no part in consent: their min_version is always the version itself. */
export const isNoticeType = (type: AgreementType): boolean =>
  type === 'sdk_list' || type === 'collect_list';

export const nextVersion = (latest: Latest): number => (latest?.version ?? 0) + 1;

/** Every min_version the server takes for the next version, this version first. */
export function minChoices(type: AgreementType, latest: Latest): number[] {
  const next = nextVersion(latest);
  const lowest = isNoticeType(type) ? next : (latest?.min_version ?? next);
  return Array.from({ length: next - lowest + 1 }, (_, index) => next - index);
}

export interface AgreementDraft {
  readonly title: string;
  /** The tiptap JSON string as it will be sent. */
  readonly body: string;
  /** undefined: not chosen yet. */
  readonly min: number | undefined;
  readonly confirmedBy: string;
  /** YYYY-MM-DD, '' when not chosen. */
  readonly confirmedOn: string;
  readonly confirmNote: string;
}
export type AgreementErrors = Partial<Record<keyof AgreementDraft, string>>;

const within = (text: string, max: number): boolean =>
  text !== '' && rawCodePointLength(text) <= max;

/** The request for `draft` on top of `latest`, or what still has to be filled in. */
export function requestOf(
  type: AgreementType,
  draft: AgreementDraft,
  latest: Latest,
  today: string,
): { readonly request: AgreementRequest } | { readonly errors: AgreementErrors } {
  const errors: AgreementErrors = {};
  const title = draft.title.trim();
  const by = draft.confirmedBy.trim();
  const note = draft.confirmNote.trim();
  if (!within(title, 100)) errors.title = t.title;
  const body = bodyError(draft.body);
  if (body !== undefined) errors.body = body;
  // A single valid value is not a choice.
  const choices = minChoices(type, latest);
  const min = choices.length === 1 ? choices[0] : draft.min;
  if (min === undefined || !choices.includes(min)) errors.min = t.min;
  if (!within(by, 64)) errors.confirmedBy = t.confirmedBy;
  if (!within(note, 500)) errors.confirmNote = t.confirmNote;
  if (draft.confirmedOn === '' || draft.confirmedOn > today) errors.confirmedOn = t.confirmedOn;
  if (min === undefined || Object.keys(errors).length > 0) return { errors };
  return {
    request: {
      title,
      body: draft.body,
      min_version: min,
      // The server checks this value and does not fill it in (contract).
      requires_resign: type === 'labor_agreement' && min === nextVersion(latest),
      legal_confirmed_by: by,
      legal_confirm_note: note,
      legal_confirmed_on: draft.confirmedOn,
      expected_version: latest?.version ?? 0,
    },
  };
}

/** 20001 `data.fields` beside the fields of the form. */
export function refusedAgreementFields(fields: readonly string[]): AgreementErrors {
  const { named, body } = splitFields(fields);
  const errors: AgreementErrors = {};
  if (named.includes('title')) errors.title = t.title;
  if (body !== undefined) errors.body = body;
  if (named.includes('min_version') || named.includes('requires_resign')) errors.min = t.minRefused;
  if (named.includes('legal_confirmed_by')) errors.confirmedBy = t.confirmedBy;
  if (named.includes('legal_confirm_note')) errors.confirmNote = t.confirmNote;
  if (named.includes('legal_confirmed_on')) errors.confirmedOn = t.confirmedOn;
  return errors;
}

/** True when `found` is what `request` asked for (the answer has no confirmation date). */
export function isSentVersion(found: AgreementDetail, request: AgreementRequest): boolean {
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
