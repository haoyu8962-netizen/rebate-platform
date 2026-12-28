// 草稿的校验、试算与发布没有办成时说明了什么（纯函数）：草稿本身不能再用了、基准版本不是最新、试算报告
// 作废，还是结果未知。结果未知只由 writeFailureOf 一处判断，发布遇到它一律不重发，按版本详情核对。
import { AdminApiError } from '../../providers/data/index.ts';
import { isContentInvalid } from './draft.ts';
import {
  STATE_CHANGED,
  dataOf,
  invalidFieldsOf,
  isForbidden,
  isMissingVersion,
  writeFailureOf,
  type Version,
} from './model.ts';

/** Nothing more can be done with the draft on this page. */
export type DraftEnding = 'stateChanged' | 'gone' | 'forbidden';

/** Why a trial report can no longer be published with, though it is kept to read. */
export type TrialLapse = 'expired' | 'sampleChanged' | 'mismatch';

const REASONS = {
  baseChanged: 'base_version_changed',
  trialExpired: 'trial_expired',
  sampleChanged: 'trial_sample_changed',
} as const;

const conflictReasonOf = (cause: unknown): { readonly reason: unknown } | undefined =>
  cause instanceof AdminApiError && cause.code === STATE_CHANGED
    ? { reason: dataOf(cause)['reason'] }
    : undefined;

export const isBaseChanged = (cause: unknown): boolean =>
  conflictReasonOf(cause)?.reason === REASONS.baseChanged;

function lapseOf(cause: unknown): TrialLapse | undefined {
  const reason = conflictReasonOf(cause)?.reason;
  if (reason === REASONS.trialExpired) return 'expired';
  if (reason === REASONS.sampleChanged) return 'sampleChanged';
  return invalidFieldsOf(cause).includes('trial_id') ? 'mismatch' : undefined;
}

export function draftEndingOf(cause: unknown): DraftEnding | undefined {
  if (isForbidden(cause)) return 'forbidden';
  if (isMissingVersion(cause)) return 'gone';
  // Every other conflict is about the draft itself: a reason this page does not know included.
  if (conflictReasonOf(cause) === undefined) return undefined;
  return isBaseChanged(cause) || lapseOf(cause) !== undefined ? undefined : 'stateChanged';
}

export type PublishFailure =
  /** It may or may not have been published: only the version's own state tells. */
  | { readonly kind: 'unknown' }
  | { readonly kind: 'draft'; readonly ending: DraftEnding }
  | { readonly kind: 'baseChanged' }
  | { readonly kind: 'trial'; readonly lapse: TrialLapse }
  /** The draft no longer passes the checks (its time has passed, say). */
  | { readonly kind: 'invalid' }
  /** Any other refusal (rate limit included): not published, it may be confirmed again. */
  | { readonly kind: 'refused' };

export function publishFailureOf(cause: unknown): PublishFailure {
  if (writeFailureOf(cause).kind === 'unknown') return { kind: 'unknown' };
  if (isBaseChanged(cause)) return { kind: 'baseChanged' };
  if (isContentInvalid(cause)) return { kind: 'invalid' };
  const lapse = lapseOf(cause);
  if (lapse !== undefined) return { kind: 'trial', lapse };
  const ending = draftEndingOf(cause);
  return ending === undefined ? { kind: 'refused' } : { kind: 'draft', ending };
}

/** What the version's own detail says after a publication without an answer. */
export type PublishCheck = 'published' | 'notPublished' | 'revoked' | 'gone' | 'unknown';

export function publishCheckOf(status: Version['status']): PublishCheck {
  if (status === 'published') return 'published';
  return status === 'draft' ? 'notPublished' : 'revoked';
}
export const publishCheckFailure = (cause: unknown): PublishCheck =>
  isMissingVersion(cause) ? 'gone' : 'unknown';

/** A trial that got no answer changed nothing: it may be run again at once. */
export const trialUnanswered = (cause: unknown): boolean =>
  !(cause instanceof AdminApiError) || cause.kind !== 'api';

// ---- the time left ---------------------------------------------------------------------------

/** `mm:ss` until `expiresAt`, rounded up to the second; 00:00 once it has passed. */
export function timeLeft(expiresAt: string, nowMs: number): string {
  const seconds = Math.max(0, Math.ceil((Date.parse(expiresAt) - nowMs) / 1000));
  const two = (value: number): string => String(value).padStart(2, '0');
  return `${two(Math.floor(seconds / 60))}:${two(seconds % 60)}`;
}
export const hasExpired = (expiresAt: string, nowMs: number): boolean =>
  nowMs >= Date.parse(expiresAt);
