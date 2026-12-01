// B2-19a · 开关 union.jd.settle_by_pay_month.enabled（BR-FUND-02 细则第 4 点：默认 on；off 时京东订单行一律不写
// 结算佣金）。登记进配置注册表；生产的 union 模块把它经同一个配置端口（forRoot 的 config）交给京东适配器。
// 冻结的 [AC-B1-04ze#29～#31] 用同一个配置端口、报文是 16 且 payMonth 0，并逐次核对读了哪些键：没有候选行
// （17 且 payMonth 已过）的页不能多读这个键。
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  configItemSpecOf,
  configRegistry,
  configValueFits,
} from '../../../../apps/api/src/modules/content/domain/config-registry.ts';
import { switchSpecOf } from '../../../../apps/api/src/modules/content/domain/switch-registry.ts';
import type { UnionOrder } from '../../../../apps/api/src/modules/union/domain/types.ts';
import { JdUnionAdapter } from '../../../../apps/api/src/modules/union/infra/jd/jd-adapter.ts';
import {
  SECRET,
  configured,
  context,
  endpoints,
  removeDirectory,
  startUnion,
  temporaryDirectory,
  type UnionModuleOptions,
} from '../../union/jd-live-wiring/kit.ts';
import { inner, reply, win } from '../../union/jd-orders/kit.ts';
import { at } from '../wiring/db-kit.ts';
import { KEY, expectNotSettled, expectSettled, finishedRow, num } from './kit.ts';

/** 模块夹具的时钟是 2026-10-31T08:00:00Z（北京 10-31）：10-30 已过。 */
const PAY_MONTH_AT = at('2026-10-29T16:00:00.000Z');
/** 入口的数据库句柄替身；假配置端口从不查它。 */
const database = Object.freeze({ synthetic: 'jd-settle-switch-db-handle' });

let directory: string;
beforeEach(async () => {
  directory = await temporaryDirectory();
  const body = reply(inner([finishedRow({ payMonth: num('20261030') })], false)).body;
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>().mockImplementation(async () => new Response(body, { status: 200 })),
  );
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await removeDirectory(directory);
});

/** 生产模块工厂装配的 live 京东适配器。 */
async function liveAdapter(options: UnionModuleOptions | undefined, db: unknown) {
  const file = join(directory, 'FAKE_JD_SECRET_FILE.txt');
  await writeFile(file, SECRET, 'utf8');
  const registry = await startUnion(configured(file), endpoints(), [], db, options);
  const adapter = registry.get('jd');
  expect(adapter).toBeInstanceOf(JdUnionAdapter);
  return adapter;
}

/** 只对 KEY 用 answer 作答，其余键都未设。 */
function reading(answer: (appId: string) => unknown) {
  const configValue = vi.fn(async (appId: string, key: string): Promise<unknown> => {
    return key === KEY ? answer(appId) : null;
  });
  return { configValue, options: { config: () => ({ configValue }) } };
}

async function firstOrder(
  adapter: Awaited<ReturnType<typeof liveAdapter>>,
  appId = context.appId,
): Promise<UnionOrder> {
  const page = await adapter.listOrders(win, {}, { ...context, appId });
  expect(page.items).toHaveLength(1);
  return page.items[0]!;
}

// 错实现：没登记、登记成 object / 开关、登在别处、登两次。
it('[AC-B2-19a#14] 配置注册表登记 union.jd.settle_by_pay_month.enabled：boolean、config.business，紧跟 union.pdd.service_fee_bp，只登记一次；true / false 合法，其余不合法；不是应急开关', () => {
  const spec = configItemSpecOf(KEY);
  expect(spec).toMatchObject({
    key: KEY,
    valueType: 'boolean',
    options: null,
    permission: 'config.business',
  });
  const keys = configRegistry().map((entry) => entry.key);
  expect(keys.filter((key) => key === KEY)).toHaveLength(1);
  expect(keys.indexOf(KEY)).toBe(keys.indexOf('union.pdd.service_fee_bp') + 1);
  const registered = spec!;
  expect(configValueFits(registered, true)).toBe(true);
  expect(configValueFits(registered, false)).toBe(true);
  for (const value of ['false', 'true', 0, 1, null, {}]) {
    expect(configValueFits(registered, value), JSON.stringify(value)).toBe(false);
  }
  expect(switchSpecOf(KEY)).toBeNull();
});

// 错实现：读成 `value === true`（未配当关），或没把开关接到 live 适配器。
it.each([
  ['没有配置行（null）', null],
  ['没有配置行（undefined）', undefined],
  ['值为 null', { value: null, version: 1 }],
  ['值为 true', { value: true, version: 1 }],
  ['值为字符串 false（不是 JSON false）', { value: 'false', version: 1 }],
])(
  '[AC-B2-19a#15] 生产装配：%s → 开（默认 on，只有显式 false 才关），17 且 payMonth 已过写结算佣金',
  async (_name, answer) => {
    const { configValue, options } = reading(() => answer);
    const adapter = await liveAdapter(options, database);
    expectSettled(await firstOrder(adapter), 789n, PAY_MONTH_AT);
    expect(configValue).toHaveBeenCalledWith(context.appId, KEY);
  },
);

it('[AC-B2-19a#16] 没有配置来源（forRoot 无 config，或有 config 而无数据库）按未配处理：开', async () => {
  expectSettled(await firstOrder(await liveAdapter(undefined, undefined)), 789n, PAY_MONTH_AT);
  const { configValue, options } = reading(() => ({ value: false, version: 1 }));
  const withoutDb = await liveAdapter(options, undefined);
  expectSettled(await firstOrder(withoutDb), 789n, PAY_MONTH_AT);
  expect(configValue).not.toHaveBeenCalled();
});

// 错实现：不看开关、缓存、串 App。
it('[AC-B2-19a#17] 生产装配：显式 false → 关，京东订单行不写结算佣金；按订单所属 App 读、不缓存，改回 true 下一次就写', async () => {
  const values = new Map([
    [context.appId, true],
    ['fake-jd-settle-other-app', false],
  ]);
  const { options } = reading((appId) => ({ value: values.get(appId), version: 1 }));
  const adapter = await liveAdapter(options, database);
  expectSettled(await firstOrder(adapter), 789n, PAY_MONTH_AT);
  const other = await firstOrder(adapter, 'fake-jd-settle-other-app');
  expectNotSettled(other);
  expect(other.est_commission_fen).toBe(789n);
  values.set(context.appId, false);
  expectNotSettled(await firstOrder(adapter));
  values.set(context.appId, true);
  expectSettled(await firstOrder(adapter), 789n, PAY_MONTH_AT);
});

// 错实现：读失败当开或当关。
it('[AC-B2-19a#18] 生产装配：读开关失败 → listOrders 失败，不当作开或关', async () => {
  let fail = false;
  const { options } = reading(() => {
    if (fail) throw new Error('FAKE_CONFIG_STORE_DOWN');
    return null;
  });
  const adapter = await liveAdapter(options, database);
  expectSettled(await firstOrder(adapter), 789n, PAY_MONTH_AT);
  fail = true;
  const outcome = await adapter.listOrders(win, {}, context).then(
    () => 'resolved',
    () => 'rejected',
  );
  expect(outcome).toBe('rejected');
});
