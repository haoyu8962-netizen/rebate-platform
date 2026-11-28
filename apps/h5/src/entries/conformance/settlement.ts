// RA-03 bridge settlement scenarios of the conformance page (规划/03 §5.3 "every call settles
// exactly once", §5.5 ⑦ reply counting, ⑧ after grant / denial / cancel, ⑨ different hosts). The
// rows themselves are built in cases.ts like every other row; this file holds what only these rows
// need: the check that a code-0 reply also carries the result the arranged permission state
// implies (a bare code 0 is not a pass), the per-image summary the media.saveImage normal row must
// get back, the declared trusted host, and the call the destroy row leaves open before closing the
// page. Result data is only inspected, never stored.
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

const SUMMARY_KEYS: readonly string[] = ['total', 'succeeded', 'failed', 'cancelled', 'items'];
const ITEM_KEYS: readonly string[] = ['index', 'status', 'reason'];

/** No field beyond `allowed` (the result and its items have additionalProperties: false). */
function hasOnlyKeys(value: object, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

/** Number of images the call sent (params.urls), or null when the params carry no urls list. */
function sentImages(params: unknown): number | null {
  const urls = isRecord(params) ? params['urls'] : undefined;
  return Array.isArray(urls) ? urls.length : null;
}

/**
 * media.saveImage normal row (04 §9): the reply is the per-image summary of exactly the images
 * sent, with no field outside the contract. The former {saved: true}, a missing field, counters
 * that disagree with the items, an index outside the images or given twice, a reason on a status
 * other than failed, or a total other than the number of urls sent all fail. Which images were
 * saved is not judged here: any well-formed summary is the normal call's terminal result.
 */
function summaryOfSent(data: unknown, params: unknown): boolean {
  const sent = sentImages(params);
  return (
    sent !== null &&
    isSaveSummary(data) &&
    data.total === sent &&
    hasOnlyKeys(data, SUMMARY_KEYS) &&
    data.items.every((item) => hasOnlyKeys(item, ITEM_KEYS))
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

/** A row's result check; `params` are the params the row sent (only the normal row reads them). */
type ResultCheck = (data: unknown, params: unknown) => boolean;

const RESULT_CHECKS: Readonly<Record<string, ResultCheck>> = {
  'media.saveImage/normal': summaryOfSent,
  [`media.saveImage/negative/${SETTLEMENT_VARIANTS.photosGranted}`]: savedWithPermission,
  [`media.saveImage/negative/${SETTLEMENT_VARIANTS.photosDenied}`]: savedNothingDenied,
  [`perm.request/negative/${SETTLEMENT_VARIANTS.photosGranted}`]: grantedIs(true),
  [`perm.request/negative/${SETTLEMENT_VARIANTS.photosDenied}`]: grantedIs(false),
};

/**
 * The result check of a row sending `params`, or null when a code-0 reply alone is the expected
 * outcome. A reply that fails its check is recorded as 90500 (native error), so the row fails
 * without its data.
 */
export function resultCheck(id: string, params: unknown): ((data: unknown) => boolean) | null {
  if (!Object.hasOwn(RESULT_CHECKS, id)) return null;
  const check = RESULT_CHECKS[id]!;
  return (data) => check(data, params);
}

/**
 * Rows whose call waits for the tester in the system album permission dialog (03 §5.5 ⑧: the
 * granted / denied / cancelled states are reached through that dialog). The list names each row;
 * other rows of the same methods (native_error, the destroy row's own call, ...) are not on it.
 */
const USER_DIALOG_IDS: ReadonlySet<string> = new Set([
  `media.saveImage/negative/${SETTLEMENT_VARIANTS.photosGranted}`,
  `media.saveImage/negative/${SETTLEMENT_VARIANTS.photosDenied}`,
  `media.saveImage/negative/${SETTLEMENT_VARIANTS.photosCancelled}`,
  `perm.request/negative/${SETTLEMENT_VARIANTS.photosGranted}`,
  `perm.request/negative/${SETTLEMENT_VARIANTS.photosDenied}`,
  `perm.request/negative/${SETTLEMENT_VARIANTS.photosCancelled}`,
]);

/**
 * Whether a row waits for the tester's choice in a system dialog. A named run gives such a row the
 * user-dialog window (controller.ts USER_DIALOG_WAIT_MS) instead of the 15 s case watchdog, so a
 * choice made after 15 s is recorded as native reports it.
 */
export function awaitsUserDialog(id: string): boolean {
  return USER_DIALOG_IDS.has(id);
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
