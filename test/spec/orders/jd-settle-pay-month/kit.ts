// B2-19a 规则测试夹具（claude-independent；BR-FUND-02 细则「京东、拼多多已结算时的结算佣金」第 1、3、4 点，
// BR-FUND-09，BR-CALC-03 京东行；编排 D10-2408 ①、D10-2624、D10-3838）。
// 报文全部合成，只用 ../../union/jd-orders/kit.ts 已有的字段形状（row / num / inner / reply），不是录制，不新造字段。
// 每条 DTO 都由生产的 JdUnionAdapter.listOrders 给出，测试不自己填结算佣金或结算时间。
// 本文件不导入 @couli/db/testing。
import { expect } from 'vitest';
import { FixedClock } from '../../../../apps/api/src/modules/platform/index.ts';
import type {
  CallCtx,
  OrderPage,
  UnionOrder,
  UnionTransport,
} from '../../../../apps/api/src/modules/union/index.ts';
import {
  JdUnionAdapter,
  type JdAdapterOptions,
} from '../../../../apps/api/src/modules/union/infra/jd/jd-adapter.ts';
import { endpoint } from '../../union/jd-core/kit.ts';
import { ctx, inner, num, reply, row } from '../../union/jd-orders/kit.ts';
import { at } from '../wiring/db-kit.ts';

export { num } from '../../union/jd-orders/kit.ts';

export const KEY = 'union.jd.settle_by_pay_month.enabled';

/** 预估结算日 2026-11-20；当日 00:00（+08:00）是结算时间。 */
export const PAY_MONTH = '20261120';
export const PAY_MONTH_AT = at('2026-11-19T16:00:00.000Z');
/** 北京时间 2026-11-20 的最后一毫秒：等于当日，还不算已过。 */
export const LAST_NOT_PAST = '2026-11-20T15:59:59.999Z';
/** 北京时间 2026-11-21 00:00：UTC 仍是 11-20，已过。 */
export const FIRST_PAST = '2026-11-20T16:00:00.000Z';
export const LATER = '2026-11-28T02:00:00.000Z';
/** 手算：actualFee 7.89 元 → 789 分。 */
export const FEE_FEN = 789n;

export type SettleSwitch = NonNullable<JdAdapterOptions['settleByPayMonth']>;
export const ON: SettleSwitch = { read: async () => true };
export const OFF: SettleSwitch = { read: async () => false };

/** 一条已完成（17）的行：estimateFee 1.23、actualFee 7.89，payMonth 默认 20261120（整数）。 */
export function finishedRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return row({
    validCode: num('17'),
    finishTime: '2026-10-31 12:00:00',
    payMonth: num(PAY_MONTH),
    estimateFee: num('1.23'),
    actualFee: num('7.89'),
    estimateCosPrice: num('45.60'),
    actualCosPrice: num('44.10'),
    ...overrides,
  });
}

export interface ListOptions {
  /** 注入适配器的时钟。 */
  readonly now: string;
  /** null = 没有开关读口；缺省为开。 */
  readonly settle?: SettleSwitch | null;
  /** 包一层传输（归档）；缺省不包。 */
  readonly archive?: (transport: UnionTransport, clock: FixedClock) => UnionTransport;
}

export function jdAdapter(
  rows: readonly Record<string, unknown>[],
  options: ListOptions,
): JdUnionAdapter {
  const clock = new FixedClock(options.now);
  const transport: UnionTransport = async () => reply(inner(rows, false));
  const settle = options.settle === undefined ? ON : options.settle;
  return new JdUnionAdapter({
    clock,
    credentials: async () => ({ appKey: 'fake-jd-app-key', appSecret: 'plain-plain-plain-plain' }),
    transport: options.archive === undefined ? transport : options.archive(transport, clock),
    endpoint,
    ...(settle === null ? {} : { settleByPayMonth: settle }),
  });
}

/** 时钟此刻往前一小时的窗口。 */
export function windowAt(now: string) {
  const end = new FixedClock(now);
  const start = new FixedClock(now);
  start.advanceMs(-3_600_000);
  return { from: start.now().toISOString(), to: end.now().toISOString() };
}

/** 真实列表入口（rowErrors = collect）取回的一页。 */
export function listed(
  rows: readonly Record<string, unknown>[],
  options: ListOptions,
  call: Partial<CallCtx> = {},
): Promise<OrderPage> {
  return jdAdapter(rows, options).listOrders(
    windowAt(options.now),
    {},
    { ...ctx, rowErrors: 'collect', ...call },
  );
}

/** 一页一行，照常映射（没有被拒的行）。 */
export async function listedOne(
  input: Record<string, unknown>,
  options: ListOptions,
): Promise<UnionOrder> {
  const page = await listed([input], options);
  expect(page.rejected ?? [], 'rejected rows').toEqual([]);
  expect(page.items, 'listed orders').toHaveLength(1);
  return page.items[0]!;
}

/** 已结算：结算佣金 = actualFee，settled_at = payMonth 当日 00:00（+08:00）。 */
export function expectSettled(
  order: UnionOrder,
  fen: bigint = FEE_FEN,
  settledAt: Date = PAY_MONTH_AT,
): void {
  expect(order.settle_commission_fen).toBe(fen);
  expect(order.settled_at).toEqual(settledAt);
  expect(order.raw_status).toBe('17');
}

/** 不算已结算：不写结算佣金（null，不是 0）、没有结算时间。 */
export function expectNotSettled(order: UnionOrder): void {
  expect(order.settle_commission_fen).toBeNull();
  expect(order.settled_at).toBeNull();
}

/** 对照：同一时钟、同一开关下 payMonth 已过的 17 必须已结算；防「一律不写」的实现混过反例。 */
export async function expectControl(now: string = LATER): Promise<void> {
  expectSettled(await listedOne(finishedRow(), { now }));
}
