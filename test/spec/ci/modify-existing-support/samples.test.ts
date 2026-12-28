// CT-06samples. A ledger entry for shared data still covers no test block. Exercise the public
// checks on real Git ranges, with the same support data at the early and final checks.
import { afterAll, expect, it } from 'vitest';
import { checkEarly } from '../../../../tools/ci/evidence-check.ts';
import {
  type Fields,
  SLOW,
  TASK,
  branch,
  check,
  cleanup,
  ledger,
  makeRepo,
  problemsOf,
  support,
  supportRecord,
  trusted,
} from './kit.ts';

afterAll(cleanup);

const list = 'test/spec/content/kill-switches-unset/list.int.test.ts';
const registry = 'test/spec/content/switch-read/kit.ts';
const page = 'test/spec/frontend/admin-kill-switches-unset/list.test.ts';
const before = [
  "import { expect, it } from 'vitest';",
  "const platforms = ['jd', 'taobao', 'pdd'] as const;",
  'const groups: readonly Group[] = [',
  "  { prefix: 'credit.enabled', suffixes: platforms, default: false },",
  "  { prefix: 'watch.enabled', suffixes: platforms, default: false },",
  '];',
  "it('[AC-T9-01#1] unchanged', () => { expect(render()).toEqual(groups); });",
  '',
].join('\n');
const row = "  { prefix: 'campaign.collect.enabled', suffixes: platforms, default: false },";
const expanded = before.replace("  { prefix: 'watch", row + "\n  { prefix: 'watch");
const pairs =
  "const platformDefaults = [\n  ['credit.enabled', false],\n  ['watch.enabled', false],\n] as const;\n";
const pair = "  ['campaign.open.enabled', false],";
const longer = pairs.replace('] as const;', pair + '\n] as const;');

function exercise(file: string, base: string, fields: Fields = {}) {
  const repo = makeRepo('sample-list', { [file]: base });
  const declaration = ledger([support(file, fields)]);
  const root = trusted('sample-list', declaration);
  return (after: string, record: Record<string, unknown> = {}, declared = true) => {
    const text = declared ? declaration : ledger(null);
    const head = branch(
      repo,
      'example',
      { [file]: after, ['ops/tasks/' + TASK + '.yaml']: text },
      declared ? [supportRecord(file, base, after, { ...fields, ...record })] : [],
    );
    const early = checkEarly({
      prDir: repo.dir,
      base: repo.base,
      spec: head,
      task: TASK,
      trusted: root,
    });
    const report = check(repo, head, root, 'none');
    return { early: early.problems, final: problemsOf(report), ok: report.ok };
  };
}
type Outcome = ReturnType<ReturnType<typeof exercise>>;
function accepted(result: Outcome) {
  expect(result.early).toEqual([]);
  expect(result.ok, result.final).toBe(true);
}
function refused(result: Outcome) {
  expect(result.early.length).toBeGreaterThan(0);
  expect(result.ok).toBe(false);
}

it(
  '[AC-CT-06samples#1] 已登记的普通清单允许插入同形对象，保留 default 字段、全部旧行和断言',
  () => {
    const run = exercise(list, before);
    refused(run(expanded.replace("prefix: 'credit.enabled'", "prefix: 'other.enabled'")));
    const changed = run(expanded.replace('toEqual(groups)', 'toEqual(render())'));
    refused(changed);
    expect(changed.early.join(' ')).toContain('is not declared and differs from the base');
    expect(changed.final).toContain('is not declared and differs from the base');
    refused(run(expanded.replace(row, row.replace('campaign.collect', 'watch'))));
    for (const key of ['payout.new', 'credit.batch', 'growth.invite_bind', 'permission.grant']) {
      refused(run(expanded.replace(row, row.replace('campaign.collect', key))));
    }
    refused(run(expanded.replace(row, row.replace('platforms', 'obtain()'))));
    refused(
      run(expanded.replace(row, row.replace('default: false', 'default: false, extra: true'))),
    );
    refused(run(expanded.replace(row, row.replace('default: false', 'default: true'))));
    const labels = "const rows = [\n  { label: 'old', key: 'a', enabled: false },\n] as const;\n";
    const duplicate = labels.replace(
      '] as const;',
      "  { label: 'new', key: 'a', enabled: false },\n] as const;",
    );
    refused(exercise(list, labels)(duplicate));
    accepted(run(expanded.replace(row, row + '\n' + row.replace('collect', 'open'))));
  },
  SLOW,
);

it(
  '[AC-CT-06samples#2] 只追加元组时保留原顺序，不接受动态表达式、展开、重复键或表外改动',
  () => {
    const run = exercise(page, pairs);
    for (const other of [
      "  ['campaign.open.enabled', pick()],",
      "  ['campaign.open.enabled', flag || false],",
      "  ['campaign.open.enabled', ...values],",
      "  ['watch.enabled', false],",
      "  ['credit.enabled.jd', false],",
      "  ['attr_code', false],",
      "  ['relation_id', false],",
      "  ['growth.invite_bind.enabled', false],",
      '  ...extra,',
      "  ['campaign.open.enabled', false],\n];\nrun();\nconst extra = [",
    ])
      refused(run(longer.replace(pair, other)));
    refused(run(longer.replace("'credit.enabled'", "'old.enabled'")));
    refused(run(longer.replace("  ['credit.enabled', false],\n", '')));
    refused(
      run(
        longer.replace(
          "  ['credit.enabled', false],\n  ['watch.enabled', false],",
          "  ['watch.enabled', false],\n  ['credit.enabled', false],",
        ),
      ),
    );
    const inserted = pairs.replace("  ['credit", pair + '\n' + "  ['credit");
    for (const use of [
      'const first = platformDefaults.at(0);',
      'const indexed = platformDefaults.map((row, index) => [index, row]);',
      'const lines = Array.from(platformDefaults.entries());',
    ]) {
      refused(exercise(page, pairs + use)(inserted + use));
    }
    for (const check of ['expect(actual).toEqual', 'expectRows']) {
      const helper = (data: string) =>
        'export function verify(actual: unknown) {\n  ' +
        check +
        '(' +
        data.replace('const platformDefaults = ', '').replace(' as const;\n', '') +
        ');\n}\n';
      refused(exercise(registry, helper(pairs))(helper(longer)));
    }
    accepted(run(inserted));
    accepted(run(longer));
  },
  SLOW,
);

it(
  '[AC-CT-06samples#3] 表内已有的样例构造器可沿用原参数布局，新增调用、换权限和嵌套执行都拒绝',
  () => {
    const base = [
      'function entry(pattern, sample, type, value, permissions) {',
      '  return { pattern, sample, type, value, permissions };',
      '}',
      'export const EXPECTED: readonly ExpectedSwitch[] = [',
      "  entry('credit.enabled.<platform>', 'credit.enabled.taobao', BOOL, false, ALL),",
      '];',
      '',
    ].join('\n');
    const extra =
      "  entry('campaign.collect.enabled.<platform>', 'campaign.collect.enabled.jd', BOOL, false, ALL),";
    const add = (item: string) => base.replace('];', item + '\n];');
    const run = exercise(registry, base);
    for (const item of [
      extra.replace('entry(', 'execute('),
      extra.replace('ALL', 'PRIVILEGED'),
      extra.replaceAll('campaign.collect', 'credit'),
      extra.replaceAll('campaign.collect', 'order.attribution'),
      "  entry('credit.enabled.jd', 'credit.enabled.jd', BOOL, false, ALL),",
      "  entry('growth.invite_bind.enabled', 'growth.invite_bind.enabled', BOOL, false, ALL),",
      extra.replace('BOOL', 'getType()'),
      extra.replace('false', '() => false'),
      extra.replace('entry(', 'expect('),
      extra.replace(', ALL)', ')'),
      extra.replace(', ALL)', ', ALL, ALL)'),
      extra.replace('BOOL, false', 'false, BOOL'),
    ])
      refused(run(add(item)));
    const impure = (text: string) =>
      'let sequence = 0;\n' + text.replace('return { pattern', 'return { n: ++sequence, pattern');
    const prepended = base.replace("  entry('credit", extra + '\n' + "  entry('credit");
    refused(exercise(registry, impure(base))(impure(prepended)));
    accepted(run(prepended));
    accepted(run(add(extra)));
  },
  SLOW,
);

it(
  '[AC-CT-06samples#4] 资金、归属、属性、回放和声明缺失的文件均不获得普通清单例外',
  () => {
    for (const file of [
      'test/spec/commission/calc/kit.ts',
      'test/spec/contracts/settle-adjusted-template/kit.ts',
      'test/spec/union/kit.ts',
      'test/spec/orders/match/kit.ts',
      'test/spec/linking/kit.ts',
      'test/spec/content/payout.test.ts',
      'test/spec/growth/backfill-claims/kit.ts',
      'test/spec/contracts/pay-admin-http/kit.ts',
      'test/spec/unknown-module/kit.ts',
      'test/spec/frontend/admin-orders/fixtures.ts',
      'test/properties/catalog/kit.ts',
      'test/replay/campaign/kit.ts',
    ]) {
      refused(exercise(file, pairs)(longer));
    }
    const run = exercise(page, pairs);
    refused(run(longer, {}, false));
    for (const file of [
      'test/spec/frontend/admin-messages/fixtures.ts',
      'test/spec/frontend/h5-help/fixtures.ts',
    ]) {
      const plain = exercise(file, pairs);
      refused(plain(longer.replace(pair, pair.replace('campaign.open', 'order.attribution'))));
      accepted(plain(longer));
    }
    for (const fields of [
      {
        reason: 'ruling_correction',
        br: undefined,
        overturned: 'D10-1500',
        basis: '规划/02 §12.3',
      },
      { reason: 'tighten_only', br: undefined },
      { reason: 'flake_fix', br: undefined },
    ]) {
      const denied = exercise(page, pairs, fields)(longer);
      refused(denied);
      expect(denied.early.join(' ')).toContain('an existing array');
      expect(denied.final).toContain('an existing array');
    }
    accepted(run(longer));
  },
  SLOW,
);

it(
  '[AC-CT-06samples#5] 早检通过后仍须核对两个文件摘要和至少一项反向失败记录',
  () => {
    const run = exercise(page, pairs);
    for (const patch of [
      { before_sha256: '0'.repeat(64) },
      { after_sha256: '0'.repeat(64) },
      { reverse_red: [] },
    ]) {
      const result = run(longer, patch);
      expect(result.early).toEqual([]);
      expect(result.ok).toBe(false);
      expect(result.final).toContain(Object.keys(patch)[0]!);
    }
    accepted(run(longer));
  },
  SLOW,
);
