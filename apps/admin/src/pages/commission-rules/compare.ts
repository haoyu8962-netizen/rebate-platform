// 已保存草稿与基准版本的差异、校验结果归到检查项、试算报告的合计，以及发布确认里的 10 元例子（纯函数）。
// 金额是 bigint 分，只用 @couli/money 运算；例子与服务端 splitCommission 同一算法：先扣预留（尾差归平台），
// 余下每份各自向下取整，剩下的归平台。
import { addFen, applyReserve, parseFen, splitByBp, subFen } from '@couli/money';
import type { Problem, Trial, TrialTotals } from './answers.ts';
import {
  ROLE_FIELDS,
  RULE_ROLES,
  cellKey,
  groupsOf,
  reserveOf,
  ruleOf,
  type OrderType,
  type RatioCell,
  type RuleRole,
} from './draft.ts';
import {
  LEVELS,
  ORDER_TYPES,
  orderedPlatforms,
  platformsOf,
  type VersionContents,
} from './model.ts';

// ---- differences from the base version -------------------------------------------------------

/** One ratio on both sides; undefined: that version has none. */
export interface Change {
  readonly from: number | undefined;
  readonly to: number | undefined;
}
export interface RatioChange extends Change {
  readonly cell: RatioCell;
}
export interface RoleChanges {
  readonly role: RuleRole;
  readonly changes: readonly RatioChange[];
  /** Every ratio of the role goes from the same value to the same other value. */
  readonly uniform: { readonly from: number; readonly to: number } | undefined;
}
export interface Differences {
  readonly indirect: { readonly from: boolean; readonly to: boolean } | undefined;
  readonly reserves: readonly (Change & { readonly platform: string })[];
  /** Only the roles with changes. */
  readonly roles: readonly RoleChanges[];
}

/** The ratio a version pays for a cell: an indirect one is 0 while its switch is off. */
export function paidRatio(contents: VersionContents, cell: RatioCell): number | undefined {
  const rule = ruleOf(contents, cell);
  if (rule === undefined) return undefined;
  if (cell.role === 'indirect' && !contents.indirect_enabled) return 0;
  return rule[ROLE_FIELDS[cell.role]];
}

export function differencesOf(draft: VersionContents, base: VersionContents): Differences {
  const platforms = orderedPlatforms([...platformsOf(base), ...platformsOf(draft)]);
  const groups = groupsOf(platforms);
  const roles = RULE_ROLES.flatMap((role): readonly RoleChanges[] => {
    const all = groups.map((group): RatioChange => {
      const cell: RatioCell = { ...group, role };
      return { cell, from: paidRatio(base, cell), to: paidRatio(draft, cell) };
    });
    const changes = all.filter((change) => change.from !== change.to);
    const first = changes[0];
    if (first === undefined) return [];
    const { from, to } = first;
    const uniform =
      from !== undefined &&
      to !== undefined &&
      changes.length === all.length &&
      all.every((change) => change.from === from && change.to === to);
    return [{ role, changes, uniform: uniform ? { from, to } : undefined }];
  });
  return {
    indirect:
      draft.indirect_enabled === base.indirect_enabled
        ? undefined
        : { from: base.indirect_enabled, to: draft.indirect_enabled },
    reserves: platforms
      .map((platform) => ({
        platform,
        from: reserveOf(base, platform),
        to: reserveOf(draft, platform),
      }))
      .filter((change) => change.from !== change.to),
    roles,
  };
}

export const noDifferences = ({ indirect, reserves, roles }: Differences): boolean =>
  indirect === undefined && reserves.length === 0 && roles.length === 0;

/** The changes of one role, put together by platform and order type for reading. */
export function changesByRow(changes: readonly RatioChange[]): readonly {
  readonly platform: string;
  readonly orderType: OrderType;
  readonly changes: readonly RatioChange[];
}[] {
  const rows = new Map<string, RatioChange[]>();
  for (const change of changes) {
    const key = `${change.cell.platform}:${change.cell.orderType}`;
    rows.set(key, [...(rows.get(key) ?? []), change]);
  }
  return [...rows.values()].map((row) => ({
    platform: row[0]!.cell.platform,
    orderType: row[0]!.cell.orderType,
    changes: row,
  }));
}

// ---- the highest total ratio -----------------------------------------------------------------

export interface Peak {
  readonly bp: bigint;
  /** The first level with it. */
  readonly level: string;
}
/** For one platform and order type: the highest ratio of each role, and their sum (BR-CALC-07). */
export interface TotalRatio {
  readonly platform: string;
  readonly orderType: OrderType;
  readonly own: Peak;
  readonly direct: Peak;
  readonly indirect: Peak;
  readonly sum: bigint;
}

export function totalRatioOf(
  contents: VersionContents,
  platform: string,
  orderType: OrderType,
): TotalRatio {
  const peakOf = (role: RuleRole): Peak => {
    let peak: Peak = { bp: 0n, level: LEVELS[0]! };
    for (const level of LEVELS) {
      const bp = parseFen(paidRatio(contents, { platform, orderType, level, role }) ?? 0);
      if (bp > peak.bp) peak = { bp, level };
    }
    return peak;
  };
  const [own, direct, indirect] = [peakOf('own'), peakOf('direct'), peakOf('indirect')];
  return { platform, orderType, own, direct, indirect, sum: own.bp + direct.bp + indirect.bp };
}

/** The highest of them all; undefined without any platform. */
export function highestTotal(contents: VersionContents): TotalRatio | undefined {
  let highest: TotalRatio | undefined;
  for (const platform of platformsOf(contents))
    for (const orderType of ORDER_TYPES) {
      const total = totalRatioOf(contents, platform, orderType);
      if (highest === undefined || total.sum > highest.sum) highest = total;
    }
  return highest;
}

// ---- checks ----------------------------------------------------------------------------------

export type CheckKey =
  'rules' | 'reserves' | 'limits' | 'indirect' | 'increasing' | 'notBeforePublish';
export const CHECK_KEYS: readonly CheckKey[] = [
  'rules',
  'reserves',
  'limits',
  'indirect',
  'increasing',
  'notBeforePublish',
];

const CHECK_OF: Readonly<Record<string, readonly CheckKey[]>> = {
  missing_rule: ['rules'],
  duplicate_rule: ['rules'],
  missing_reserve: ['reserves'],
  duplicate_reserve: ['reserves'],
  ratio_out_of_range: ['limits'],
  reserve_out_of_range: ['limits'],
  activity_bonus_out_of_range: ['limits'],
  total_ratio_exceeded: ['limits'],
  indirect_disabled: ['indirect'],
  effective_not_increasing: ['increasing'],
  invalid_published_effective_from: ['increasing'],
  effective_before_publish: ['notBeforePublish'],
  invalid_effective_from: ['notBeforePublish'],
  invalid_publish_at: ['notBeforePublish'],
};
const UNKNOWN_PLATFORM = 'unknown_platform';

export interface SortedProblems {
  readonly byCheck: Readonly<Record<CheckKey, readonly Problem[]>>;
  /** Codes this page does not know: shown as they are, and they count as not passed. */
  readonly other: readonly Problem[];
}

/** Every problem under the check it fails. None is dropped. */
export function sortProblems(problems: readonly Problem[]): SortedProblems {
  const byCheck: Record<CheckKey, Problem[]> = {
    rules: [],
    reserves: [],
    limits: [],
    indirect: [],
    increasing: [],
    notBeforePublish: [],
  };
  const other: Problem[] = [];
  for (const problem of problems) {
    // The code alone does not say whether a rule or a reserve row names the platform; a rule does
    // give its level.
    const checks: readonly CheckKey[] | undefined =
      problem.code === UNKNOWN_PLATFORM
        ? problem.level === undefined && problem.order_type === undefined
          ? ['reserves']
          : ['rules']
        : Object.hasOwn(CHECK_OF, problem.code)
          ? CHECK_OF[problem.code]
          : undefined;
    if (checks === undefined) other.push(problem);
    else for (const check of checks) byCheck[check].push(problem);
  }
  return { byCheck, other };
}

/** What a problem is about in the editor. */
export type ProblemTarget =
  | { readonly kind: 'cells'; readonly cells: readonly RatioCell[] }
  | { readonly kind: 'reserve'; readonly platform: string }
  | { readonly kind: 'effectiveFrom' };

const TIME_CODES: ReadonlySet<string> = new Set([
  'effective_not_increasing',
  'effective_before_publish',
  'invalid_effective_from',
]);

/** Undefined: nothing in the editor to go to. */
export function targetOf(problem: Problem): ProblemTarget | undefined {
  const { code, platform, level, order_type } = problem;
  if (TIME_CODES.has(code)) return { kind: 'effectiveFrom' };
  if (platform === undefined) return undefined;
  const orderType = ORDER_TYPES.find((known) => known === order_type);
  if (orderType === undefined) return { kind: 'reserve', platform };
  const levels = level === undefined ? LEVELS : LEVELS.filter((known) => known === level);
  if (levels.length === 0) return undefined;
  const roles: readonly RuleRole[] = code === 'indirect_disabled' ? ['indirect'] : RULE_ROLES;
  return {
    kind: 'cells',
    cells: levels.flatMap((one) =>
      roles.map((role) => ({ platform, orderType, level: one, role })),
    ),
  };
}

/** The platforms the problems ask to fill in: those rows are added to the editor. */
export const askedPlatforms = (problems: readonly Problem[]): readonly string[] =>
  problems.flatMap(({ code, platform }) =>
    platform !== undefined && (code === 'missing_rule' || code === 'missing_reserve')
      ? [platform]
      : [],
  );

/** Every cell and reserve a problem is about, by the keys the editor uses. */
export function markedBy(problems: readonly Problem[]): {
  readonly cells: ReadonlySet<string>;
  readonly reserves: ReadonlySet<string>;
} {
  const cells = new Set<string>();
  const reserves = new Set<string>();
  for (const problem of problems) {
    const target = targetOf(problem);
    if (target?.kind === 'cells') for (const cell of target.cells) cells.add(cellKey(cell));
    else if (target?.kind === 'reserve') reserves.add(target.platform);
  }
  return { cells, reserves };
}

// ---- the trial report ------------------------------------------------------------------------

export interface Amounts {
  readonly commission: bigint;
  readonly reserve: bigint;
  readonly own: bigint;
  readonly direct: bigint;
  readonly indirect: bigint;
  readonly retain: bigint;
}
export type AmountKey = keyof Amounts;

export interface ReportRow {
  /** Undefined: the total of all platforms. */
  readonly platform: string | undefined;
  readonly draft: Amounts;
  /** Undefined: the version in effect has nothing for the platform (for one of them, in the total). */
  readonly current: Amounts | undefined;
  /** Undefined for the total: ratios are not added up. */
  readonly draftReserveBp: number | undefined;
  readonly currentReserveBp: number | undefined;
}

const ZERO: Amounts = {
  commission: 0n,
  reserve: 0n,
  own: 0n,
  direct: 0n,
  indirect: 0n,
  retain: 0n,
};

/** The amounts of one side; the commission is what they add up to (it is not sent on its own). */
function amountsOf(totals: TrialTotals): Amounts {
  const reserve = parseFen(totals.reserve_fen);
  const own = parseFen(totals.own_fen);
  const direct = parseFen(totals.direct_fen);
  const indirect = parseFen(totals.indirect_fen);
  const retain = parseFen(totals.platform_retain_fen);
  const commission = [own, direct, indirect, retain].reduce(addFen, reserve);
  return { commission, reserve, own, direct, indirect, retain };
}

const added = (left: Amounts, right: Amounts): Amounts => ({
  commission: addFen(left.commission, right.commission),
  reserve: addFen(left.reserve, right.reserve),
  own: addFen(left.own, right.own),
  direct: addFen(left.direct, right.direct),
  indirect: addFen(left.indirect, right.indirect),
  retain: addFen(left.retain, right.retain),
});

/** One row per platform as the report lists them, then the total. */
export function reportRows(trial: Trial): readonly ReportRow[] {
  const rows = trial.report.platforms.map(({ platform, current, draft }): ReportRow => ({
    platform,
    draft: amountsOf(draft),
    current: current === null ? undefined : amountsOf(current),
    draftReserveBp: draft.reserve_bp,
    currentReserveBp: current?.reserve_bp,
  }));
  let current: Amounts | undefined = ZERO;
  let draft = ZERO;
  for (const row of rows) {
    draft = added(draft, row.draft);
    current =
      current === undefined || row.current === undefined ? undefined : added(current, row.current);
  }
  return [
    ...rows,
    { platform: undefined, draft, current, draftReserveBp: undefined, currentReserveBp: undefined },
  ];
}

export interface Totals {
  /** Own, direct and indirect shares together. */
  readonly users: bigint;
  /** The reserve and what the platform retains. */
  readonly platform: bigint;
}
const totalsOf = ({ own, direct, indirect, reserve, retain }: Amounts): Totals => ({
  users: addFen(addFen(own, direct), indirect),
  platform: addFen(reserve, retain),
});

export interface TrialSummary {
  readonly draft: Totals;
  /** Undefined: a platform has nothing to compare with. */
  readonly current: Totals | undefined;
}

export function summaryOf(trial: Trial): TrialSummary {
  const total = reportRows(trial).at(-1)!;
  return {
    draft: totalsOf(total.draft),
    current: total.current === undefined ? undefined : totalsOf(total.current),
  };
}

export const differenceFen = (draft: bigint, current: bigint): bigint => subFen(draft, current);

// ---- the example of the publish dialog -------------------------------------------------------

/** The commission of the example: 10 yuan, in fen. */
export const EXAMPLE_FEN = 1000n;

export interface ExampleShares {
  readonly reserve: bigint;
  readonly own: bigint;
  readonly direct: bigint;
  /** Undefined while the indirect share is off. */
  readonly indirect: bigint | undefined;
  readonly retain: bigint;
}
export interface ExampleRow {
  readonly platform: string;
  /** Undefined: the platform's ratios are not complete, so there is nothing to work out. */
  readonly shares: ExampleShares | undefined;
}

/** `indirectBp` undefined: the indirect share is off. */
export interface ExampleRatios {
  readonly reserveBp: bigint;
  readonly ownBp: bigint;
  readonly directBp: bigint;
  readonly indirectBp: bigint | undefined;
}

/** The steps of the server's splitCommission without a tlj deduction (BR-CALC-02, BR-CALC-08). */
export function splitExample(
  fen: bigint,
  { reserveBp, ownBp, directBp, indirectBp }: ExampleRatios,
): ExampleShares {
  const { after_reserve_fen, reserve_fen } = applyReserve(fen, reserveBp);
  const { shares, remainder } = splitByBp(after_reserve_fen, [
    ownBp,
    directBp,
    ...(indirectBp === undefined ? [] : [indirectBp]),
  ]);
  return {
    reserve: reserve_fen,
    own: shares[0]!,
    direct: shares[1]!,
    indirect: shares[2],
    retain: remainder,
  };
}

/** How EXAMPLE_FEN is split when an L1 member buys and the uplines are L1 too, by platform. */
export function examplesOf(contents: VersionContents): readonly ExampleRow[] {
  return platformsOf(contents).map((platform) => {
    const reserveBp = reserveOf(contents, platform);
    const rule = ruleOf(contents, { platform, orderType: 'self', level: 'L1' });
    if (reserveBp === undefined || rule === undefined) return { platform, shares: undefined };
    try {
      const shares = splitExample(EXAMPLE_FEN, {
        reserveBp: parseFen(reserveBp),
        ownBp: parseFen(rule.r_own_bp),
        directBp: parseFen(rule.r_direct_bp),
        indirectBp: contents.indirect_enabled ? parseFen(rule.r_indirect_bp) : undefined,
      });
      return { platform, shares };
    } catch {
      // Ratios adding up to more than 100%: the validation says so; the server decides.
      return { platform, shares: undefined };
    }
  });
}
