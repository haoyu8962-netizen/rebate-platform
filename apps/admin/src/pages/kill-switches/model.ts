// Display rules of the emergency switches page. Everything that decides behaviour (which rows
// exist, default, permissions, admin_editable, version) comes from the server row; this file only
// derives labels and the client-side gate (BR-WDR-30: the auto payout switch is turned off only).
import type { Schema } from '@couli/contracts-ts';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { dictName } from '../../providers/dict/index.ts';
import type { StatusColor } from '../../components/status-tag/index.ts';
import { killSwitchesTexts as t } from '../../texts/kill-switches.ts';

export type SwitchRow = Schema<'AdminKillSwitch'>;
export type SwitchValue = SwitchRow['default'];

/** Turning it on needs the owner's confirmation (another flow); the console offers off only. */
export const AUTO_PAYOUT = 'withdraw.auto_payout.enabled';

/**
 * Group of a key by its first segment, in the page order of t.groups. F1-10kd: the product detail
 * switches (shop.*, detail.*) are per-platform product display, so they join 转链与搜索.
 */
export function groupOf(key: string): number {
  const head = key.split('.')[0] ?? '';
  if (['convert', 'search', 'parse', 'pdd', 'shop', 'detail'].includes(head)) return 0;
  if (head === 'agent') return 1;
  if (head === 'withdraw' || head === 'payout' || head === 'pay') return 2;
  return 3;
}

function lookup(map: Readonly<Record<string, string>>, code: string): string {
  return Object.hasOwn(map, code) ? (map[code] ?? code) : code;
}

/**
 * Name of a platform or pay channel segment: admin_dict.<enum>.<code> through providers/dict
 * (BR-TEXT-25; the full name, embedded in the switch name), else the code itself.
 */
function dictLabel(enumName: 'platform' | 'pay_channel', code: string): string {
  return dictName(enumName, code) ?? code;
}

type PlatformKind = 'convert' | 'offReason' | 'search' | 'credit' | 'watch';
/** `<a>.<b>.<platform>` keys: the first two segments say the third one is a platform code. */
const PLATFORM_PREFIXES: Readonly<Record<string, PlatformKind>> = {
  'convert.enabled': 'convert',
  'convert.off_reason': 'offReason',
  'search.enabled': 'search',
  'credit.enabled': 'credit',
  'watch.enabled': 'watch',
};

function platformKind(a: string | undefined, b: string | undefined): PlatformKind | undefined {
  const prefix = `${a}.${b}`;
  return Object.hasOwn(PLATFORM_PREFIXES, prefix) ? PLATFORM_PREFIXES[prefix] : undefined;
}

/** Business name of a key, or null when the page has none (the key is shown alone). */
export function nameOf(key: string): string | null {
  if (Object.hasOwn(t.names, key)) return t.names[key] ?? null;
  const parts = key.split('.');
  const [a, b, c, d] = parts;
  if (parts.length === 3 && c !== undefined) {
    const kind = platformKind(a, b);
    if (kind !== undefined) return t.patternNames[kind](dictLabel('platform', c));
    if (a === 'payout' && b === 'channel_enabled')
      return t.patternNames.payoutChannel(lookup(t.payoutChannels, c));
    if (a === 'payout' && b === 'channel_paused')
      return t.patternNames.payoutPaused(lookup(t.payoutChannels, c));
    if (a === 'pay' && b === 'channel_enabled')
      return t.patternNames.payChannel(dictLabel('pay_channel', c));
  }
  if (parts.length === 4 && a === 'agent' && b === 'tools' && c !== undefined && d === 'enabled')
    return t.patternNames.tool(c);
  const detail = detailPattern(key);
  if (detail !== null) return t.patternNames[detail.kind](detail.platform);
  return null;
}

type DetailKind =
  'shopEntry' | 'sales' | 'shopScores' | 'couponEnd' | 'campaignCollect' | 'campaignOpen';
const DETAIL_PREFIXES: Readonly<Record<string, DetailKind>> = {
  'shop.entry.enabled': 'shopEntry',
  'detail.sales.enabled': 'sales',
  'detail.shop_scores.enabled': 'shopScores',
  'detail.coupon_end.enabled': 'couponEnd',
  'campaign.collect.enabled': 'campaignCollect',
  'campaign.open.enabled': 'campaignOpen',
};

/**
 * F1-10kd: the product detail switch (B1-38: or campaign switch) `<prefix>.<platform>` with the
 * platform's name, or null.
 */
function detailPattern(key: string): { kind: DetailKind; platform: string } | null {
  const cut = key.lastIndexOf('.');
  const prefix = key.slice(0, cut);
  const part = key.slice(cut + 1);
  if (cut < 0 || part === '' || !Object.hasOwn(DETAIL_PREFIXES, prefix)) return null;
  const kind = DETAIL_PREFIXES[prefix];
  return kind === undefined ? null : { kind, platform: dictLabel('platform', part) };
}

export function displayName(key: string): string {
  return nameOf(key) ?? key;
}

/** What pausing or turning on the switch does, or null when the page has no line for it. */
export function impactOf(key: string): string | null {
  if (Object.hasOwn(t.impacts, key)) return t.impacts[key] ?? null;
  const parts = key.split('.');
  const [a, b, c] = parts;
  if (parts.length === 3 && c !== undefined) {
    const kind = platformKind(a, b);
    if (kind !== undefined) return t.patternImpacts[kind](dictLabel('platform', c));
    if (a === 'payout' && b === 'channel_enabled')
      return t.patternImpacts.payoutChannel(lookup(t.payoutChannels, c));
    if (a === 'payout' && b === 'channel_paused') return t.patternImpacts.payoutPaused;
    if (a === 'pay' && b === 'channel_enabled')
      return t.patternImpacts.payChannel(dictLabel('pay_channel', c));
  }
  if (parts.length === 4 && a === 'agent' && b === 'tools') return t.patternImpacts.tool;
  const detail = detailPattern(key);
  if (detail !== null) return t.patternImpacts[detail.kind](detail.platform);
  return null;
}

/**
 * F1-08ct: registered, but no server code reads it yet; changing it only records the value.
 * F1-08cz: also every key under an unconnected prefix (`watch.enabled.<platform>`, any platform).
 */
export function isUnconnected(key: string): boolean {
  return (
    t.unconnectedKeys.includes(key) ||
    t.unconnectedPrefixes.some((prefix) => key.startsWith(prefix) && key.length > prefix.length)
  );
}

/** The value in force: the written value, or the registered default when never written. */
export function currentOf(row: SwitchRow): SwitchValue {
  return row.value ?? row.default;
}

/** F1-10kd: never written (the server lists it with value null and version 0). */
export function neverWritten(row: SwitchRow): boolean {
  return row.value === null && row.version === 0;
}

/**
 * F1-10kd: the note beside the current state of a never-written row that follows its default
 * (「没设置过，按默认值」); null for a written row and for one without a default (its current state
 * itself reads 「没设置过」).
 */
export function unsetNote(row: SwitchRow): string | null {
  return neverWritten(row) && row.default !== null ? t.unset.byDefault : null;
}

/** F1-10kd: never written and no default either: nothing is in force, on or off. */
export function unsetWithoutDefault(row: SwitchRow): boolean {
  return neverWritten(row) && row.default === null;
}

function same(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/** True when a written value differs from the registered default. */
export function differs(row: SwitchRow): boolean {
  // A null default (no registered value, e.g. a route object) has nothing to compare with.
  return row.value !== null && row.default !== null && !same(row.value, row.default);
}

function isPausedKind(key: string): boolean {
  return key.split('.').some((segment) => segment.endsWith('paused'));
}

const WHITELIST = 'agent.whitelist_only';

/** Whether changing the row to `next` stops something (pause, turn off): shown as danger. */
export function isStopping(row: SwitchRow, next: SwitchValue): boolean {
  if (typeof next !== 'boolean' || row.key === WHITELIST) return false;
  return isPausedKind(row.key) ? next : !next;
}

/**
 * What the chosen target does, for the confirmation: stopping and starting have their own words
 * (starting may let money move again), an enum says what the picked option shows.
 */
export function changeImpact(row: SwitchRow, next: SwitchValue): string {
  const known = impactOf(row.key) ?? t.impactUnknown;
  if (isUnconnected(row.key)) return known;
  const [a, b, c] = row.key.split('.');
  if (typeof next !== 'boolean')
    return a === 'convert' && b === 'off_reason' && c !== undefined && typeof next === 'string'
      ? t.offReasonImpact(dictLabel('platform', c), enumLabel(next))
      : known;
  if (row.key === WHITELIST) return next ? t.whitelistImpacts.on : t.whitelistImpacts.off;
  if (isStopping(row, next)) {
    if (Object.hasOwn(t.stopImpacts, row.key)) return t.stopImpacts[row.key] ?? known;
    return a === 'payout' && b === 'channel_paused' && c !== undefined
      ? t.stopPatternImpacts.payoutPaused(lookup(t.payoutChannels, c))
      : known;
  }
  if (Object.hasOwn(t.startImpacts, row.key)) return t.startImpacts[row.key] ?? known;
  return startPatternImpact(row.key) ?? known;
}

function startPatternImpact(key: string): string | null {
  const [a, b, c, d] = key.split('.');
  const detail = detailPattern(key);
  if (detail !== null) return t.startPatternImpacts[detail.kind](detail.platform);
  if (c === undefined) return null;
  if (a === 'agent' && b === 'tools' && d === 'enabled') return t.startPatternImpacts.tool;
  if (d !== undefined) return null;
  const kind = platformKind(a, b);
  if (kind === 'convert' || kind === 'search' || kind === 'credit')
    return t.startPatternImpacts[kind](dictLabel('platform', c));
  if (a === 'payout' && b === 'channel_enabled')
    return t.startPatternImpacts.payoutChannel(lookup(t.payoutChannels, c));
  if (a === 'payout' && b === 'channel_paused')
    return t.startPatternImpacts.payoutPaused(lookup(t.payoutChannels, c));
  if (a === 'pay' && b === 'channel_enabled')
    return t.startPatternImpacts.payChannel(dictLabel('pay_channel', c));
  return null;
}

/** Business label of a boolean value of this row. */
export function booleanLabel(row: SwitchRow, value: boolean): string {
  if (isUnconnected(row.key)) return value ? t.unconnected.on : t.unconnected.off;
  if (isPausedKind(row.key)) return value ? t.state.paused : t.state.normal;
  if (row.key === WHITELIST) return value ? t.state.whitelist : t.state.everyone;
  if (value) return t.state.open;
  if (row.default === true) return t.state.paused;
  return row.key.startsWith('convert.enabled.') ? t.state.notOpen : t.state.notEnabled;
}

/** Label of the target state in the confirmation: turning an enabled switch off is a pause. */
export function targetLabel(row: SwitchRow, value: SwitchValue): string {
  if (typeof value === 'boolean') {
    if (!value && !isPausedKind(row.key) && row.key !== WHITELIST && !isUnconnected(row.key))
      return t.state.paused;
    return booleanLabel(row, value);
  }
  return valueLabel(value);
}

/** What the page says once the change was saved; `updated` is the server's answer. */
export function successText(updated: SwitchRow): string {
  const success = isUnconnected(updated.key) ? t.unconnected.success : t.success;
  return success(displayName(updated.key), currentLabel(updated));
}

/** Readable form of a non-boolean value (enum option, route object). */
export function valueLabel(value: SwitchValue): string {
  if (value === null) return t.dash;
  if (typeof value === 'string') return enumLabel(value);
  if (typeof value === 'object' && !Array.isArray(value))
    return Object.entries(value)
      .map(
        ([name, item]) =>
          `${lookup(t.routeLabels, name)} ${typeof item === 'string' ? item : JSON.stringify(item)}`,
      )
      .join(' · ');
  return JSON.stringify(value) ?? t.dash;
}

/** 枚举选项的中文名；没有中文名时就是编码本身（页面另用 EnumText 把编码作小号灰字保留）。 */
export function enumLabel(option: string): string {
  return Object.hasOwn(t.enumLabels, option) ? t.enumLabels[option]! : option;
}

/** Label of any value of this row (boolean by business meaning). */
export function stateLabel(row: SwitchRow, value: SwitchValue): string {
  return typeof value === 'boolean' ? booleanLabel(row, value) : valueLabel(value);
}

/**
 * 当前状态的叫法（后台体验 N-2）：布尔开关被人写成 false、而关掉它算「暂停」时，叫「已暂停」，与确认框的
 * 目标、成功提示一致；没人写过（仍是默认值）时照默认的叫法（如「未开放」）。
 */
export function currentLabel(row: SwitchRow): string {
  // F1-10kd: never written without a default is neither on nor off.
  if (unsetWithoutDefault(row)) return t.unset.never;
  const current = currentOf(row);
  if (current === false && row.value !== null) return targetLabel(row, false);
  return stateLabel(row, current);
}

export type SwitchPhase = 'paused' | 'running' | 'off' | 'unconnected' | 'other';

/** Business state of the row: its tag colour and the state filter follow it. */
export function phaseOf(row: SwitchRow): SwitchPhase {
  if (isUnconnected(row.key)) return 'unconnected';
  const current = currentOf(row);
  if (typeof current !== 'boolean' || row.key === WHITELIST) return 'other';
  if (currentLabel(row) === t.state.paused) return 'paused';
  return current || isPausedKind(row.key) ? 'running' : 'off';
}

export const PHASE_COLOR = {
  paused: 'warning',
  running: 'success',
  off: 'default',
  unconnected: 'default',
  other: 'default',
} as const satisfies Readonly<Record<SwitchPhase, StatusColor>>;

/** Verb of changing the row to `next`. */
export function verbOf(row: SwitchRow, next: SwitchValue): string {
  if (typeof next !== 'boolean' || row.key === WHITELIST) return t.verb.change;
  if (row.key === AUTO_PAYOUT) return next ? t.verb.enable : t.verb.close;
  if (isPausedKind(row.key)) return next ? t.verb.pause : t.verb.resume;
  if (!next) return t.verb.pause;
  return row.key.startsWith('convert.enabled.') ? t.verb.open : t.verb.enable;
}

/** The change in one phrase, titling the confirmation and the step-up (「解除打款队列暂停」). */
export function changeTitle(row: SwitchRow, next: SwitchValue): string {
  const name = displayName(row.key);
  if (isUnconnected(row.key)) return t.unconnected.confirmTitle(name);
  if (!isPausedKind(row.key) || typeof next !== 'boolean')
    return t.confirmTitle(verbOf(row, next), name);
  // The name may itself say 「暂停」: then what it pauses is named instead.
  const [a, b, c] = row.key.split('.');
  const subject =
    a === 'payout' && b === 'channel_paused' && c !== undefined
      ? t.payoutPausedSubject(lookup(t.payoutChannels, c))
      : (t.subjects[row.key] ?? name);
  return next ? t.confirmTitle(t.verb.pause, subject) : t.resumeTitle(subject);
}

/** Whether the account holds any permission point the server listed for the row. */
export function permitted(row: SwitchRow, access: AccessControl): boolean {
  return row.permissions.some((permission) => access.can(permission));
}

/**
 * Whether the account may change the row at all: server says editable, one of its permission
 * points is held, and the auto payout switch only while it is on (it can only be turned off).
 */
export function changeable(row: SwitchRow, access: AccessControl): boolean {
  if (!row.admin_editable || row.value_type === 'object' || !permitted(row, access)) return false;
  if (row.key === AUTO_PAYOUT) return currentOf(row) === true;
  return true;
}

/** Whether `next` may be sent for the row (never true for the auto payout switch). */
export function allowedTarget(row: SwitchRow, next: SwitchValue): boolean {
  if (row.key === AUTO_PAYOUT) return next === false;
  if (row.value_type === 'boolean') return typeof next === 'boolean';
  if (row.value_type === 'enum')
    return typeof next === 'string' && (row.options ?? []).includes(next);
  return false;
}

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
function two(value: number): string {
  return String(value).padStart(2, '0');
}

/** YYYY-MM-DD HH:mm:ss in Beijing time; unreadable input is shown as is. */
export function beijingTime(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const date = new Date(ms + BEIJING_OFFSET_MS);
  return `${date.getUTCFullYear()}-${two(date.getUTCMonth() + 1)}-${two(date.getUTCDate())} ${two(date.getUTCHours())}:${two(date.getUTCMinutes())}:${two(date.getUTCSeconds())}`;
}

/**
 * Whether a failed PUT may still have been applied: no readable answer arrived (network, parse,
 * non-200 envelope), a server error (5xxxx), or an unexpected throw. A refusal the server answered
 * (10003, 10403, 20001, 20902, 42901 …) or a request rejected before sending means not applied.
 */
export function writeOutcomeUnknown(cause: unknown): boolean {
  if (!(cause instanceof AdminApiError)) return true;
  if (cause.kind === 'request') return false;
  if (cause.kind !== 'api') return true;
  return cause.code >= 50000;
}
