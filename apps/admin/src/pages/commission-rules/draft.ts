// 草稿编辑器的内容（纯函数）：百分比文字与万分之一的换算、预填、已修改项、保存请求体，以及服务端说的
// rules.<i> / reserves.<i> 是哪一格。比例全程是整数：文字 → bigint 万分之一（@couli/money）→ JSON 整数。
// 比例上限不在这里判断，只拦不是百分比的文字；超过系统上限由服务端说明。
import { formatFen, parseFen, pctStrToBp } from '@couli/money';
import { AdminApiError } from '../../providers/data/index.ts';
import type { DraftRequest } from './answers.ts';
import {
  LEVELS,
  ORDER_TYPES,
  beijingSecond,
  dataOf,
  invalidFieldsOf,
  orderedPlatforms,
  platformsOf,
  type Rule,
  type VersionContents,
  type VersionDetail,
} from './model.ts';

// ---- percentages -----------------------------------------------------------------------------

export type PercentError = 'negative' | 'over100' | 'decimals' | 'notNumber';
export type PercentReading =
  | { readonly kind: 'empty' }
  | { readonly kind: 'value'; readonly bp: bigint }
  | { readonly kind: 'error'; readonly error: PercentError };

const DECIMAL = /^\d+(?:\.(\d+))?$/;

/** What was typed, as basis points: `12.34` is 1234. Never through a floating-point number. */
export function readPercent(text: string): PercentReading {
  const typed = text.trim();
  if (typed === '') return { kind: 'empty' };
  if (typed.startsWith('-')) return { kind: 'error', error: 'negative' };
  const parts = DECIMAL.exec(typed);
  if (parts === null) return { kind: 'error', error: 'notNumber' };
  if ((parts[1] ?? '').length > 2) return { kind: 'error', error: 'decimals' };
  try {
    return { kind: 'value', bp: pctStrToBp(typed) };
  } catch {
    return { kind: 'error', error: 'over100' };
  }
}

/** Basis points as the text of an input: 1234 → `12.34`. */
export const percentInputOf = (bp: number): string => formatFen(parseFen(bp));

// ---- the form --------------------------------------------------------------------------------

export type RuleRole = 'own' | 'direct' | 'indirect';
export const RULE_ROLES: readonly RuleRole[] = ['own', 'direct', 'indirect'];
export const ROLE_FIELDS = {
  own: 'r_own_bp',
  direct: 'r_direct_bp',
  indirect: 'r_indirect_bp',
} as const satisfies Readonly<Record<RuleRole, keyof Rule>>;

export type Level = Rule['level'];
export type OrderType = Rule['order_type'];

/** One group of ratios: what one rule row holds. */
export interface RuleGroup {
  readonly platform: string;
  readonly orderType: OrderType;
  readonly level: Level;
}
export interface RatioCell extends RuleGroup {
  readonly role: RuleRole;
}

export const cellKey = (cell: RatioCell): string =>
  [cell.platform, cell.orderType, cell.level, cell.role].join(':');

export interface DraftForm {
  /** 「发布后立即生效」: no time is sent, whatever `effectiveFrom` still holds. */
  readonly onPublish: boolean;
  /** `YYYY-MM-DD HH:mm:ss` in Beijing; '' while it is not chosen. */
  readonly effectiveFrom: string;
  readonly note: string;
  readonly indirectEnabled: boolean;
  /** Percentages as typed, by platform. */
  readonly reserves: Readonly<Record<string, string>>;
  /** Percentages as typed, by cellKey. The indirect ones stay while the switch is off. */
  readonly ratios: Readonly<Record<string, string>>;
}

export const NOTE_MAX = 40;
/** The note's length as the server counts it: code points. */
export const noteLength = (note: string): number => [...note].length;

/** The rows a version holds, in the order they are shown and sent. */
export function groupsOf(platforms: readonly string[]): readonly RuleGroup[] {
  return platforms.flatMap((platform) =>
    LEVELS.flatMap((level) => ORDER_TYPES.map((orderType) => ({ platform, orderType, level }))),
  );
}

export const ruleOf = (contents: VersionContents, group: RuleGroup): Rule | undefined =>
  contents.rules.find(
    (rule) =>
      rule.platform === group.platform &&
      rule.order_type === group.orderType &&
      rule.level === group.level,
  );

export const reserveOf = (contents: VersionContents, platform: string): number | undefined =>
  contents.reserves.find((row) => row.platform === platform)?.reserve_bp;

/** The switch is off, yet an indirect ratio is not 0: the validation refuses such a draft. */
export const holdsStrayIndirect = (contents: VersionContents): boolean =>
  !contents.indirect_enabled && contents.rules.some((rule) => rule.r_indirect_bp !== 0);

/**
 * The indirect ratios a form starts with. A version with the switch off holds zeros, which say
 * nothing: turning the switch on then starts from the base version's.
 */
const indirectTextOf = (
  rule: Rule | undefined,
  contents: VersionContents,
  base: VersionContents | undefined,
  group: RuleGroup,
): string => {
  if (contents.indirect_enabled || holdsStrayIndirect(contents))
    return rule === undefined ? '' : percentInputOf(rule.r_indirect_bp);
  const baseRule = base === undefined ? undefined : ruleOf(base, group);
  return baseRule === undefined ? '' : percentInputOf(baseRule.r_indirect_bp);
};

/** `contents` as a form: a saved draft, or the latest published version for a new one. */
export function formOf(
  contents: VersionContents | undefined,
  base: VersionContents | undefined,
  {
    effectiveFrom,
    note,
  }: {
    /** Null: it takes effect on publishing. */
    readonly effectiveFrom: string | null;
    readonly note: string | null;
  },
): DraftForm {
  const reserves: Record<string, string> = {};
  const ratios: Record<string, string> = {};
  if (contents !== undefined) {
    for (const row of contents.reserves) reserves[row.platform] = percentInputOf(row.reserve_bp);
    for (const group of groupsOf(platformsOf(contents))) {
      const rule = ruleOf(contents, group);
      ratios[cellKey({ ...group, role: 'own' })] =
        rule === undefined ? '' : percentInputOf(rule.r_own_bp);
      ratios[cellKey({ ...group, role: 'direct' })] =
        rule === undefined ? '' : percentInputOf(rule.r_direct_bp);
      ratios[cellKey({ ...group, role: 'indirect' })] = indirectTextOf(rule, contents, base, group);
    }
  }
  return {
    onPublish: effectiveFrom === null,
    effectiveFrom: effectiveFrom ?? '',
    note: note ?? '',
    indirectEnabled: contents?.indirect_enabled ?? false,
    reserves,
    ratios,
  };
}

export const savedFormOf = (saved: VersionDetail, base: VersionContents | undefined): DraftForm =>
  formOf(saved, base, {
    effectiveFrom: saved.effective_from === null ? null : beijingSecond(saved.effective_from),
    note: saved.note,
  });

/** The platforms to fill in: of the base, of the draft, and those the validation asks for. */
export function editorPlatforms(
  versions: readonly (VersionContents | undefined)[],
  asked: readonly string[],
): readonly string[] {
  return orderedPlatforms([
    ...versions.flatMap((version) => (version === undefined ? [] : platformsOf(version))),
    ...asked,
  ]);
}

/** The text of a cell; an indirect one counts as 0 while the switch is off. */
export function ratioText(form: DraftForm, cell: RatioCell): string {
  if (cell.role === 'indirect' && !form.indirectEnabled) return percentInputOf(0);
  return form.ratios[cellKey(cell)] ?? '';
}
export const reserveText = (form: DraftForm, platform: string): string =>
  form.reserves[platform] ?? '';

const sameReading = (left: string, right: string): boolean => {
  const [a, b] = [readPercent(left), readPercent(right)];
  if (a.kind === 'value' && b.kind === 'value') return a.bp === b.bp;
  return (a.kind === 'empty' && b.kind === 'empty') || left === right;
};

/** Both take effect at the same time: one that is typed but not chosen does not count. */
export const sameEffective = (left: DraftForm, right: DraftForm): boolean =>
  left.onPublish === right.onPublish &&
  (left.onPublish || left.effectiveFrom === right.effectiveFrom);

/** 「指定时间」 without a time: the draft cannot be saved yet. */
export const lacksTime = (form: DraftForm): boolean => !form.onPublish && form.effectiveFrom === '';

/** How many entries differ from `start`: `5` and `5.00` are the same ratio. */
export function changedCount(
  form: DraftForm,
  start: DraftForm,
  platforms: readonly string[],
): number {
  let count = 0;
  if (!sameEffective(form, start)) count += 1;
  if (form.note !== start.note) count += 1;
  if (form.indirectEnabled !== start.indirectEnabled) count += 1;
  for (const platform of platforms)
    if (!sameReading(reserveText(form, platform), reserveText(start, platform))) count += 1;
  for (const group of groupsOf(platforms))
    for (const role of RULE_ROLES) {
      // The switch is one change, not one more per ratio it turns to 0 or brings back.
      if (role === 'indirect' && !form.indirectEnabled) continue;
      const key = cellKey({ ...group, role });
      if (!sameReading(form.ratios[key] ?? '', start.ratios[key] ?? '')) count += 1;
    }
  return count;
}

export interface FormCheck {
  /** Something typed cannot be sent: saving waits until it is corrected. */
  readonly invalid: boolean;
  /** Groups with some of their ratios filled in, but not all: the request leaves them out whole. */
  readonly partial: readonly RuleGroup[];
}

export function checkForm(form: DraftForm, platforms: readonly string[]): FormCheck {
  let invalid = noteLength(form.note) > NOTE_MAX;
  for (const platform of platforms)
    if (readPercent(reserveText(form, platform)).kind === 'error') invalid = true;
  const partial: RuleGroup[] = [];
  for (const group of groupsOf(platforms)) {
    const readings = RULE_ROLES.filter((role) => role !== 'indirect' || form.indirectEnabled).map(
      (role) => readPercent(ratioText(form, { ...group, role })),
    );
    if (readings.some((reading) => reading.kind === 'error')) invalid = true;
    const filled = readings.filter((reading) => reading.kind !== 'empty').length;
    if (filled > 0 && filled < readings.length) partial.push(group);
  }
  return { invalid, partial };
}

// ---- saving ----------------------------------------------------------------------------------

export interface BuiltRequest {
  readonly body: DraftRequest;
  /** Which group each `rules.<i>` is, and which platform each `reserves.<i>`. */
  readonly groups: readonly RuleGroup[];
  readonly platforms: readonly string[];
}

/** The chosen Beijing time as the contract's date-time: put together from its parts, not converted. */
export const effectiveFromOf = (text: string): string => `${text.replace(' ', 'T')}+08:00`;

/**
 * The request that saves `form`; undefined while it cannot be sent. Empty reserves and groups with
 * an empty ratio are left out (the validation then asks for them). `baseId` of a draft stays the
 * one it was drafted on: it is never moved to a later version silently.
 */
export function buildRequest(
  form: DraftForm,
  baseId: string | null,
  platforms: readonly string[],
): BuiltRequest | undefined {
  if (lacksTime(form) || checkForm(form, platforms).invalid) return undefined;
  const reserves: { platform: string; bp: number }[] = [];
  for (const platform of platforms) {
    const reading = readPercent(reserveText(form, platform));
    if (reading.kind === 'value') reserves.push({ platform, bp: Number(reading.bp) });
  }
  const rules: { group: RuleGroup; bps: readonly number[] }[] = [];
  for (const group of groupsOf(platforms)) {
    const bps = RULE_ROLES.map((role) => readPercent(ratioText(form, { ...group, role }))).flatMap(
      (reading) => (reading.kind === 'value' ? [Number(reading.bp)] : []),
    );
    if (bps.length === RULE_ROLES.length) rules.push({ group, bps });
  }
  const note = form.note.trim();
  return {
    body: {
      effective_from: form.onPublish ? null : effectiveFromOf(form.effectiveFrom),
      base_version_id: baseId,
      indirect_enabled: form.indirectEnabled,
      // The platforms are those of answers and of the contract's order, so codes it knows.
      rules: rules.map(({ group, bps }) => ({
        platform: group.platform as Rule['platform'],
        level: group.level,
        order_type: group.orderType,
        r_own_bp: bps[0]!,
        r_direct_bp: bps[1]!,
        r_indirect_bp: bps[2]!,
      })),
      reserves: reserves.map(({ platform, bp }) => ({
        platform: platform as Rule['platform'],
        reserve_bp: bp,
      })),
      note: note === '' ? null : note,
    },
    groups: rules.map(({ group }) => group),
    platforms: reserves.map(({ platform }) => platform),
  };
}

export type RefusedPart = 'rules' | 'reserves' | 'effective_from' | 'indirect_enabled';

/** Where a refused save (20001) is shown; everything typed stays. */
export interface SaveRefusal {
  readonly cells: ReadonlySet<string>;
  readonly reserves: ReadonlySet<string>;
  readonly note: boolean;
  readonly effectiveFrom: boolean;
  readonly base: boolean;
  /** The content of a whole part cannot be stored. */
  readonly parts: readonly RefusedPart[];
}

const CONTENT_INVALID = 'commission_rule_invalid';
const PARTS: readonly RefusedPart[] = ['rules', 'reserves', 'effective_from', 'indirect_enabled'];
const ROW_FIELD = /^(rules|reserves)\.(\d+)(?:\.(.+))?$/;

export const isContentInvalid = (cause: unknown): boolean =>
  cause instanceof AdminApiError &&
  invalidFieldsOf(cause).length > 0 &&
  dataOf(cause)['reason'] === CONTENT_INVALID;

/** Undefined: the refusal names nothing the page has a place for. */
export function saveRefusalOf(cause: unknown, sent: BuiltRequest): SaveRefusal | undefined {
  const fields = invalidFieldsOf(cause);
  if (fields.length === 0) return undefined;
  if (isContentInvalid(cause)) {
    const parts = PARTS.filter((part) => fields.includes(part));
    return parts.length === 0 ? undefined : { ...NOTHING_REFUSED, parts };
  }
  const cells = new Set<string>();
  const reserves = new Set<string>();
  for (const field of fields) {
    const [, list, index, name] = ROW_FIELD.exec(field) ?? [];
    if (list === 'reserves') {
      const platform = sent.platforms[Number(index)];
      if (platform !== undefined) reserves.add(platform);
    } else if (list === 'rules') {
      const group = sent.groups[Number(index)];
      if (group === undefined) continue;
      const role = RULE_ROLES.find((one) => ROLE_FIELDS[one] === name);
      // Not one of the three ratios (the platform, say): the group as a whole.
      for (const one of role === undefined ? RULE_ROLES : [role])
        cells.add(cellKey({ ...group, role: one }));
    }
  }
  const refusal: SaveRefusal = {
    cells,
    reserves,
    note: fields.includes('note'),
    effectiveFrom: fields.includes('effective_from'),
    base: fields.includes('base_version_id'),
    parts: [],
  };
  const placed =
    cells.size > 0 || reserves.size > 0 || refusal.note || refusal.effectiveFrom || refusal.base;
  return placed ? refusal : undefined;
}

export const NOTHING_REFUSED: SaveRefusal = {
  cells: new Set(),
  reserves: new Set(),
  note: false,
  effectiveFrom: false,
  base: false,
  parts: [],
};

/** How far before the click a draft may have been saved to be the one whose answer got lost. */
const JUST_SAVED_MS = 60_000;

/** The drafts that may be the one whose save got no answer, newest first as the list gives them. */
export function recentDrafts<T extends { readonly created_at: string }>(
  drafts: readonly T[],
  clickedAt: number,
): readonly T[] {
  return drafts.filter((draft) => Date.parse(draft.created_at) >= clickedAt - JUST_SAVED_MS);
}
