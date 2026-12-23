// B1-09za (D10-969, 人工对人工以最新为准): unit tests of the rights command's sub-reason choice by
// hand — the pure deciders (manualOnResolve, manualOnEnded) and record() on a terminal PUNISH order
// with the store modules replaced by fakes (no database). Synthetic ids only.
// B2-04zzt (BR-FUND-06 细则「入账后等佣金时联盟才给结果」): record() on a stored record of a credited or
// clawed back order: what is written on it, when the pending row is closed and with which note, and
// which results are only alerted. The cases that depend on the stores' own statements run them on an
// in-memory driver (`memory` below).
import type { DB } from '@couli/db';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type DatabaseConnection,
  type QueryResult,
  type Selectable,
  type Transaction,
} from 'kysely';
import { beforeEach, expect, it, vi } from 'vitest';
import type { OrderUpdateChange, RightsRecordInput } from '../../orders/index.ts';
import type { ClawbackOrder } from '../clawback/index.ts';
import {
  createRebatePort,
  type RebateDependencies,
  type RebatePort,
} from '../rebate/application/rebate.ts';
import {
  REASON_SUB_SET_AUDIT_ACTION,
  REASON_SUB_SOURCE_STORED,
  createRightsCommandPort,
  manualOnEnded,
  manualOnResolve,
  type RightsSystemAudit,
} from './rights-command.ts';
import { closeWaitingRights, type OrderRightsRow } from './rights-store.ts';

const store = vi.hoisted(() => ({
  findRights: vi.fn(),
  insertRights: vi.fn(),
  updateRightsResult: vi.fn(),
  writeRightsManual: vi.fn(),
  casManualReasonSub: vi.fn(),
  readOpenDeductionTotal: vi.fn(),
  hasWaitingRights: vi.fn(),
  readRebateOrder: vi.fn(),
  casReasonSub: vi.fn(),
  computeRightsPending: vi.fn(),
  casRightsPending: vi.fn(),
  resolvePending: vi.fn(),
}));

vi.mock('./rights-store.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./rights-store.ts')>()),
  findRights: store.findRights,
  insertRights: store.insertRights,
  updateRightsResult: store.updateRightsResult,
  writeRightsManual: store.writeRightsManual,
  casManualReasonSub: store.casManualReasonSub,
  readOpenDeductionTotal: store.readOpenDeductionTotal,
  hasWaitingRights: store.hasWaitingRights,
}));
vi.mock('../rebate/infra/rebate-store.ts', () => ({
  readRebateOrder: store.readRebateOrder,
  casReasonSub: store.casReasonSub,
}));
vi.mock('../clawback/clawback-store.ts', () => ({
  computeRightsPending: store.computeRightsPending,
  casRightsPending: store.casRightsPending,
}));
vi.mock('../../orders/index.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../orders/index.ts')>()),
  resolveClawbackNoCommissionPending: store.resolvePending,
}));

const APP = 'app-unit';
const ORDER_ID = '00000000-0000-4000-8000-000000000001';
const ROW_ID = '00000000-0000-4000-8000-0000000000a1';
const NOW = new Date('2026-11-08T00:00:00.000Z');
const trx = {} as Transaction<DB>;

type Order = Selectable<DB['orders']>;

function orderOf(patch: Partial<Order> = {}): Order {
  return {
    app_id: APP,
    order_id: ORDER_ID,
    attr_at: new Date('2026-10-01T00:00:00.000Z'),
    platform: 'taobao',
    platform_status: 'RECEIVED',
    rebate_status: 'VOID',
    reason: 'PUNISH',
    reason_sub: 'FAKE_TRADE',
    reason_sub_manual: false,
    rights_pending: true,
    row_version: 3,
    ...patch,
  } as Order;
}

function storedRow(patch: Partial<OrderRightsRow> = {}): OrderRightsRow {
  return {
    id: ROW_ID,
    app_id: APP,
    order_id: ORDER_ID,
    source: 'IMPORT',
    type: 'PUNISH',
    status: 'PROCESSING',
    reason_sub: 'SHOP_TK',
    reason_sub_manual: true,
    row_version: 1,
    ...patch,
  } as OrderRightsRow;
}

function inputOf(before: Order, patch: Partial<RightsRecordInput> = {}): RightsRecordInput {
  return {
    before,
    order_id: before.order_id,
    source: 'API',
    type: 'PUNISH',
    status: 'SUCCEEDED',
    amount_fen: null,
    deduction_commission_fen: null,
    occurred_at: new Date('2026-10-02T00:00:00.000Z'),
    platform_rights_no: 'TB-UNIT-X',
    now: NOW,
    violation_type: '合成违规',
    ...patch,
  };
}

function portWith(audit: RightsSystemAudit | undefined, manualAppend = vi.fn()) {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  return createRightsCommandPort({
    clock: { now: () => NOW },
    logger,
    events: { publish: vi.fn() },
    clawback: { apply: vi.fn() } as unknown as ClawbackOrder,
    rebate: { apply: vi.fn() } as unknown as Pick<RebatePort, 'apply'>,
    ...(audit === undefined ? {} : { audit }),
    reasonSubMaps: () => null,
    manualAudit: () => ({ append: manualAppend }),
  });
}

beforeEach(() => {
  for (const fn of Object.values(store)) fn.mockReset();
  store.updateRightsResult.mockResolvedValue(true);
  store.casManualReasonSub.mockResolvedValue(true);
  store.casReasonSub.mockResolvedValue(true);
  store.computeRightsPending.mockResolvedValue(false);
  store.casRightsPending.mockResolvedValue(true);
  store.hasWaitingRights.mockResolvedValue(false);
});

it('[AC-B1-09za-UNIT#1] manualOnResolve：输入不带人工值、行上有人工值时，只有订单 reason_sub_manual=false 才用行上的值（fromRow）；订单已人工（含「无」）则不用', () => {
  const stored = storedRow();
  const input = { type: 'PUNISH' as const, manual_reason_sub: undefined };
  expect(manualOnResolve(stored, input, { reason_sub_manual: false })).toEqual({
    manual: { value: 'SHOP_TK' },
    writeRow: false,
    fromRow: true,
  });
  expect(manualOnResolve(stored, input, { reason_sub_manual: true })).toEqual({
    manual: undefined,
    writeRow: false,
    fromRow: false,
  });
  expect(
    manualOnResolve(storedRow({ reason_sub: null }), input, { reason_sub_manual: false }),
  ).toEqual({ manual: { value: null }, writeRow: false, fromRow: true });
});

it('[AC-B1-09za-UNIT#2] manualOnResolve：输入自带人工值时照旧以输入为准（不论订单是否已人工），行上已是同值则不回写；非 PUNISH 或行无人工值时无选择', () => {
  const incoming = { value: 'RISK_ORDER' as const, origin: { import_id: 'i', admin_id: 'a' } };
  expect(
    manualOnResolve(
      storedRow(),
      { type: 'PUNISH', manual_reason_sub: incoming },
      {
        reason_sub_manual: true,
      },
    ),
  ).toEqual({ manual: incoming, writeRow: true, fromRow: false });
  expect(
    manualOnResolve(
      storedRow({ reason_sub: 'RISK_ORDER' }),
      { type: 'PUNISH', manual_reason_sub: incoming },
      { reason_sub_manual: false },
    ),
  ).toEqual({ manual: incoming, writeRow: false, fromRow: false });
  expect(
    manualOnResolve(storedRow({ type: 'RIGHTS' }), { type: 'RIGHTS' }, { reason_sub_manual: false })
      .manual,
  ).toBeUndefined();
  expect(
    manualOnResolve(
      storedRow({ reason_sub: null, reason_sub_manual: false }),
      { type: 'PUNISH' },
      { reason_sub_manual: false },
    ).fromRow,
  ).toBe(false);
});

it('[AC-B1-09za-UNIT#3] manualOnResolve：行上的人工值不属于 PUNISH 子原因时抛错；订单已人工时不读它、不抛', () => {
  const broken = storedRow({ reason_sub: 'AFTER_SALE' });
  expect(() => manualOnResolve(broken, { type: 'PUNISH' }, { reason_sub_manual: false })).toThrow(
    TypeError,
  );
  expect(manualOnResolve(broken, { type: 'PUNISH' }, { reason_sub_manual: true }).manual).toBe(
    undefined,
  );
});

it('[AC-B1-09za-UNIT#4] manualOnEnded：older（已存行的旧人工值）只替换 reason_sub_manual=false 的 PUNISH 订单；非 older 照旧（人工对人工以最新为准，同值不写）', () => {
  const auto = { reason: 'PUNISH', reason_sub: 'FAKE_TRADE', reason_sub_manual: false };
  const byHand = { reason: 'PUNISH', reason_sub: 'MARKET_DISRUPT', reason_sub_manual: true };
  const none = { reason: 'PUNISH', reason_sub: null, reason_sub_manual: true };
  const refund = { reason: 'REFUND', reason_sub: 'IN_SALE', reason_sub_manual: false };
  const shop = { value: 'SHOP_TK' as const };
  expect(manualOnEnded(auto, undefined, shop, true).order).toBe(true);
  expect(manualOnEnded(byHand, undefined, shop, true).order).toBe(false);
  expect(manualOnEnded(none, undefined, shop, true).order).toBe(false);
  expect(manualOnEnded(refund, undefined, shop, true).order).toBe(false);
  expect(manualOnEnded(byHand, undefined, shop).order).toBe(true);
  expect(manualOnEnded({ ...byHand, reason_sub: 'SHOP_TK' }, undefined, shop).order).toBe(false);
  expect(manualOnEnded(auto, storedRow(), shop).row).toBe(false);
  expect(manualOnEnded(auto, storedRow({ reason_sub: 'RISK_ORDER' }), shop).row).toBe(true);
});

it('[AC-B1-09za-UNIT#5] record：VOID PUNISH 订单已人工改为 MARKET_DISRUPT，同步结案带 SHOP_TK 的已存「处理中」行：行原地结案、不写订单子原因、不写任何审计', async () => {
  const before = orderOf({ reason_sub: 'MARKET_DISRUPT', reason_sub_manual: true });
  store.findRights.mockResolvedValue(storedRow());
  store.readRebateOrder.mockResolvedValue(before);
  const audit = { appendAction: vi.fn() };
  const manualAppend = vi.fn();

  const result = await portWith(audit, manualAppend).record(trx, inputOf(before));

  expect(result).toEqual({ kind: 'applied' });
  expect(store.updateRightsResult).toHaveBeenCalledTimes(1);
  expect(store.updateRightsResult.mock.calls[0]?.[2]).not.toHaveProperty('manualReasonSub');
  expect(store.casManualReasonSub).not.toHaveBeenCalled();
  expect(store.casReasonSub).not.toHaveBeenCalled();
  expect(audit.appendAction).not.toHaveBeenCalled();
  expect(manualAppend).not.toHaveBeenCalled();
});

it('[AC-B1-09za-UNIT#6] record：VOID PUNISH 订单为自动 FAKE_TRADE，同步结案带 SHOP_TK 的已存行：订单写 SHOP_TK（人工），写一条 system:settlement 的 order_reason_sub_set（FAKE_TRADE → SHOP_TK，带 order_rights id）', async () => {
  const before = orderOf();
  store.findRights.mockResolvedValue(storedRow());
  store.readRebateOrder.mockResolvedValue(before);
  const audit = { appendAction: vi.fn() };
  const manualAppend = vi.fn();

  await portWith(audit, manualAppend).record(trx, inputOf(before));

  expect(store.casManualReasonSub).toHaveBeenCalledTimes(1);
  expect(store.casManualReasonSub.mock.calls[0]?.[2]).toBe('SHOP_TK');
  expect(manualAppend).not.toHaveBeenCalled();
  expect(audit.appendAction).toHaveBeenCalledTimes(1);
  expect(audit.appendAction.mock.calls[0]?.[1]).toEqual({
    appId: APP,
    actor: 'system:settlement',
    action: REASON_SUB_SET_AUDIT_ACTION,
    target: `orders:${ORDER_ID}`,
    before: {
      reason: 'PUNISH',
      source: REASON_SUB_SOURCE_STORED,
      order_rights_id: ROW_ID,
      reason_sub: 'FAKE_TRADE',
      reason_sub_manual: false,
    },
    after: {
      reason: 'PUNISH',
      source: REASON_SUB_SOURCE_STORED,
      order_rights_id: ROW_ID,
      reason_sub: 'SHOP_TK',
      reason_sub_manual: true,
    },
  });
});

it('[AC-B1-09za-UNIT#7] record：已存行的旧人工值要替换终态订单的自动值而没有审计端口时，在任何写入前抛错', async () => {
  const before = orderOf();
  store.findRights.mockResolvedValue(storedRow());
  store.readRebateOrder.mockResolvedValue(before);

  await expect(portWith(undefined).record(trx, inputOf(before))).rejects.toThrow(/audit port/);
  expect(store.updateRightsResult).not.toHaveBeenCalled();
  expect(store.casManualReasonSub).not.toHaveBeenCalled();
});

it('[AC-B1-09za-UNIT#8] record：D10-699 重开（API FAILED → SUCCEEDED）的行带人工值、订单已人工：只写重开审计，不写子原因、不写 order_reason_sub_set', async () => {
  const before = orderOf({ reason_sub: 'MARKET_DISRUPT', reason_sub_manual: true });
  store.findRights.mockResolvedValue(storedRow({ source: 'API', status: 'FAILED' }));
  store.readRebateOrder.mockResolvedValue(before);
  const audit = { appendAction: vi.fn() };

  await portWith(audit).record(trx, inputOf(before));

  expect(store.casManualReasonSub).not.toHaveBeenCalled();
  expect(audit.appendAction).toHaveBeenCalledTimes(1);
  expect(audit.appendAction.mock.calls[0]?.[1]).toMatchObject({
    action: 'order_rights_success_after_closed',
  });
});

it('[AC-B1-09za-UNIT#9] record：结案输入自带人工值（导入 origin）时照 D10-957 以输入为准，写导入审计（rights_import），不写 system 审计', async () => {
  const before = orderOf({ reason_sub: 'MARKET_DISRUPT', reason_sub_manual: true });
  store.findRights.mockResolvedValue(storedRow());
  store.readRebateOrder.mockResolvedValue(before);
  const audit = { appendAction: vi.fn() };
  const manualAppend = vi.fn();
  const input = inputOf(before, {
    source: 'IMPORT',
    manual_reason_sub: { value: 'RISK_ORDER', origin: { import_id: 'imp-1', admin_id: 'adm-1' } },
  });

  await portWith(audit, manualAppend).record(trx, input);

  expect(store.casManualReasonSub.mock.calls[0]?.[2]).toBe('RISK_ORDER');
  expect(audit.appendAction).not.toHaveBeenCalled();
  expect(manualAppend).toHaveBeenCalledTimes(1);
  expect(manualAppend.mock.calls[0]?.[0]).toMatchObject({
    actor: 'adm-1',
    action: REASON_SUB_SET_AUDIT_ACTION,
    after: { source: 'rights_import', import_id: 'imp-1', reason_sub: 'RISK_ORDER' },
  });
});

const UNPRICED = 'rights_success_without_deduction_after_closed';
const KEPT = 'rights_failed_by_other_source_kept_waiting';
const NOT_TAKEN = 'rights_success_on_closed_record_of_other_source';
const FAILED_NOTE = 'rights failed, closed without a clawback';
const SUCCEEDED_NOTE = 'rights succeeded, closed without a further clawback';

/** A RIGHTS record of the API, moved from PROCESSING to WAIT_COMMISSION with its deduction kept. */
function waitingRow(patch: Partial<OrderRightsRow> = {}): OrderRightsRow {
  return storedRow({
    source: 'API',
    type: 'RIGHTS',
    status: 'WAIT_COMMISSION',
    deduction_commission_fen: 400n,
    reason_sub: null,
    reason_sub_manual: false,
    row_version: 2,
    ...patch,
  });
}

/** record() on that stored row; the input is a success of the API without a deduction by default. */
function setup(rebateStatus: string, stored: OrderRightsRow, patch: Partial<Order> = {}) {
  const before = orderOf({
    sub_order_id: 'sub-unit-1',
    platform_status: 'SETTLED',
    rebate_status: rebateStatus,
    reason: null,
    reason_sub: null,
    refunded_quantity: 0,
    refunded_quantity_at_credit: 0,
    refunded_quantity_r9_baseline: null,
    ...patch,
  });
  store.findRights.mockResolvedValue(stored);
  store.readRebateOrder.mockResolvedValue(before);
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const clawback = vi.fn();
  const appendAction = vi.fn();
  const port = createRightsCommandPort({
    clock: { now: () => NOW },
    logger,
    events: { publish: vi.fn() },
    clawback: { apply: clawback } as unknown as ClawbackOrder,
    rebate: { apply: vi.fn() } as unknown as Pick<RebatePort, 'apply'>,
    audit: { appendAction },
    reasonSubMaps: () => null,
  });
  const record = (input: Partial<RightsRecordInput>) =>
    port.record(trx, inputOf(before, { type: 'RIGHTS', violation_type: undefined, ...input }));
  const alerts = () => logger.warn.mock.calls.map(([line]) => (line as { alert: string }).alert);
  return { record, clawback, appendAction, alerts };
}

/** The status and deduction written on the record; undefined when nothing was written. */
function written() {
  const result = store.updateRightsResult.mock.calls[0]?.[2] as
    { status: string; deductionFen: bigint | null } | undefined;
  return result && { status: result.status, deductionFen: result.deductionFen };
}

const notes = () => store.resolvePending.mock.calls.map(([, target]) => target.note as string);

it.each([null, 0n, 400n])(
  '[AC-B2-04zzt-U#1] CLAWED_BACK 订单上等着的记录报成功（应扣佣金 %s）：记为 SUCCEEDED，不进扣回，待处理以成功的说明关闭',
  async (fen) => {
    const t = setup('CLAWED_BACK', waitingRow());
    expect(await t.record({ deduction_commission_fen: fen })).toEqual({ kind: 'applied' });
    expect(written()).toEqual({ status: 'SUCCEEDED', deductionFen: fen });
    expect(t.clawback).not.toHaveBeenCalled();
    expect(notes()).toEqual([SUCCEEDED_NOTE]);
  },
);

it('[AC-B2-04zzt-U#2] CLAWED_BACK 订单上等着的记录报失败：关闭为 FAILED，待处理以失败的说明关闭', async () => {
  const t = setup('CLAWED_BACK', waitingRow());
  expect(await t.record({ status: 'FAILED', deduction_commission_fen: 400n })).toEqual({
    kind: 'applied',
  });
  expect(written()).toEqual({ status: 'FAILED', deductionFen: 400n });
  expect(notes()).toEqual([FAILED_NOTE]);
});

it('[AC-B2-04zzt-U#3] CLAWED_BACK 订单上等着的记录报成功，但还有别的维权在等：待处理不关', async () => {
  store.hasWaitingRights.mockResolvedValue(true);
  const t = setup('CLAWED_BACK', waitingRow());
  expect(await t.record({})).toEqual({ kind: 'applied' });
  expect(store.resolvePending).not.toHaveBeenCalled();
});

it.each([
  ['成功', 'SUCCEEDED', [SUCCEEDED_NOTE]],
  ['失败', 'FAILED', []],
] as const)(
  '[AC-B2-04zzt-U#4] CLAWED_BACK 订单上还有未处置的新增退件、等着的记录报%s：成功时待处理照常关闭，失败时不关',
  async (_, status, expected) => {
    const t = setup('CLAWED_BACK', waitingRow(), {
      refunded_quantity: 2,
      refunded_quantity_r9_baseline: 1,
    });
    expect(await t.record({ status })).toEqual({ kind: 'applied' });
    expect(notes()).toEqual(expected);
  },
);

it('[AC-B2-04zzt-U#5] CREDITED 订单上没给过结果的记录报成功：没给应扣佣金 → 应扣佣金改为空、继续等，待处理不关；给了应扣佣金 → 交给扣回，只有金额不变时才由这里关待处理', async () => {
  const none = setup('CREDITED', waitingRow());
  none.clawback.mockResolvedValue({ outcome: 'wait_commission' });
  expect(await none.record({})).toEqual({ kind: 'applied' });
  expect(written()).toEqual({ status: 'WAIT_COMMISSION', deductionFen: null });
  expect(none.clawback.mock.calls[0]?.[1]).toMatchObject({ rightsDeductFen: null });

  const clawed = setup('CREDITED', waitingRow());
  clawed.clawback.mockResolvedValue({ outcome: 'clawed_back' });
  expect(await clawed.record({ deduction_commission_fen: 400n })).toEqual({ kind: 'applied' });
  expect(clawed.clawback.mock.calls[0]?.[1]).toMatchObject({ rightsDeductFen: 400n });
  expect(store.resolvePending).not.toHaveBeenCalled();

  const same = setup('CREDITED', waitingRow({ deduction_commission_fen: 0n }));
  same.clawback.mockResolvedValue({ outcome: 'no_change' });
  expect(await same.record({ deduction_commission_fen: 0n })).toEqual({ kind: 'applied' });
  expect(notes()).toEqual([SUCCEEDED_NOTE]);
});

it('[AC-B2-04zzt-U#6] 等着的记录报失败：应扣佣金 0 也算没给过结果，照常关闭；应扣佣金为空按已报过成功，duplicate', async () => {
  const zero = setup('CREDITED', waitingRow({ deduction_commission_fen: 0n }));
  expect(await zero.record({ status: 'FAILED' })).toEqual({ kind: 'applied' });
  expect(notes()).toEqual([FAILED_NOTE]);
  store.updateRightsResult.mockClear();
  const reported = setup('CREDITED', waitingRow({ deduction_commission_fen: null }));
  expect(await reported.record({ status: 'FAILED' })).toEqual({ kind: 'duplicate' });
  expect(written()).toBeUndefined();
  expect(reported.alerts()).toEqual([]);
});

it.each(['ADMIN', 'IMPORT'])(
  '[AC-B2-04zzt-U#7] 接口报失败而等着的记录是 %s 来源：duplicate、不写、只告警一次；导入报失败照常关闭',
  async (source) => {
    const t = setup('CREDITED', waitingRow({ source }));
    expect(await t.record({ status: 'FAILED' })).toEqual({ kind: 'duplicate' });
    expect(await t.record({ status: 'FAILED' })).toEqual({ kind: 'duplicate' });
    expect(written()).toBeUndefined();
    expect(store.resolvePending).not.toHaveBeenCalled();
    expect(t.alerts()).toEqual([KEPT]);
    expect(await t.record({ status: 'FAILED', source: 'IMPORT' })).toEqual({ kind: 'applied' });
    expect(notes()).toEqual([FAILED_NOTE]);
  },
);

it('[AC-B2-04zzt-U#8] CREDITED 订单上接口来源、已 FAILED 的记录，接口又报成功但没给应扣佣金：duplicate、不写、不审计，只告警一次', async () => {
  const t = setup('CREDITED', waitingRow({ status: 'FAILED' }));
  expect(await t.record({})).toEqual({ kind: 'duplicate' });
  expect(await t.record({})).toEqual({ kind: 'duplicate' });
  expect(written()).toBeUndefined();
  expect(t.appendAction).not.toHaveBeenCalled();
  expect(t.alerts()).toEqual([UNPRICED]);
});

it('[AC-B2-04zzt-U#9] CLAWED_BACK 订单上的同一情形：照常重开为 SUCCEEDED 并写审计，不进扣回', async () => {
  const t = setup('CLAWED_BACK', waitingRow({ status: 'FAILED' }));
  expect(await t.record({})).toEqual({ kind: 'applied' });
  expect(written()).toEqual({ status: 'SUCCEEDED', deductionFen: null });
  expect(t.appendAction).toHaveBeenCalledTimes(1);
  expect(t.clawback).not.toHaveBeenCalled();
  expect(t.alerts()).not.toContain(UNPRICED);
});

it.each(['ADMIN', 'IMPORT'])(
  '[AC-B2-04zzt-U#10] %s 来源、已 FAILED 的记录，接口报成功（有没有应扣佣金都一样）：duplicate、不写，只告警一次；导入再报成功不告警',
  async (source) => {
    const t = setup('CREDITED', waitingRow({ status: 'FAILED', source }));
    expect(await t.record({ source: 'IMPORT' })).toEqual({ kind: 'duplicate' });
    expect(t.alerts()).toEqual([]);
    expect(await t.record({})).toEqual({ kind: 'duplicate' });
    expect(await t.record({ deduction_commission_fen: 400n })).toEqual({ kind: 'duplicate' });
    expect(written()).toBeUndefined();
    expect(t.alerts()).toEqual([NOT_TAKEN]);
  },
);

it('[AC-B2-04zzt-U#11] 对照：给了应扣佣金的成功、没有应扣佣金一说的处罚照常把 FAILED 改为 SUCCEEDED（写审计）', async () => {
  const priced = setup('CREDITED', waitingRow({ status: 'FAILED' }));
  priced.clawback.mockResolvedValue({ outcome: 'clawed_back' });
  expect(await priced.record({ deduction_commission_fen: 400n })).toEqual({ kind: 'applied' });
  expect(priced.appendAction).toHaveBeenCalledTimes(1);

  const punish = setup('CREDITED', waitingRow({ status: 'FAILED', type: 'PUNISH' }));
  punish.clawback.mockResolvedValue({ outcome: 'clawed_back' });
  expect(await punish.record({ type: 'PUNISH' })).toEqual({ kind: 'applied' });
  expect(punish.appendAction).toHaveBeenCalledTimes(1);

  expect([priced, punish].flatMap((t) => t.alerts())).not.toContain(UNPRICED);
});

it('[AC-B2-04zzt-U#12] CLAWED_BACK 订单上已报过成功（应扣佣金为空）、还在等的记录再报失败：duplicate，记录、待处理、rights_pending 与金额一列不写，也不告警', async () => {
  const reported = waitingRow({ deduction_commission_fen: null });
  const t = setup('CLAWED_BACK', reported, { rights_pending: true });
  expect(await t.record({ status: 'FAILED', deduction_commission_fen: 0n })).toEqual({
    kind: 'duplicate',
  });
  expect(written()).toBeUndefined();
  expect(store.resolvePending).not.toHaveBeenCalled();
  expect(store.casRightsPending).not.toHaveBeenCalled();
  expect(t.clawback).not.toHaveBeenCalled();
  expect(t.appendAction).not.toHaveBeenCalled();
  expect(t.alerts()).toEqual([]);
});

it.each([
  ['CREDITED', 'ADMIN'],
  ['CREDITED', 'IMPORT'],
  ['CLAWED_BACK', 'ADMIN'],
  ['CLAWED_BACK', 'IMPORT'],
])(
  '[AC-B2-04zzt-U#27] %s 订单上 %s 来源、应扣佣金为空、还在等的记录：接口连报两次失败，都是 duplicate、什么都不写，只告警一次；导入再报失败仍是 duplicate，不另告警',
  async (rebateStatus, source) => {
    const stored = waitingRow({ source, deduction_commission_fen: null });
    const t = setup(rebateStatus, stored, { rights_pending: true });
    expect(await t.record({ status: 'FAILED' })).toEqual({ kind: 'duplicate' });
    expect(await t.record({ status: 'FAILED', deduction_commission_fen: 0n })).toEqual({
      kind: 'duplicate',
    });
    expect(t.alerts()).toEqual([KEPT]);
    expect(await t.record({ status: 'FAILED', source: 'IMPORT' })).toEqual({ kind: 'duplicate' });
    expect(t.alerts()).toEqual([KEPT]);
    expect(written()).toBeUndefined();
    expect(store.resolvePending).not.toHaveBeenCalled();
    expect(store.casRightsPending).not.toHaveBeenCalled();
    expect(t.clawback).not.toHaveBeenCalled();
    expect(t.appendAction).not.toHaveBeenCalled();
  },
);

it.each(['CREDITED', 'CLAWED_BACK'])(
  '[AC-B2-04zzt-U#28] 对照：%s 订单上接口来源、应扣佣金为空、还在等的记录，接口报失败：duplicate、不写、不告警',
  async (rebateStatus) => {
    const t = setup(rebateStatus, waitingRow({ deduction_commission_fen: null }), {
      rights_pending: true,
    });
    expect(await t.record({ status: 'FAILED' })).toEqual({ kind: 'duplicate' });
    expect(written()).toBeUndefined();
    expect(t.alerts()).toEqual([]);
  },
);

type Row = Record<string, unknown>;

const same = (a: unknown, b: unknown) =>
  a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b;

/** One condition of a compiled WHERE on a stored row; any other form throws. */
function holds(row: Row, condition: string, value: (token: string) => unknown): boolean {
  const match = /^"(\w+)" (=|<|is not|is|in) (.+)$/u.exec(condition);
  const [column, operator, operand] = [match?.[1] ?? '', match?.[2], match?.[3] ?? ''];
  const stored = row[column] ?? null;
  if (operator === '=') return stored !== null && same(stored, value(operand));
  if (operator === '<') return (stored as Date).getTime() < (value(operand) as Date).getTime();
  if (operator === 'in') {
    return operand
      .slice(1, -1)
      .split(', ')
      .some((token) => same(stored, value(token)));
  }
  if (operand === 'null' && operator !== undefined)
    return (stored === null) === (operator === 'is');
  throw new Error(`unexpected condition: ${condition}`);
}

/** Runs one compiled statement of the stores on the rows in memory; any other form throws. */
function run(
  tables: Readonly<Record<string, Row[]>>,
  sql: string,
  parameters: readonly unknown[],
): { rows: Row[]; affected: bigint } {
  const value = (token: string) => {
    const index = /^\$(\d+)$/u.exec(token)?.[1];
    if (index === undefined) throw new Error(`unexpected operand: ${token}`);
    return parameters[Number(index) - 1];
  };
  const table = tables[/"app"\."(\w+)"/u.exec(sql)?.[1] ?? ''];
  if (table === undefined) throw new Error(`unexpected table: ${sql}`);
  const insert = /^insert into \S+ \((.+?)\) values \((.+?)\)/u.exec(sql);
  if (insert !== null) {
    const values = (insert[2] ?? '').split(', ').map(value);
    const columns = (insert[1] ?? '').split(', ').map((name) => name.slice(1, -1));
    const given = Object.fromEntries(columns.map((c, i) => [c, values[i]]));
    const row = { row_version: 1, answered_at: null, ...given };
    table.push(row);
    return { rows: [row], affected: 1n };
  }
  const where = / where (.+?)(?: order by .+| limit .+| for update)?$/u.exec(sql)?.[1] ?? '';
  const hit = table.filter((row) => where.split(' and ').every((c) => holds(row, c, value)));
  const set = /^update \S+ set (.+?) where /u.exec(sql)?.[1];
  if (set === undefined) {
    if (sql.includes('order by "seq" desc')) hit.sort((a, b) => Number(b.seq) - Number(a.seq));
    return { rows: hit, affected: 0n };
  }
  for (const row of hit) {
    for (const part of set.split(', ')) {
      const [column = '', expression = ''] = part.replaceAll('"', '').split(' = ');
      const added = expression.startsWith(`${column} + `);
      const operand = value(added ? expression.slice(column.length + 3) : expression);
      row[column] = added ? Number(row[column]) + Number(operand) : operand;
    }
  }
  return { rows: [], affected: BigInt(hit.length) };
}

/**
 * One order with its settlement and rights records in memory. The stores' real statements run on
 * them, so what a statement selects or leaves alone is part of the test.
 */
async function memory(
  patch: Partial<Order>,
  records: { readonly settlements?: Row[]; readonly rights?: Row[] } = {},
) {
  const order = orderOf({
    sub_order_id: 'sub-unit-1',
    platform_status: 'SETTLED',
    rebate_status: 'WAITING',
    reason: null,
    reason_sub: null,
    est_commission_fen: 1000n,
    settle_commission_fen: null,
    rights_pending: false,
    ...patch,
  });
  const rights = records.rights ?? [];
  const owned = { app_id: APP, order_id: ORDER_ID };
  const tables = {
    orders: [order as Row],
    order_rights: rights,
    order_settlements: (records.settlements ?? []).map((row) => ({ ...owned, ...row })),
  };
  class MemoryDriver extends DummyDriver {
    override acquireConnection(): Promise<DatabaseConnection> {
      return Promise.resolve({
        executeQuery<R>(query: {
          sql: string;
          parameters: readonly unknown[];
        }): Promise<QueryResult<R>> {
          const { rows, affected } = run(tables, query.sql, query.parameters);
          return Promise.resolve({
            rows: rows.map((row) => ({ ...row })) as R[],
            numAffectedRows: affected,
          });
        },
        streamQuery() {
          throw new Error('not used');
        },
      });
    }
  }
  const db = new Kysely<DB>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new MemoryDriver(),
      createIntrospector: (kysely) => new PostgresIntrospector(kysely),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  const real = {
    ...(await vi.importActual<typeof import('./rights-store.ts')>('./rights-store.ts')),
    ...(await vi.importActual<typeof import('../rebate/infra/rebate-store.ts')>(
      '../rebate/infra/rebate-store.ts',
    )),
    ...(await vi.importActual<typeof import('../clawback/clawback-store.ts')>(
      '../clawback/clawback-store.ts',
    )),
  };
  store.findRights.mockImplementation(real.findRights);
  store.insertRights.mockImplementation(real.insertRights);
  store.updateRightsResult.mockImplementation(real.updateRightsResult);
  store.readOpenDeductionTotal.mockImplementation(real.readOpenDeductionTotal);
  store.hasWaitingRights.mockImplementation(real.hasWaitingRights);
  store.readRebateOrder.mockImplementation(real.readRebateOrder);
  store.computeRightsPending.mockImplementation(real.computeRightsPending);
  store.casRightsPending.mockImplementation(real.casRightsPending);

  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const rebate = vi.fn();
  const port = createRightsCommandPort({
    clock: { now: () => NOW },
    logger,
    events: { publish: vi.fn() },
    clawback: { apply: vi.fn() } as unknown as ClawbackOrder,
    rebate: { apply: rebate } as unknown as Pick<RebatePort, 'apply'>,
    reasonSubMaps: () => null,
  });
  const inTrx = <T>(work: (trx: Transaction<DB>) => Promise<T>) => db.transaction().execute(work);
  const record = (input: Partial<RightsRecordInput>) =>
    inTrx((tx) =>
      port.record(
        tx,
        inputOf({ ...order }, { type: 'RIGHTS', violation_type: undefined, ...input }),
      ),
    );
  /** The effective commission each deduction left (R7), in order. */
  const applied = () =>
    rebate.mock.calls.map(([, change, event]) => {
      const c = change as { estAfter: bigint | null; settleCommissionFen: bigint | null };
      return [event as string, c.settleCommissionFen ?? c.estAfter];
    });
  return { order, rights, record, applied, inTrx, logger };
}

const LATER = new Date('2026-11-09T00:00:00.000Z');

/** The order sync that carried a new settlement record of 600, through the rebate port. */
async function settledAt600(m: Awaited<ReturnType<typeof memory>>): Promise<void> {
  const port = createRebatePort({
    clock: { now: () => LATER },
    logger: m.logger,
    events: { publish: vi.fn() },
    config: { get: () => Promise.resolve(null) },
    estimates: {
      bases: () => Promise.resolve({ before: 600n, after: 600n }),
      refresh: () => Promise.resolve(),
    },
    audit: { append: () => Promise.resolve() },
    reasonSubMaps: () => null,
  } satisfies RebateDependencies);
  const change: OrderUpdateChange = {
    app_id: APP,
    order_id: ORDER_ID,
    attr_at: m.order.attr_at,
    from_status: 'SETTLED',
    to_status: 'SETTLED',
    rule: null,
    received_at: null,
    est_before: 1000n,
    est_after: 1000n,
    settle_commission_fen: 600n,
    attributed_now: false,
  };
  await m.inTrx((tx) =>
    port.onUpdated(tx, change, { event: null, raw_status: 'SETTLED' } as unknown as Parameters<
      typeof port.onUpdated
    >[2]),
  );
}

it('[AC-B2-04zzt-U#17] 维权失败关闭后来了新的结算记录：记录一字不变仍是 FAILED，rights_pending 仍为 false；同一次同步只关掉另一条在等的维权', async () => {
  const m = await memory(
    { settle_commission_fen: 600n, rights_pending: true },
    { settlements: [{ seq: 1, source: 'API', created_at: LATER, settled_at: LATER }] },
  );
  const refund = { deduction_commission_fen: 400n };
  await m.record({ ...refund, status: 'PROCESSING' });
  expect(await m.record({ ...refund, status: 'FAILED' })).toEqual({ kind: 'applied' });
  expect(m.order.rights_pending).toBe(false);
  const failed = { ...m.rights[0] };
  expect(failed).toMatchObject({ status: 'FAILED', answered_at: null });

  await settledAt600(m);
  expect(m.rights).toEqual([failed]);
  expect(m.order.rights_pending).toBe(false);

  await m.record({ platform_rights_no: 'TB-UNIT-Y' });
  expect(m.order.rights_pending).toBe(true);
  await settledAt600(m);
  expect(m.rights).toEqual([failed, expect.objectContaining({ status: 'SUCCEEDED' })]);
  expect(m.order.rights_pending).toBe(false);

  // After credit the clawback closes the waiting records with this statement instead.
  await m.inTrx((tx) => closeWaitingRights(tx, APP, ORDER_ID, null, LATER));
  expect(m.rights[0]).toEqual(failed);
});

it.each(['UNATTRIBUTED', 'ESTIMATED', 'WAITING'])(
  '[AC-B2-04zzt-U#20] %s 订单上已报过成功（应扣佣金为空）、还在等的记录再报失败：duplicate，记录与 rights_pending 不变，继续挡住入账',
  async (rebateStatus) => {
    const reported = waitingRow({
      platform_rights_no: 'TB-UNIT-X',
      deduction_commission_fen: null,
    });
    const m = await memory(
      { rebate_status: rebateStatus, rights_pending: true },
      { rights: [{ ...reported }] },
    );
    expect(await m.record({ status: 'FAILED', deduction_commission_fen: 0n })).toEqual({
      kind: 'duplicate',
    });
    expect(m.rights).toEqual([reported]);
    expect(m.order).toMatchObject({ rights_pending: true, row_version: 3 });
    expect(m.applied()).toEqual([]);
    expect(store.resolvePending).not.toHaveBeenCalled();
    expect(m.logger.warn).not.toHaveBeenCalled();
  },
);

it.each(['UNATTRIBUTED', 'ESTIMATED', 'WAITING'])(
  '[AC-B2-04zzt-U#26] %s 订单上带应扣佣金、还在等的记录收到没给应扣佣金的成功：duplicate，记录与订单一列不写',
  async (rebateStatus) => {
    const waiting = waitingRow({
      platform_rights_no: 'TB-UNIT-X',
      deduction_commission_fen: 200n,
    });
    const m = await memory(
      { rebate_status: rebateStatus, rights_pending: true },
      { rights: [{ ...waiting }] },
    );
    expect(await m.record({ status: 'SUCCEEDED', deduction_commission_fen: null })).toEqual({
      kind: 'duplicate',
    });
    expect(m.rights).toEqual([waiting]);
    expect(m.order).toMatchObject({ rights_pending: true, row_version: 3 });
    expect(m.applied()).toEqual([]);
    expect(store.resolvePending).not.toHaveBeenCalled();
  },
);
