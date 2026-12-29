// 分佣规则页的数据辅助（纯函数，不放文案）：回答的形状检查、派生状态、待生效倒计时、万分之一整数转
// 百分比、预留表与比例矩阵的行、列表地址参数、写操作失败的分类与结果未知后的核对结论。
// 派生状态只看「全部已发布版本」那一次读取里的 in_effect 与各版 effective_from，从不看本机时钟
// （BR-CALC-11）。
import { commission_rule_status, platform, user_level, type Schema } from '@couli/contracts-ts';
import { formatFen, parseFen } from '@couli/money';
import type { StatusColor } from '../../components/status-tag/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { writeOutcomeUnknown } from '../../providers/data/write-outcome.ts';
import { dictName } from '../../providers/dict/index.ts';
import { commissionRulesTexts as t } from '../../texts/commission-rules.ts';

export type Version = Schema<'AdminCommissionRuleVersion'>;
export type VersionDetail = Schema<'AdminCommissionRuleVersionDetail'>;
export type VersionStatus = Schema<'AdminCommissionRuleStatus'>;
export type Rule = Schema<'AdminCommissionRule'>;

/** A version that is published: it always has its time. */
export type PublishedVersion = Version & { readonly effective_from: string };
export const isPublished = (version: Version): version is PublishedVersion =>
  version.status === 'published' && version.effective_from !== null;

export interface VersionList {
  readonly items: readonly Version[];
  readonly total: number;
}

export const VERSION_STATUSES: readonly VersionStatus[] = commission_rule_status;

// ---- reading the answers ---------------------------------------------------------------------

/** A successful answer whose data is not what the contract says: shown as a failed read. */
export class UnreadableAnswer extends Error {}

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const isTime = (value: unknown): boolean =>
  typeof value === 'string' && !Number.isNaN(Date.parse(value));

const DATE_TIME = /^(\d{4}-\d{2}-\d{2})T(\d{2}):\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
/**
 * The contract's date-time: a day of the calendar, a time from 00 to 23 hours and a zone. Date.parse
 * alone also takes a bare date, and turns 02-30 or 24:00:00 into another day.
 */
export function isDateTime(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const parts = DATE_TIME.exec(value);
  if (parts === null || !isTime(value)) return false;
  const day = new Date(`${parts[1]}T00:00:00Z`);
  return (
    !Number.isNaN(day.getTime()) &&
    day.toISOString().slice(0, 10) === parts[1] &&
    Number(parts[2]) < 24
  );
}

/** The fields the derived states and the writes depend on. */
export function isVersion(value: unknown): value is Version {
  if (!isRecord(value)) return false;
  const { rule_version_id, version_no, status, effective_from, in_effect } = value;
  return (
    typeof rule_version_id === 'string' &&
    rule_version_id !== '' &&
    Number.isSafeInteger(version_no) &&
    VERSION_STATUSES.some((known) => known === status) &&
    typeof in_effect === 'boolean' &&
    // Only a draft may have no time: it takes effect on publishing.
    (effective_from === null
      ? status === 'draft'
      : status !== 'published' || isTime(effective_from))
  );
}

/** A ratio as the contract sends it: basis points, an integer not below zero. */
export const isBp = (value: unknown): boolean =>
  Number.isSafeInteger(value) && (value as number) >= 0;

export function versionListOf(data: unknown): VersionList {
  if (!isRecord(data)) throw new UnreadableAnswer();
  const { items, total } = data;
  if (!Array.isArray(items) || !items.every(isVersion)) throw new UnreadableAnswer();
  if (!Number.isSafeInteger(total) || (total as number) < 0) throw new UnreadableAnswer();
  return { items, total: total as number };
}

/** The detail of the version asked for; another version's is as good as none. */
export function versionDetailOf(data: unknown, versionId: string): VersionDetail {
  if (!isVersion(data) || data.rule_version_id !== versionId) throw new UnreadableAnswer();
  const { rules, reserves } = data as Partial<VersionDetail>;
  const readable =
    Array.isArray(rules) &&
    rules.every(
      (row: unknown) =>
        isRecord(row) &&
        typeof row['platform'] === 'string' &&
        LEVELS.some((level) => level === row['level']) &&
        ORDER_TYPES.some((orderType) => orderType === row['order_type']) &&
        isBp(row['r_own_bp']) &&
        isBp(row['r_direct_bp']) &&
        isBp(row['r_indirect_bp']),
    ) &&
    Array.isArray(reserves) &&
    reserves.every(
      (row: unknown) =>
        isRecord(row) && typeof row['platform'] === 'string' && isBp(row['reserve_bp']),
    );
  if (!readable) throw new UnreadableAnswer();
  return data as VersionDetail;
}

/** A revocation is carried out only when the answer is this version, now revoked. */
export function assertRevoked(data: unknown, versionId: string): void {
  if (!isVersion(data) || data.rule_version_id !== versionId || data.status !== 'revoked')
    throw new UnreadableAnswer();
}

/** A deletion is carried out only when the answer names this draft and when it was deleted. */
export function assertDeleted(data: unknown, versionId: string): void {
  if (!isRecord(data) || data['rule_version_id'] !== versionId || !isDateTime(data['deleted_at']))
    throw new UnreadableAnswer();
}

// ---- names -----------------------------------------------------------------------------------

/** The console dictionary's name; without one (or with an empty one) the code itself. */
const nameOf = (enumName: string, code: string): string => {
  const name = dictName(enumName, code);
  return name === undefined || name === '' ? code : name;
};
export const statusLabel = (code: string): string => nameOf('commission_rules.status', code);
export const platformLabel = (code: string): string => nameOf('platform', code);

const named = (names: Readonly<Record<string, string>>, code: string): string =>
  Object.hasOwn(names, code) ? (names[code] ?? code) : code;
export const orderTypeLabel = (code: string): string => named(t.orderTypes, code);

export const versionLabel = (version: Pick<Version, 'version_no'>): string =>
  t.version(version.version_no);

/** `v3 备注`; a version without a note is just `v3`. */
export function versionTitle(version: Pick<Version, 'version_no' | 'note'>): string {
  return hasNote(version) ? `${versionLabel(version)} ${version.note}` : versionLabel(version);
}

export function hasNote(version: Pick<Version, 'note'>): boolean {
  return typeof version.note === 'string' && version.note.trim() !== '';
}

// ---- derived states --------------------------------------------------------------------------

export type DerivedState = 'draft' | 'revoked' | 'inEffect' | 'pending' | 'superseded';

/** NaN for a draft that takes effect on publishing: it has no time yet. */
const effectiveMs = (version: Version): number => Date.parse(version.effective_from ?? '');

/** The version in effect among all published ones: the one the server marks, else none. */
export function currentOf(published: readonly Version[]): Version | undefined {
  return published.find((version) => version.in_effect);
}

/**
 * The state shown for a version, given the version in effect (undefined: there is none) among all
 * published ones. Only that reading says which one it is: `version` may come from another request,
 * answered before or after a version took effect, so its own in_effect is not looked at.
 */
export function derivedStateOf(version: Version, current: Version | undefined): DerivedState {
  if (version.status !== 'published') return version.status;
  if (current === undefined) return 'pending';
  if (version.rule_version_id === current.rule_version_id) return 'inEffect';
  return effectiveMs(version) > effectiveMs(current) ? 'pending' : 'superseded';
}

export function derivedLabel(state: DerivedState): string {
  return state === 'draft' || state === 'revoked' ? statusLabel(state) : t.derived[state];
}

export const STATE_COLORS: Readonly<Record<DerivedState, StatusColor>> = {
  draft: 'default',
  revoked: 'default',
  inEffect: 'success',
  pending: 'processing',
  superseded: 'default',
};

/**
 * The latest published version: the one that takes effect last, waiting or not (BR-CALC-22). A new
 * draft is based on it, and only a draft based on it can be published.
 */
export function latestOf(published: readonly Version[]): Version | undefined {
  let latest: Version | undefined;
  for (const version of published)
    if (latest === undefined || effectiveMs(version) > effectiveMs(latest)) latest = version;
  return latest;
}

/** The published versions waiting for their time, the earliest first. */
export function pendingOf(published: readonly Version[]): readonly Version[] {
  const current = currentOf(published);
  return published
    .filter((version) => derivedStateOf(version, current) === 'pending')
    .sort((left, right) => effectiveMs(left) - effectiveMs(right));
}

// ---- times -----------------------------------------------------------------------------------

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const two = (value: number): string => String(value).padStart(2, '0');

function beijingParts(ms: number): { readonly date: string; readonly time: string } {
  const d = new Date(ms + BEIJING_OFFSET_MS);
  return {
    date: `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}`,
    time: `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}`,
  };
}

/** YYYY-MM-DD HH:mm:ss in Beijing; unreadable input is shown as is. */
export function beijingSecond(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const { date, time } = beijingParts(ms);
  return `${date} ${time}`;
}

/** YYYY-MM-DD HH:mm in Beijing; null shows the dash, unreadable input is shown as is. */
export function beijingMinute(iso: string | null): string {
  if (iso === null) return t.dash;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const { date, time } = beijingParts(ms);
  return `${date} ${time.slice(0, 5)}`;
}

// ---- ratios ----------------------------------------------------------------------------------

/**
 * Basis points as a percentage with two decimals (1234 → 12.34%). One basis point is a hundredth
 * of a percent, so the exact hundredths formatter of @couli/money applies: integers throughout.
 */
export function percentOf(bp: number): string {
  return `${formatFen(parseFen(bp))}%`;
}

export const ORDER_TYPES: readonly Rule['order_type'][] = ['self', 'share'];
export const LEVELS: readonly Rule['level'][] = user_level;

/** Platform codes without repeats, in the contract's order; unknown ones come last. */
export function orderedPlatforms(codes: Iterable<string>): readonly string[] {
  const used = new Set(codes);
  const known: readonly string[] = platform;
  return [
    ...known.filter((code) => used.has(code)),
    ...[...used].filter((code) => !known.includes(code)),
  ];
}

export type VersionContents = Pick<VersionDetail, 'rules' | 'reserves' | 'indirect_enabled'>;

/** The platforms a version has a rule or a reserve for, in the contract's order. */
export function platformsOf(detail: Pick<VersionDetail, 'rules' | 'reserves'>): readonly string[] {
  return orderedPlatforms([
    ...detail.reserves.map((row) => row.platform),
    ...detail.rules.map((row) => row.platform),
  ]);
}

export interface ReserveRow {
  readonly platform: string;
  /** Undefined: the draft has no reserve for this platform yet. */
  readonly bp: number | undefined;
}

export function reserveRows(detail: VersionDetail): readonly ReserveRow[] {
  return platformsOf(detail).map((code) => ({
    platform: code,
    bp: detail.reserves.find((row) => row.platform === code)?.reserve_bp,
  }));
}

export interface MatrixRow {
  readonly platform: string;
  readonly orderType: string;
  /** One per level of LEVELS; undefined: the draft has no rule for this cell yet. */
  readonly cells: readonly (Rule | undefined)[];
}

/** One row per platform and order type, whatever order the server lists the rules in. */
export function matrixRows(detail: VersionDetail): readonly MatrixRow[] {
  return platformsOf(detail).flatMap((code) =>
    ORDER_TYPES.map((orderType) => ({
      platform: code,
      orderType,
      cells: LEVELS.map((level) =>
        detail.rules.find(
          (rule) => rule.platform === code && rule.order_type === orderType && rule.level === level,
        ),
      ),
    })),
  );
}

// ---- reading the list -------------------------------------------------------------------------

export interface ListQuery {
  readonly status: VersionStatus | undefined;
  readonly page: number;
  readonly pageSize: number;
}

// ---- errors ----------------------------------------------------------------------------------

export const INVALID = 20001;
export const STATE_CHANGED = 20902;
const FORBIDDEN = 10403;
const TOO_MANY = 42901;
const TOO_MANY_HTTP = 429;
/** Codes from here on are the server's own errors. */
const SERVER_ERRORS = 50000;
/** contracts/error-codes.yaml 42901: the wait when the server names none. */
const RETRY_AFTER_DEFAULT_S = 5;
const VERSION_ID_FIELD = 'rule_version_id';

export const dataOf = (cause: AdminApiError): Readonly<Record<string, unknown>> =>
  isRecord(cause.data) ? cause.data : {};

export const isForbidden = (cause: unknown): boolean =>
  cause instanceof AdminApiError && cause.code === FORBIDDEN;

/** 20001 [rule_version_id]: no such version (unknown, or a deleted draft). */
export const isMissingVersion = (cause: unknown): boolean =>
  invalidFieldsOf(cause).includes(VERSION_ID_FIELD);

/** The fields a 20001 names; none for any other cause. */
export function invalidFieldsOf(cause: unknown): readonly string[] {
  if (!(cause instanceof AdminApiError) || cause.code !== INVALID) return [];
  const fields = dataOf(cause)['fields'];
  return Array.isArray(fields) ? fields.filter((field) => typeof field === 'string') : [];
}

/** Seconds to wait after a rate-limited answer, else undefined. */
export function retryAfterOf(cause: unknown): number | undefined {
  if (!(cause instanceof AdminApiError)) return undefined;
  if (cause.code !== TOO_MANY && cause.httpStatus !== TOO_MANY_HTTP) return undefined;
  return cause.retryAfterSeconds ?? RETRY_AFTER_DEFAULT_S;
}

/** The last 6 characters of the trace of a failure the server answered with one. */
export const trace6Of = (cause: unknown): string | undefined =>
  cause instanceof AdminApiError && cause.traceId !== undefined && cause.traceId !== ''
    ? cause.traceId.slice(-6)
    : undefined;

/** The general sentence for a failure (BR-TEXT-14), with the trace's last 6 characters. */
export function errorText(cause: unknown): string {
  if (!(cause instanceof AdminApiError)) return t.errors.failedNoTrace;
  if (cause.code === FORBIDDEN) return t.errors.forbidden;
  if (retryAfterOf(cause) !== undefined) return t.errors.tooMany;
  if (cause.code === INVALID) return t.errors.invalid;
  return cause.traceId === undefined || cause.traceId === ''
    ? t.errors.failedNoTrace
    : t.errors.failed(cause.traceId.slice(-6));
}

/** The write may or may not have been carried out: no answer, an unreadable one or a server error. */
export function outcomeUnknown(cause: unknown): boolean {
  // Not a refusal the server states by a code: the rule all pages share decides.
  if (!(cause instanceof AdminApiError) || cause.kind !== 'api' || cause.httpStatus >= 500)
    return writeOutcomeUnknown(cause);
  // One of its own errors is no refusal either, even with an HTTP status below 500.
  return cause.code >= SERVER_ERRORS;
}
