// 服务端校验说比例哪里不对（纯函数）：写成一句话，并指出是哪几格。上限数值不写在页面上，合计由页面按填的值算。
import { commissionRulesTexts as t } from '../../texts/commission-rules.ts';
import type { Problem } from './answers.ts';
import {
  ROLE_FIELDS,
  RULE_ROLES,
  cellKey,
  ruleOf,
  type OrderType,
  type RatioCell,
  type RuleRole,
} from './draft.ts';
import {
  LEVELS,
  ORDER_TYPES,
  orderTypeLabel,
  percentOf,
  platformLabel,
  type VersionContents,
} from './model.ts';

/** The ratio a version pays for a cell: an indirect one is 0 while its switch is off. */
export function paidRatio(contents: VersionContents, cell: RatioCell): number | undefined {
  const rule = ruleOf(contents, cell);
  if (rule === undefined) return undefined;
  if (cell.role === 'indirect' && !contents.indirect_enabled) return 0;
  return rule[ROLE_FIELDS[cell.role]];
}

/** BR-CALC-07: the highest ratio of each role over the levels, and their sum. */
export function totalRatioOf(
  contents: VersionContents,
  platform: string,
  orderType: OrderType,
): Readonly<Record<RuleRole | 'sum', number>> {
  const peak = (role: RuleRole): number =>
    Math.max(
      ...LEVELS.map((level) => paidRatio(contents, { platform, orderType, level, role }) ?? 0),
    );
  const [own, direct, indirect] = [peak('own'), peak('direct'), peak('indirect')];
  return { own, direct, indirect, sum: own + direct + indirect };
}

const placeOf = ({ platform, level, order_type }: Problem): string =>
  [
    platform === undefined ? undefined : platformLabel(platform),
    order_type === undefined ? undefined : orderTypeLabel(order_type),
    level,
  ]
    .filter((part) => part !== undefined)
    .join(' · ');

/** `sent`: the ratios the server checked. */
export function problemText(problem: Problem, sent: VersionContents): string {
  const orderType = ORDER_TYPES.find((known) => known === problem.order_type);
  if (
    problem.code === 'total_ratio_exceeded' &&
    problem.platform !== undefined &&
    orderType !== undefined
  ) {
    const total = totalRatioOf(sent, problem.platform, orderType);
    return t.totalRatio(
      placeOf(problem),
      percentOf(total.own),
      percentOf(total.direct),
      percentOf(total.indirect),
      percentOf(total.sum),
    );
  }
  const text = Object.hasOwn(t.problems, problem.code) ? t.problems[problem.code] : undefined;
  return text === undefined ? t.otherProblem(problem.code) : text(placeOf(problem));
}

/** The platforms the problems ask to fill in: those rows are added to the page. */
export const askedPlatforms = (problems: readonly Problem[]): readonly string[] =>
  problems.flatMap(({ code, platform }) =>
    platform !== undefined && (code === 'missing_rule' || code === 'missing_reserve')
      ? [platform]
      : [],
  );

/** Every ratio (by cellKey) and reserve (by platform) the problems are about. */
export function markedBy(problems: readonly Problem[]): {
  readonly cells: ReadonlySet<string>;
  readonly reserves: ReadonlySet<string>;
} {
  const cells = new Set<string>();
  const reserves = new Set<string>();
  for (const { code, platform, level, order_type } of problems) {
    if (platform === undefined) continue;
    const orderType = ORDER_TYPES.find((known) => known === order_type);
    if (orderType === undefined) {
      reserves.add(platform);
      continue;
    }
    const levels = level === undefined ? LEVELS : LEVELS.filter((known) => known === level);
    const roles: readonly RuleRole[] = code === 'indirect_disabled' ? ['indirect'] : RULE_ROLES;
    for (const one of levels)
      for (const role of roles) cells.add(cellKey({ platform, orderType, level: one, role }));
  }
  return { cells, reserves };
}
