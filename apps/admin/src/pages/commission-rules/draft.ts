// 比例表单的内容（纯函数）：百分比文字与万分之一的换算、预填、已修改项、保存请求体，以及服务端说的
// rules.<i> / reserves.<i> 是哪一格。比例全程是整数：文字 → bigint 万分之一（@couli/money）→ JSON 整数。
// 比例上限不在这里判断，只拦不是百分比的文字；超过系统上限由服务端说明。
import { formatFen, parseFen, pctStrToBp } from '@couli/money';
import type { DraftRequest } from './answers.ts';
import {
  LEVELS,
  ORDER_TYPES,
  invalidFieldsOf,
  orderedPlatforms,
  platformsOf,
  type Rule,
  type VersionContents,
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
  readonly indirectEnabled: boolean;
  /** Percentages as typed, by platform. */
  readonly reserves: Readonly<Record<string, string>>;
  /** Percentages as typed, by cellKey. The indirect ones stay while the switch is off. */
  readonly ratios: Readonly<Record<string, string>>;
}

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

/** The platforms offered for the very first ratios (BR-CALC-06); later ones come from those in use. */
const FIRST_PLATFORMS: readonly Rule['platform'][] = ['taobao', 'jd', 'pdd'];

/** The ratios in use as a form; nothing is filled in while there are none yet. */
export function formOf(contents: VersionContents | undefined): DraftForm {
  if (contents === undefined) return { indirectEnabled: false, reserves: {}, ratios: {} };
  const reserves: Record<string, string> = {};
  const ratios: Record<string, string> = {};
  for (const row of contents.reserves) reserves[row.platform] = percentInputOf(row.reserve_bp);
  for (const group of groupsOf(platformsOf(contents))) {
    const rule = ruleOf(contents, group);
    for (const role of RULE_ROLES)
      ratios[cellKey({ ...group, role })] =
        rule === undefined ? '' : percentInputOf(rule[ROLE_FIELDS[role]]);
  }
  return { indirectEnabled: contents.indirect_enabled, reserves, ratios };
}

/** The platforms on the page: those of the ratios in use, and those the validation asks for. */
export function editorPlatforms(
  inUse: VersionContents | undefined,
  asked: readonly string[],
): readonly string[] {
  return orderedPlatforms([
    ...(inUse === undefined ? FIRST_PLATFORMS : platformsOf(inUse)),
    ...asked,
  ]);
}

/**
 * The platforms to save. One left empty as a whole is left out: which platforms the app has is known
 * to the server only, and its validation names those that are missing (`asked`).
 */
export function sentPlatforms(
  form: DraftForm,
  platforms: readonly string[],
  asked: readonly string[],
): readonly string[] {
  const roles = RULE_ROLES.filter((role) => role !== 'indirect' || form.indirectEnabled);
  return platforms.filter(
    (platform) =>
      asked.includes(platform) ||
      reserveText(form, platform).trim() !== '' ||
      groupsOf([platform]).some((group) =>
        roles.some((role) => ratioText(form, { ...group, role }).trim() !== ''),
      ),
  );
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

/** How many entries differ from `start`: `5` and `5.00` are the same ratio. */
export function changedCount(
  form: DraftForm,
  start: DraftForm,
  platforms: readonly string[],
): number {
  let count = 0;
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

/** Something typed is no percentage (`invalid`) or not filled in (`missing`): it cannot be saved. */
export type FormFault = 'invalid' | 'missing';

export function faultOf(form: DraftForm, platforms: readonly string[]): FormFault | undefined {
  const kinds = [
    ...platforms.map((platform) => reserveText(form, platform)),
    ...groupsOf(platforms).flatMap((group) =>
      RULE_ROLES.map((role) => ratioText(form, { ...group, role })),
    ),
  ].map((text) => readPercent(text).kind);
  if (kinds.includes('error')) return 'invalid';
  return kinds.length === 0 || kinds.includes('empty') ? 'missing' : undefined;
}

// ---- saving ----------------------------------------------------------------------------------

export interface BuiltRequest {
  readonly body: DraftRequest;
  /** Which group each `rules.<i>` is, and which platform each `reserves.<i>`. */
  readonly groups: readonly RuleGroup[];
  readonly platforms: readonly string[];
}

/**
 * The request that saves `form` on the version `baseId` (null: the first ratios of all); undefined
 * while it cannot be sent. It names no time: it takes effect as soon as it is published (BR-CALC-22).
 */
export function buildRequest(
  form: DraftForm,
  baseId: string | null,
  platforms: readonly string[],
): BuiltRequest | undefined {
  if (faultOf(form, platforms) !== undefined) return undefined;
  const bpOf = (text: string): number => {
    const reading = readPercent(text);
    return reading.kind === 'value' ? Number(reading.bp) : 0;
  };
  const groups = groupsOf(platforms);
  return {
    body: {
      effective_from: null,
      base_version_id: baseId,
      indirect_enabled: form.indirectEnabled,
      // The platforms are those of answers and of the contract's order, so codes it knows.
      rules: groups.map((group) => ({
        platform: group.platform as Rule['platform'],
        level: group.level,
        order_type: group.orderType,
        r_own_bp: bpOf(ratioText(form, { ...group, role: 'own' })),
        r_direct_bp: bpOf(ratioText(form, { ...group, role: 'direct' })),
        r_indirect_bp: bpOf(ratioText(form, { ...group, role: 'indirect' })),
      })),
      reserves: platforms.map((platform) => ({
        platform: platform as Rule['platform'],
        reserve_bp: bpOf(reserveText(form, platform)),
      })),
      note: null,
    },
    groups,
    platforms,
  };
}

/** The ratios and reserves a refused save (20001) names. */
export interface SaveRefusal {
  readonly cells: ReadonlySet<string>;
  readonly reserves: ReadonlySet<string>;
}

const ROW_FIELD = /^(rules|reserves)\.(\d+)(?:\.(.+))?$/;

/** Undefined: the refusal names no field of the page. */
export function saveRefusalOf(cause: unknown, sent: BuiltRequest): SaveRefusal | undefined {
  const cells = new Set<string>();
  const reserves = new Set<string>();
  for (const field of invalidFieldsOf(cause)) {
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
  return cells.size > 0 || reserves.size > 0 ? { cells, reserves } : undefined;
}
