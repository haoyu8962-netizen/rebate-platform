import { expect, it } from 'vitest';
import { useHarness } from '../../admin/auth/kit.ts';
import {
  conflict,
  listAll,
  listPage,
  owner,
  put,
  seedSwitch,
  setup,
  success,
  updated,
  type Page,
  type Row,
} from '../kill-switches/kit.ts';

const h = useHarness();
const platforms = ['jd', 'pdd', 'taobao'];
const payoutChannels = ['alipay', 'bank_card', 'wechat'];
const payChannels = ['alipay', 'wechat_pay'];
const unset = { value: null, version: 0, updated_by: null, updated_at: null } as const;

type Group = {
  prefix: string;
  suffixes: readonly string[];
  default: Row['default'];
  overrides?: Readonly<Record<string, boolean>>;
  options?: string[];
  permission?: 'switch.payout' | 'switch.pay';
};

// adminListKillSwitches 的登记默认值与权限，按本任务涉及的登记项顺序列出。
const groups: readonly Group[] = [
  { prefix: 'convert.enabled', suffixes: platforms, default: false },
  {
    prefix: 'convert.off_reason',
    suffixes: platforms,
    default: 'not_launched',
    options: ['not_launched', 'maintenance'],
  },
  { prefix: 'search.enabled', suffixes: platforms, default: null },
  { prefix: 'shop.entry.enabled', suffixes: platforms, default: false },
  { prefix: 'detail.sales.enabled', suffixes: platforms, default: false },
  { prefix: 'detail.shop_scores.enabled', suffixes: platforms, default: false },
  { prefix: 'detail.coupon_end.enabled', suffixes: platforms, default: false },
  {
    prefix: 'payout.channel_enabled',
    suffixes: payoutChannels,
    default: null,
    overrides: { alipay: true, bank_card: false, wechat: false },
    permission: 'switch.payout',
  },
  {
    prefix: 'payout.channel_paused',
    suffixes: payoutChannels,
    default: false,
    permission: 'switch.payout',
  },
  {
    prefix: 'pay.channel_enabled',
    suffixes: payChannels,
    default: null,
    permission: 'switch.pay',
  },
  { prefix: 'credit.enabled', suffixes: platforms, default: false },
  { prefix: 'campaign.collect.enabled', suffixes: platforms, default: false },
  { prefix: 'campaign.open.enabled', suffixes: platforms, default: false },
  { prefix: 'watch.enabled', suffixes: platforms, default: false },
];

const expected: Row[] = groups.flatMap((group) =>
  group.suffixes.map((suffix): Row => ({
    key: `${group.prefix}.${suffix}`,
    default: group.overrides?.[suffix] ?? group.default,
    value_type: group.options === undefined ? 'boolean' : 'enum',
    options: group.options ?? null,
    permissions: group.permission ? ['switch.all', group.permission] : ['switch.all'],
    admin_editable: true,
    ...unset,
  })),
);
const expectedKeys = expected.map((row) => row.key);

function expandedKeys(rows: readonly Row[]): string[] {
  return rows
    .map((row) => row.key)
    .filter((key) => groups.some(({ prefix }) => key.startsWith(`${prefix}.`)));
}

async function rowCounts(appId: string) {
  const [items, versions] = await Promise.all([
    h.db.selectFrom('config_items').select('key').where('app_id', '=', appId).execute(),
    h.db.selectFrom('config_item_versions').select('key').where('app_id', '=', appId).execute(),
  ]);
  return { items: items.length, versions: versions.length };
}

it('[AC-F1-10kd-LIST#1] 无写入时列出 41 个未设置的具体开关，读取不产生配置或版本记录', async () => {
  const f = await setup(h);
  const before = await rowCounts(f.appId);
  expect(before).toEqual({ items: 0, versions: 0 });

  const rows = await listAll(f, f.token);
  expect(await rowCounts(f.appId)).toEqual(before);
  expect(expandedKeys(rows).sort()).toEqual([...expectedKeys].sort());
  const byKey = new Map(rows.map((row) => [row.key, row]));
  for (const expectedRow of expected) {
    const actual = byKey.get(expectedRow.key);
    const normalized = actual && { ...actual, permissions: [...actual.permissions].sort() };
    expect(normalized, expectedRow.key).toEqual(expectedRow);
  }
});

it('[AC-F1-10kd-LIST#2] 已写的平台使用存储值和版本，其余平台仍各有未设置行', async () => {
  const f = await setup(h);
  await seedSwitch(h, f.appId, 'convert.enabled.pdd', true, 3);

  const rows = await listAll(f, f.token);
  const byKey = new Map(rows.map((row) => [row.key, row]));
  expect(byKey.size).toBe(rows.length);
  expect(byKey.get('convert.enabled.pdd')).toMatchObject({ value: true, version: 3 });
  expect(byKey.get('convert.enabled.jd')).toMatchObject(unset);
  expect(byKey.get('convert.enabled.taobao')).toMatchObject(unset);
});

it('[AC-F1-10kd-LIST#3] 名单外已写入的键与补出的键一起按登记项和键名排序', async () => {
  const f = await setup(h);
  const extraPlatform = 'convert.enabled.meituan';
  const extraChannel = 'payout.channel_enabled.zz_probe';
  await seedSwitch(h, f.appId, extraPlatform, false, 2);
  await seedSwitch(h, f.appId, extraChannel, false, 4);

  const rows = await listAll(f, f.token);
  // 固定键用于验证展开行插在登记位置，且没有被附加到列表末尾。
  const anchors: Readonly<Record<string, string>> = {
    'payout.channel_enabled': 'payout.queue_paused',
    'pay.channel_enabled': 'pay.enabled',
    'credit.enabled': 'settle.auto.enabled',
    'watch.enabled': 'growth.invite_bind.enabled',
  };
  const expectedOrder = groups.flatMap(({ prefix, suffixes }) => {
    const keys = suffixes.map((suffix) => `${prefix}.${suffix}`);
    if (prefix === 'convert.enabled') keys.push(extraPlatform);
    if (prefix === 'payout.channel_enabled') keys.push(extraChannel);
    const anchor = anchors[prefix];
    return anchor === undefined ? keys.sort() : [anchor, ...keys.sort()];
  });
  const orderedKeys = new Set([...expandedKeys(rows), ...Object.values(anchors)]);
  expect(rows.map((row) => row.key).filter((key) => orderedKeys.has(key))).toEqual(expectedOrder);
  expect(rows.find((row) => row.key === extraPlatform)).toMatchObject({ value: false, version: 2 });
  expect(rows.find((row) => row.key === extraChannel)).toMatchObject({ value: false, version: 4 });
});

it('[AC-F1-10kd-LIST#4] 每页 7 条拼成完整列表，各页 total 与展开后的总数一致', async () => {
  const f = await setup(h);
  const all = await listAll(f, f.token);
  const items: Row[] = [];
  const pageSize = 7;
  for (let page = 1; page <= Math.ceil(all.length / pageSize); page += 1) {
    const result = await success<Page>(
      await listPage(f.app, f.token, `?page=${page}&page_size=${pageSize}`),
      'list',
    );
    expect(result).toMatchObject({ page, page_size: pageSize, total: all.length });
    expect(result.items).toHaveLength(Math.min(pageSize, all.length - items.length));
    items.push(...result.items);
  }
  expect(items).toEqual(all);
  expect(new Set(items.map((row) => row.key)).size).toBe(items.length);
  expect(expandedKeys(items).sort()).toEqual([...expectedKeys].sort());
});

it('[AC-F1-10kd-LIST#5] 用列表版本首次设置关闭原因成功，旧版本改成另一取值返回 20902', async () => {
  const f = await setup(h);
  const key = 'convert.off_reason.pdd';
  const initial = (await listAll(f, f.token)).find((row) => row.key === key);
  expect(initial).toMatchObject(unset);
  const expected_version = initial!.version;
  const caller = owner(f);

  const change = await updated(
    await put(f.app, caller, key, { value: 'maintenance', expected_version }, null),
  );
  expect(change).toMatchObject({ key, value: 'maintenance', version: 1 });

  const rows = await listAll(f, f.token);
  expect(rows.find((row) => row.key === key)).toMatchObject({ value: 'maintenance', version: 1 });
  for (const platform of ['jd', 'taobao']) {
    expect(rows.find((row) => row.key === `convert.off_reason.${platform}`)).toMatchObject(unset);
  }

  await conflict(await put(f.app, caller, key, { value: 'not_launched', expected_version }, null));
  expect((await listAll(f, f.token)).find((row) => row.key === key)).toMatchObject({
    value: 'maintenance',
    version: 1,
  });
});

it('[AC-F1-10kd-LIST#6] 其他 app 写过同一具体键，本 app 仍显示未设置', async () => {
  const f = await setup(h);
  const key = 'convert.off_reason.jd';
  await seedSwitch(h, `${f.appId}-other`, key, 'maintenance', 5);

  const rows = await listAll(f, f.token);
  expect(rows.filter((row) => row.key === key)).toMatchObject([unset]);
});

it('[AC-F1-10kd-LIST#7] 无写入时展开 41 个具体键，工具开关不会被展开', async () => {
  const f = await setup(h);
  const rows = await listAll(f, f.token);
  expect(rows.filter((row) => row.key.startsWith('agent.tools.'))).toEqual([]);
  expect(expandedKeys(rows).sort()).toEqual([...expectedKeys].sort());
});
