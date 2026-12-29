import { expect, it } from 'vitest';
import examplesCsv from '../../../../../specs/commission-examples.csv?raw';
import { trialOf, validationOf, type Problem } from './answers.ts';
import {
  askedPlatforms,
  differencesOf,
  examplesOf,
  highestTotal,
  noDifferences,
  reportRows,
  sortProblems,
  splitExample,
  summaryOf,
  targetOf,
} from './compare.ts';
import { LEVELS, ORDER_TYPES, UnreadableAnswer, type Rule, type VersionContents } from './model.ts';

interface Shape {
  readonly platforms?: readonly string[];
  readonly reserve?: number;
  readonly indirect?: boolean;
  readonly change?: (rule: Rule) => Rule;
}
function contents({
  platforms = ['taobao', 'jd'],
  reserve = 1000,
  indirect = true,
  change = (rule) => rule,
}: Shape = {}): VersionContents {
  return {
    indirect_enabled: indirect,
    reserves: platforms.map((platform) => ({
      platform: platform as Rule['platform'],
      reserve_bp: reserve,
    })),
    rules: platforms.flatMap((platform) =>
      LEVELS.flatMap((level) =>
        ORDER_TYPES.map((order_type) =>
          change({
            platform: platform as Rule['platform'],
            level,
            order_type,
            r_own_bp: 5000,
            r_direct_bp: 1000,
            r_indirect_bp: indirect ? 500 : 0,
          }),
        ),
      ),
    ),
  };
}

// ---- the 10 yuan example --------------------------------------------------------------------

it('[F1-08cl-UNIT#1] 10 元例子与服务端算法的样例表（specs/commission-examples.csv）逐条一致', () => {
  const [header, ...lines] = examplesCsv
    .trim()
    .split(/\r?\n/)
    .filter((line) => !line.startsWith('#'))
    .map((line) => line.split(','));
  const rows = lines
    .map((line) => Object.fromEntries(header!.map((key, index) => [key, line[index] ?? ''])))
    // What the example shows: an own purchase, both uplines there and able to receive, no tlj.
    .filter(
      (row) =>
        row['tlj_deduct_fen'] === '0' &&
        row['has_direct'] === 'true' &&
        row['same_person'] === 'none' &&
        (row['indirect_enabled'] === 'false' || row['has_indirect'] === 'true') &&
        ['owner', 'direct', 'indirect'].every((who) => row[`${who}_status`] === 'active'),
    );
  expect(rows.length).toBeGreaterThan(5);
  for (const row of rows) {
    const fen = (key: string): bigint => BigInt(row[key]!);
    const indirect = row['indirect_enabled'] === 'true';
    expect(
      splitExample(fen('n_base_fen'), {
        reserveBp: fen('reserve_bp'),
        ownBp: fen('r_own_bp'),
        directBp: fen('r_direct_bp'),
        indirectBp: indirect ? fen('r_indirect_bp') : undefined,
      }),
      row['id'],
    ).toEqual({
      reserve: fen('expected_reserve_fen'),
      own: fen('expected_own_fen'),
      direct: fen('expected_direct_fen'),
      indirect: indirect ? fen('expected_indirect_fen') : undefined,
      retain: fen('expected_platform_retain_fen'),
    });
  }
});

it('[F1-08cl-UNIT#2] 例子取自购 L1 的比例，每个平台一行；比例不全的平台不编数', () => {
  const odd = contents({
    platforms: ['taobao', 'jd'],
    indirect: false,
    change: (rule) =>
      rule.level === 'L1' && rule.order_type === 'self'
        ? { ...rule, r_own_bp: 3333, r_direct_bp: 555 }
        : { ...rule, r_own_bp: 9000 },
  });
  const [taobao, jd] = examplesOf({
    ...odd,
    reserves: [{ platform: 'taobao', reserve_bp: 1333 }],
  });
  expect(taobao).toEqual({
    platform: 'taobao',
    shares: { reserve: 134n, own: 288n, direct: 48n, indirect: undefined, retain: 530n },
  });
  expect(jd).toEqual({ platform: 'jd', shares: undefined });
});

// ---- differences ----------------------------------------------------------------------------

it('[F1-08ck-UNIT#12] 与基准的差异：同一种比例全部同样变化才合成一句，否则给出每一格；没改的预留另列', () => {
  const base = contents();
  expect(noDifferences(differencesOf(contents(), base))).toBe(true);
  const all = differencesOf(
    contents({ reserve: 1200, change: (rule) => ({ ...rule, r_own_bp: 5500 }) }),
    base,
  );
  expect(all.reserves).toEqual([
    { platform: 'taobao', from: 1000, to: 1200 },
    { platform: 'jd', from: 1000, to: 1200 },
  ]);
  expect(all.sameReserves).toEqual([]);
  expect(all.roles).toMatchObject([{ role: 'own', uniform: { from: 5000, to: 5500 } }]);
  const one = differencesOf(
    contents({
      change: (rule) =>
        rule.platform === 'jd' && rule.level === 'L3' && rule.order_type === 'share'
          ? { ...rule, r_direct_bp: 1100 }
          : rule,
    }),
    base,
  );
  expect(one.sameReserves).toEqual(['taobao', 'jd']);
  expect(one.roles).toEqual([
    {
      role: 'direct',
      uniform: undefined,
      changes: [
        {
          cell: { platform: 'jd', orderType: 'share', level: 'L3', role: 'direct' },
          from: 1000,
          to: 1100,
        },
      ],
    },
  ]);
});

it('[F1-08ck-UNIT#13] 关掉间推：开关与全部间推比例变 0 都写出来；多出来的平台写成从未填', () => {
  const off = differencesOf(contents({ indirect: false }), contents());
  expect(off.indirect).toEqual({ from: true, to: false });
  expect(off.roles).toMatchObject([{ role: 'indirect', uniform: { from: 500, to: 0 } }]);
  const more = differencesOf(contents(), contents({ platforms: ['taobao'] }));
  expect(more.reserves).toEqual([{ platform: 'jd', from: undefined, to: 1000 }]);
  expect(more.roles.map(({ role, uniform, changes }) => [role, uniform, changes.length])).toEqual([
    ['own', undefined, 6],
    ['direct', undefined, 6],
    ['indirect', undefined, 6],
  ]);
});

// ---- checks ---------------------------------------------------------------------------------

it('[F1-08ck-UNIT#14] 每条校验问题都归到一项，认不出的另列，不丢', () => {
  const problems: Problem[] = [
    { code: 'missing_rule', platform: 'jd', level: 'L1', order_type: 'self' },
    { code: 'unknown_platform', platform: 'jd' },
    { code: 'unknown_platform', platform: 'jd', level: 'L1', order_type: 'self' },
    { code: 'total_ratio_exceeded', platform: 'jd', order_type: 'self' },
    { code: 'effective_before_publish' },
    { code: 'toString' },
  ];
  const { byCheck, other } = sortProblems(problems);
  expect(byCheck.rules).toEqual([problems[0], problems[2]]);
  expect(byCheck.reserves).toEqual([problems[1]]);
  expect(byCheck.limits).toEqual([problems[3]]);
  expect(byCheck.notBeforePublish).toEqual([problems[4]]);
  expect(other).toEqual([problems[5]]);
});

it('[F1-08ck-UNIT#15] 定位：缺比例到那一组，合计超限到那个平台和类型，缺预留到预留，时间问题到生效时间', () => {
  const cells = (problem: Problem): number => {
    const target = targetOf(problem);
    return target?.kind === 'cells' ? target.cells.length : 0;
  };
  expect(cells({ code: 'missing_rule', platform: 'jd', level: 'L2', order_type: 'share' })).toBe(3);
  expect(cells({ code: 'total_ratio_exceeded', platform: 'jd', order_type: 'share' })).toBe(9);
  expect(targetOf({ code: 'missing_reserve', platform: 'jd' })).toEqual({
    kind: 'reserve',
    platform: 'jd',
  });
  expect(targetOf({ code: 'effective_not_increasing' })).toEqual({ kind: 'effectiveFrom' });
  expect(targetOf({ code: 'invalid_publish_at' })).toBeUndefined();
  expect(askedPlatforms([{ code: 'missing_reserve', platform: 'jd' }, { code: 'x' }])).toEqual([
    'jd',
  ]);
});

it('[F1-08ck-UNIT#16] 合计最高：各等级里分别取本人、直推、间推最高的相加；间推关闭按 0', () => {
  const mixed = (indirect: boolean): VersionContents =>
    contents({
      platforms: ['jd'],
      indirect,
      change: (rule) => {
        if (rule.order_type !== 'share') return rule;
        if (rule.level === 'L1') return { ...rule, r_direct_bp: 2000 };
        return rule.level === 'L3' ? { ...rule, r_own_bp: 6000 } : rule;
      },
    });
  expect(highestTotal(mixed(true))).toMatchObject({
    orderType: 'share',
    own: { bp: 6000n, level: 'L3' },
    direct: { bp: 2000n, level: 'L1' },
    sum: 8500n,
  });
  expect(highestTotal(mixed(false))?.sum).toBe(8000n);
});

it('[F1-08ck-UNIT#17] 校验回答自相矛盾时不算有结果：不能当成通过', () => {
  expect(validationOf({ valid: true, problems: [] })).toEqual([]);
  for (const data of [
    { valid: true, problems: [{ code: 'missing_rule' }] },
    { valid: false, problems: [] },
    { valid: true },
    null,
  ])
    expect(() => validationOf(data)).toThrow(UnreadableAnswer);
});

// ---- the trial report -----------------------------------------------------------------------

const totals = (own: number) => ({
  reserve_bp: 1000,
  reserve_fen: 100,
  own_fen: own,
  direct_fen: 90,
  indirect_fen: 0,
  platform_retain_fen: 810 - own,
});
const report = (platforms: unknown): unknown => ({
  trial_id: 'trial-1',
  sample_from: '2026-03-17T00:00:00+08:00',
  sample_to: '2026-03-24T00:00:00+08:00',
  sample_count: 3,
  expires_at: '2026-03-24T00:10:00+08:00',
  report: { platforms },
});

it('[F1-08cl-UNIT#3] 试算合计逐列相加，联盟佣金是各份之和；有平台没有现行数据时不拿半个合计来比', () => {
  const both = trialOf(
    report([
      { platform: 'taobao', current: totals(400), draft: totals(450) },
      { platform: 'jd', current: totals(400), draft: totals(300) },
    ]),
  );
  expect(reportRows(both).at(-1)).toMatchObject({
    platform: undefined,
    draft: { commission: 2000n, own: 750n, retain: 870n },
    current: { commission: 2000n, own: 800n },
  });
  expect(summaryOf(both)).toEqual({
    draft: { users: 930n, platform: 1070n },
    current: { users: 980n, platform: 1020n },
  });
  const partial = trialOf(
    report([
      { platform: 'taobao', current: totals(400), draft: totals(450) },
      { platform: 'jd', current: null, draft: totals(300) },
    ]),
  );
  expect(summaryOf(partial).current).toBeUndefined();
});

it('[F1-08cl-UNIT#4] 读不准的试算报告不算有报告', () => {
  const row = { platform: 'jd', current: null, draft: totals(300) };
  expect(trialOf(report([])).sample_count).toBe(3);
  for (const data of [
    report([row, row]),
    report([{ ...row, draft: { ...totals(300), own_fen: 1.5 } }]),
    report(undefined),
    { ...(report([row]) as object), expires_at: '2026-03-24' },
    { ...(report([row]) as object), trial_id: '' },
  ])
    expect(() => trialOf(data)).toThrow(UnreadableAnswer);
});
