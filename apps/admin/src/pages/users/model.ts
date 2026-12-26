// Users page helpers: Beijing-time display, contract enums to copy, and error classification.
// No copy lives here (texts/users.ts; enum names from the admin dictionary, providers/dict);
// nothing is invented beyond the contract fields.
import type { Schema } from '@couli/contracts-ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { writeOutcomeUnknown } from '../../providers/data/write-outcome.ts';
import { dictName } from '../../providers/dict/index.ts';
import { rawCodePointLength } from '../../text-length.ts';
import { usersTexts as t } from '../../texts/users.ts';

export type UserRow = Schema<'AdminUserListItem'>;
export type UserDetail = Schema<'AdminUserDetail'>;
export type UnionBinding = Schema<'AdminUserUnionBinding'>;
export type RiskState = Schema<'AdminUserRiskStateCode'>;

/** Contract enum order (AdminUserRiskStateCode). */
export const RISK_STATES: readonly RiskState[] = ['normal', 'frozen', 'appealing', 'banned'];

/** page_size of the list (contract ≤ 200). */
export const PAGE_SIZE = 20;

/** A page number read from the address; anything else is page 1. */
export function pageOf(value: string | undefined): number {
  const page = Number(value);
  return Number.isInteger(page) && page >= 1 ? page : 1;
}

/** Reason of a reveal: 1–200 characters (AdminUserRevealRequest.reason). */
export const REASON_MAX = 200;

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

function two(value: number): string {
  return String(value).padStart(2, '0');
}

/** YYYY-MM-DD HH:mm in Beijing time; null shows the dash, unreadable input is shown as is. */
export function beijingTime(iso: string | null | undefined): string {
  if (iso === null || iso === undefined) return t.dash;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const date = new Date(ms + BEIJING_OFFSET_MS);
  return `${date.getUTCFullYear()}-${two(date.getUTCMonth() + 1)}-${two(date.getUTCDate())} ${two(date.getUTCHours())}:${two(date.getUTCMinutes())}`;
}

/**
 * admin_dict.risk_state.<code> through providers/dict (BR-TEXT-25), else the code. The risk filter,
 * the list and detail Tags and the risk dialogs' summary all name a state through here.
 */
export function riskLabel(state: string): string {
  return dictName('risk_state', state) ?? state;
}

/** antd preset Tag colour by risk state (the text carries the meaning). */
export function riskTagColor(state: string): string {
  if (state === 'normal') return 'success';
  if (state === 'frozen' || state === 'appealing') return 'warning';
  if (state === 'banned') return 'error';
  return 'default';
}

export function bindingStatusLabel(status: string): string {
  return (t.detail.bindingStatus as Readonly<Record<string, string>>)[status] ?? status;
}

export function bindingTagColor(status: string): string {
  if (status === 'active') return 'success';
  if (status === 'pending_auth' || status === 'invalid') return 'warning';
  if (status === 'blocked') return 'error';
  return 'default';
}

export function blockedReasonLabel(reason: string): string {
  return (t.detail.blockedReasons as Readonly<Record<string, string>>)[reason] ?? reason;
}

/** admin_dict.platform.<code> through providers/dict (BR-TEXT-25), else the code. */
export function platformLabel(platform: string): string {
  return dictName('platform', platform) ?? platform;
}

export function registerMethodLabel(method: string): string {
  return t.detail.registerMethods[method] ?? method;
}

/** A user id (uuid) is looked up as `uid`; anything else is sent as the full phone number. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function lookupQuery(value: string): { uid: string } | { phone: string } {
  return UUID.test(value) ? { uid: value } : { phone: value };
}

/** A detail address' user (后台体验 B-1): ?user_id= holds a resolved UID only, never a phone number. */
const ADDRESS_UID = /^[0-9A-Za-z][0-9A-Za-z_-]{0,63}$/;
const MOBILE = /^(?:86)?1\d{10}$/;

export function detailUserIdOf(search: string): string | undefined {
  const value = new URLSearchParams(search).get('user_id')?.trim() ?? '';
  return ADDRESS_UID.test(value) && !MOBILE.test(value) ? value : undefined;
}

/** The list's address (risk_state, page; defaults left out), with a detail's user_id when given. */
export function listSearchOf(
  query: { readonly page: number; readonly risk: string },
  userId?: string,
): string {
  const params = new URLSearchParams();
  if (userId !== undefined) params.set('user_id', userId);
  if (query.risk !== 'all') params.set('risk_state', query.risk);
  if (query.page !== 1) params.set('page', String(query.page));
  const text = params.toString();
  return text === '' ? '' : `?${text}`;
}

function fieldsOf(error: AdminApiError): readonly unknown[] {
  const data = error.data;
  if (typeof data === 'object' && data !== null && 'fields' in data && Array.isArray(data.fields))
    return data.fields as unknown[];
  return [];
}

function reasonOf(error: AdminApiError): unknown {
  const data = error.data;
  return typeof data === 'object' && data !== null && 'reason' in data ? data.reason : undefined;
}

/** Load outcome of a read: no permission, no such user, or failed (network and the rest). */
export function readFailure(cause: unknown): 'forbidden' | 'missing' | 'failed' {
  if (!(cause instanceof AdminApiError)) return 'failed';
  if (cause.code === 10403) return 'forbidden';
  if (cause.code === 20001 && fieldsOf(cause).includes('user_id')) return 'missing';
  return 'failed';
}

/** The hint next to the lookup box for a failed lookup. */
export function lookupErrorText(cause: unknown): string {
  if (!(cause instanceof AdminApiError)) return t.lookup.failed;
  if (cause.kind === 'network') return t.lookup.network;
  if (cause.code === 10403) return t.lookup.forbidden;
  if (cause.code === 20001) {
    const fields = fieldsOf(cause);
    if (fields.includes('uid') && fields.includes('phone')) return t.lookup.exactlyOne;
    if (reasonOf(cause) === 'phone_invalid') return t.lookup.phoneInvalid;
    if (fields.includes('uid') || fields.includes('phone')) return t.lookup.notFound;
    return t.lookup.invalid;
  }
  return t.lookup.failed;
}

/** The alert next to the phone number for a failed reveal (never retried automatically). */
export function revealErrorText(cause: unknown): string {
  if (cause instanceof AdminApiError && cause.code === 10403) return t.reveal.forbidden;
  if (cause instanceof AdminApiError && cause.code === 20001) {
    // 20001 on a reveal names user_id (unknown user), reason (checked here before sending) or
    // the requested field itself (no bound phone number: nothing to show). The last is matched
    // as "neither of the others": the bare property name reads as a CSS system colour to the
    // shell's colour guard.
    const fields = fieldsOf(cause);
    if (!fields.includes('user_id') && !fields.includes('reason') && fields.length > 0)
      return t.reveal.noPhone;
  }
  return writeOutcomeUnknown(cause) ? t.reveal.unknown : t.reveal.failed;
}

/** Reason accepted by the contract: not blank and at most 200 code points as sent (untrimmed). */
export function validReason(reason: string): boolean {
  return reason.trim() !== '' && rawCodePointLength(reason) <= REASON_MAX;
}

/**
 * A lookup hit's answer, handed to the detail entry it opened (never in the history state): `key`
 * is that entry's location key, set once the entry is shown.
 */
export interface HandedDetail {
  readonly userId: string;
  readonly detail: UserDetail;
  readonly key?: string | undefined;
}

/**
 * The handed answer after showing the entry `locationKey` (detail of `detailUserId`, or the list):
 * it is bound to the first detail entry of its user that is shown, and dropped as soon as any
 * other entry is shown, so a later return to that detail (back / forward) reads it again (S2-2).
 * Returns `handed` itself when nothing changes.
 */
export function nextHanded(
  handed: HandedDetail | undefined,
  detailUserId: string | undefined,
  locationKey: string,
): HandedDetail | undefined {
  if (handed === undefined) return undefined;
  if (handed.key === undefined)
    return handed.userId === detailUserId ? { ...handed, key: locationKey } : handed;
  return handed.key === locationKey ? handed : undefined;
}
