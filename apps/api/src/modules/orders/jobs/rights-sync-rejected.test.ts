// Unit tests of rights.window with refund rows the adapter refused (BR-CALC-26): each goes to the
// pending port before the cursor moves; a row that could not be kept keeps the cursor where it is.
import { expect, it, vi } from 'vitest';
import { FixedClock, type ReceivedJob } from '../../platform/index.ts';
import type { RightsRowPendingPort } from '../application/rights-row-pending.ts';
import type { RightsSyncWriteResult } from '../application/rights-sync.ts';
import { handleRightsWindow, type RightsSyncHandlerDeps } from './rights-sync.ts';

const NOW = '2026-11-06T04:00:00.000Z';
const ACCOUNT = '20000000-0000-4000-8000-0000000000b1';

const job: ReceivedJob = {
  id: 'unit-rights',
  queue: 'order-sync',
  name: 'rights.window',
  payload: {
    app_id: 'unit',
    platform: 'taobao',
    union_account_id: ACCOUNT,
    query_kind: 'rights',
    scene: '-',
    window_start: '2026-11-06T01:00:00.000Z',
    window_end: NOW,
  },
  attempt: 1,
};

const refund = {
  order_id: '3900000000000006009',
  refund_id: '3300000000000006009',
  refund_fen: 400n,
  base_refund_fen: 400n,
  subsidy_refund_fen: 0n,
  show_return_fen: null,
  refund_status: '12',
  rights_status: 'SUCCEEDED' as const,
  refund_created_at: null,
  refund_finished_at: null,
  modified_at: null,
  earning_at: null,
};

function rejected(orderId: string | null) {
  return {
    order_id: orderId,
    raw_payload_id: '71',
    detail: 'unit_row_skipped field=unit_field',
    row_hash: 'ab'.repeat(16),
  };
}

function harness(record?: RightsRowPendingPort['record']) {
  const listRefunds = vi.fn(async () => ({
    items: [refund],
    nextCursor: null,
    rejected: [rejected('3900000000000006001'), rejected(null)],
  }));
  const write = vi.fn(async (): Promise<RightsSyncWriteResult> => ({ kind: 'applied' }));
  const advance = vi.fn(async () => true);
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const deps: RightsSyncHandlerDeps = {
    clock: new FixedClock(NOW),
    access: {
      listEnabledAccounts: vi.fn(async () => []),
      siteAuthAvailable: vi.fn(async () => true),
      offlineCircuitOpen: vi.fn(async () => false),
    },
    cursors: { advance },
    registry: { get: vi.fn(() => ({ listRefunds })) },
    writer: { write },
    logger,
    ...(record === undefined ? {} : { rejectedRows: { record } }),
  };
  return { deps, listRefunds, write, advance, logger };
}

async function outcome(run: Promise<void>): Promise<string> {
  return run.then(
    () => 'resolved',
    (error: unknown) => (error as Error).message,
  );
}

it('[AC-B1-08zzm-UNIT#5] 坏行读得出单号的逐条交待处理端口，读不出的只计数；正常行照写，水位推进一次', async () => {
  const record = vi.fn<RightsRowPendingPort['record']>(async () => 'pending');
  const h = harness(record);
  expect(await outcome(handleRightsWindow(job, h.deps))).toBe('resolved');
  expect(h.listRefunds.mock.calls[0]).toEqual([
    expect.anything(),
    expect.objectContaining({ rowErrors: 'collect' }),
    expect.anything(),
  ]);
  expect(record.mock.calls).toEqual([
    [
      {
        app_id: 'unit',
        platform: 'taobao',
        sub_order_id: '3900000000000006001',
        raw_payload_id: '71',
        detail: 'unit_row_skipped field=unit_field',
        row_hash: 'ab'.repeat(16),
        detected_at: new Date(NOW),
      },
    ],
  ]);
  expect(h.write).toHaveBeenCalledTimes(1);
  expect(h.advance).toHaveBeenCalledTimes(1);
  expect(h.logger.info).toHaveBeenCalledWith(
    expect.objectContaining({ count: 1, rejected: 2, rejected_pending: 1 }),
    'order_rights_sync_window_done',
  );
});

it('[AC-B1-08zzm-UNIT#6] 待处理写入失败：原错误外抛，水位不动，不打完成日志', async () => {
  const h = harness(async () => {
    throw new Error('synthetic write failure');
  });
  expect(await outcome(handleRightsWindow(job, h.deps))).toBe('synthetic write failure');
  expect(h.advance).not.toHaveBeenCalled();
  expect(h.logger.info).not.toHaveBeenCalled();
});

it('[AC-B1-08zzm-UNIT#7] 没接待处理端口而有坏行：窗口失败、水位不动，不把行丢掉', async () => {
  const h = harness();
  expect(await outcome(handleRightsWindow(job, h.deps))).toBe('order_rights_rejected_unwired');
  expect(h.advance).not.toHaveBeenCalled();
});
