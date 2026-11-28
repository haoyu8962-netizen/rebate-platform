// RA-03 bridge settlement scenarios of the conformance page (规划/03 §5.3 "every call settles
// exactly once", §5.5 ⑦ reply counting, ⑧ after grant / denial / cancel, ⑨ different hosts). The
// rows themselves are built in cases.ts like every other row; this file holds what only these rows
// need: the check that a code-0 reply also carries the result the arranged permission state
// implies (a bare code 0 is not a pass), the declared trusted host, and the call the destroy row
// leaves open before closing the page. Result data is only inspected, never stored.
import type { bridge } from '@couli/contracts-ts';
import type { ConformanceHost } from './model.ts';

type SaveImageResult = bridge.BridgeMethods['media.saveImage']['result'];
type SaveItem = SaveImageResult['items'][number];
type SaveStatus = SaveItem['status'];
type SaveReason = NonNullable<SaveItem['reason']>;

/** media.saveImage status and reason values (04 §9; D10-3748), typed against the generated contract. */
const SAVE_STATUSES: readonly SaveStatus[] = ['saved', 'failed', 'cancelled'];
const SAVE_REASONS: readonly SaveReason[] = [
  'permission_denied',
  'too_large',
  'unsupported_type',
  'decode_failed',
  'download_failed',
  'timeout',
];
/** urls keeps its limit of 9 images. */
const MAX_IMAGES = 9;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isInt(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function isSaveItem(value: unknown, total: number): value is SaveItem {
  if (!isRecord(value)) return false;
  const { index, status, reason } = value;
  if (!isInt(index, 0, total - 1)) return false;
  if (!(SAVE_STATUSES as readonly unknown[]).includes(status)) return false;
  if (reason === undefined) return true;
  return status === 'failed' && (SAVE_REASONS as readonly unknown[]).includes(reason);
}

/**
 * A well-formed per-image summary whose counters agree with its items: one item per image, each
 * index once, succeeded / failed / cancelled equal to the items in that status.
 */
export function isSaveSummary(value: unknown): value is SaveImageResult {
  if (!isRecord(value)) return false;
  const { total, succeeded, failed, cancelled, items } = value;
  if (!isInt(total, 1, MAX_IMAGES) || !Array.isArray(items) || items.length !== total) return false;
  if (!items.every((item) => isSaveItem(item, total))) return false;
  const saveItems = items as SaveItem[];
  if (new Set(saveItems.map((item) => item.index)).size !== total) return false;
  const count = (status: SaveStatus) => saveItems.filter((item) => item.status === status).length;
  return (
    succeeded === count('saved') && failed === count('failed') && cancelled === count('cancelled')
  );
}

/** Photos denied: nothing saved, every image failed because of the album permission. */
function savedNothingDenied(data: unknown): boolean {
  return (
    isSaveSummary(data) &&
    data.succeeded === 0 &&
    data.items.every((item) => item.status === 'failed' && item.reason === 'permission_denied')
  );
}

/** Photos granted: a well-formed summary in which no image failed for lack of the permission. */
function savedWithPermission(data: unknown): boolean {
  return isSaveSummary(data) && data.items.every((item) => item.reason !== 'permission_denied');
}

function grantedIs(expected: boolean): (data: unknown) => boolean {
  return (data) => isRecord(data) && data['granted'] === expected;
}

/** Variant names of the RA-03 rows (ids are `<method>/negative/<variant>`). */
export const SETTLEMENT_VARIANTS = {
  nativeError: 'native_error',
  cancelled: 'cancelled',
  photosGranted: 'photos_granted',
  photosDenied: 'photos_denied',
  /** The album permission dialog closed with cancel: 90004 (03 §5.3 "拒绝/取消后（90004）"). */
  photosCancelled: 'photos_cancelled',
  hostInApp: 'host_in_app',
  hostNoBridge: 'host_no_bridge',
  /** nav.close while a call that waits for the user is still open (destroy cancels it). */
  closeWhilePending: 'close_while_pending',
} as const;

const RESULT_CHECKS: Readonly<Record<string, (data: unknown) => boolean>> = {
  [`media.saveImage/negative/${SETTLEMENT_VARIANTS.photosGranted}`]: savedWithPermission,
  [`media.saveImage/negative/${SETTLEMENT_VARIANTS.photosDenied}`]: savedNothingDenied,
  [`perm.request/negative/${SETTLEMENT_VARIANTS.photosGranted}`]: grantedIs(true),
  [`perm.request/negative/${SETTLEMENT_VARIANTS.photosDenied}`]: grantedIs(false),
};

/**
 * The result check of a row, or null when a code-0 reply alone is the expected outcome. A reply
 * that fails its check is recorded as 90500 (native error), so the row fails without its data.
 */
export function resultCheck(id: string): ((data: unknown) => boolean) | null {
  return Object.hasOwn(RESULT_CHECKS, id) ? RESULT_CHECKS[id]! : null;
}

/** Id of the destroy row (cases.ts builds it as `nav.close/negative/<variant>`). */
export const CLOSE_WHILE_PENDING_ID = `nav.close/negative/${SETTLEMENT_VARIANTS.closeWhilePending}`;

/** The two trusted WebView hosts every RA-03 row runs in (03 §5.5 ⑨). */
const TRUSTED_HOSTS: readonly ConformanceHost[] = ['standalone', 'overlay'];

/** `?host=standalone|overlay` as declared by the native suite; anything else is 'unknown'. */
export function declaredHost(search: string): ConformanceHost {
  const host = new URLSearchParams(search).get('host');
  return TRUSTED_HOSTS.find((candidate) => candidate === host) ?? 'unknown';
}
