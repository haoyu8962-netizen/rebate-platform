// Unit tests of punish.window with punishment rows the adapter refused (BR-FUND-02: a signal outside
// the mapping goes to the pending table with an alert, never a punishment), and of the count a
// refused row gets when its record's detail is full (both windows). Rule tests:
// test/spec/orders/taobao-rights-sync/punish-row-pending.int.test.ts.
import { expect, it, vi } from 'vitest';
import { FixedClock, type ReceivedJob } from '../../platform/index.ts';
import type { RejectedPunishRow, UnionPunish } from '../../union/index.ts';
import type { RightsRowPendingPort } from '../application/rights-row-pending.ts';
import type { RightsSyncWriteResult } from '../application/rights-sync.ts';
import {
  handlePunishWindow,
  handleRightsWindow,
  type RightsSyncHandlerDeps,
} from './rights-sync.ts';

const NOW = '2026-11-06T04:00:00.000Z';
const ACCOUNT = '20000000-0000-4000-8000-0000000000b1';

function job(kind: 'punish' | 'rights'): ReceivedJob {
  return {
    id: `unit-${kind}`,
    queue: 'order-sync',
    name: `${kind}.window`,
    payload: {
      app_id: 'unit',
      platform: 'taobao',
      union_account_id: ACCOUNT,
      query_kind: kind,
      scene: '-',
      window_start: '2026-11-06T01:00:00.000Z',
      window_end: NOW,
    },
    attempt: 1,
  };
}

const punishment: UnionPunish = {
  order_id: '3900000000000009201',
  punishment_id: '3900000000000009201:202610',
  deduction_fen: null,
  punish_status: '0',
  violation_type: '1',
  settle_month: '202610',
};

function refused(orderId: string | null): RejectedPunishRow {
  return {
    order_id: orderId,
    raw_payload_id: '72',
    detail: 'unit_punish_row_skipped field=settle_month',
    row_hash: 'cd'.repeat(16),
  };
}

function harness(options: {
  readonly record?: RightsRowPendingPort['record'];
  readonly rejected?: readonly RejectedPunishRow[];
}) {
  const rejected = options.rejected ?? [refused('3900000000000009202'), refused(null)];
  const page = { items: [punishment], nextCursor: null, rejected };
  const listPunishments = vi.fn(async () => page);
  const listRefunds = vi.fn(async () => ({ ...page, items: [] }));
  const write = vi.fn(async (): Promise<RightsSyncWriteResult> => ({ kind: 'applied' }));
  const advance = vi.fn(async () => true);
  const pending = vi.fn(async () => undefined);
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const port = options.record === undefined ? undefined : { record: options.record };
  const deps: RightsSyncHandlerDeps = {
    clock: new FixedClock(NOW),
    access: {
      listEnabledAccounts: vi.fn(async () => []),
      siteAuthAvailable: vi.fn(async () => true),
      offlineCircuitOpen: vi.fn(async () => false),
    },
    cursors: { advance },
    registry: { get: vi.fn(() => ({ listPunishments, listRefunds })) },
    writer: { write },
    logger,
    pending: { record: pending },
    ...(port === undefined ? {} : { rejectedRows: port, rejectedPunishRows: port }),
  };
  return { deps, listPunishments, write, advance, pending, logger };
}

async function outcome(run: Promise<void>): Promise<string> {
  return run.then(
    () => 'resolved',
    (error: unknown) => (error as Error).message,
  );
}

function lines(fn: { mock: { calls: unknown[][] } }, msg: string) {
  return fn.mock.calls.filter((call) => call[1] === msg).map((call) => call[0]);
}

it('[AC-B1-08zzm-UNIT#8] 违规窗：坏行读得出单号的逐条交违规坏行端口（同步时刻），读不出的只计数；正常行照写，不进状态待处理', async () => {
  const record = vi.fn<RightsRowPendingPort['record']>(async () => 'pending');
  const h = harness({ record });
  expect(await outcome(handlePunishWindow(job('punish'), h.deps))).toBe('resolved');
  expect(h.listPunishments.mock.calls[0]).toEqual([
    expect.anything(),
    expect.objectContaining({ rowErrors: 'collect' }),
    expect.anything(),
  ]);
  expect(record.mock.calls).toEqual([
    [
      {
        app_id: 'unit',
        platform: 'taobao',
        sub_order_id: '3900000000000009202',
        raw_payload_id: '72',
        detail: 'unit_punish_row_skipped field=settle_month',
        row_hash: 'cd'.repeat(16),
        detected_at: new Date(NOW),
      },
    ],
  ]);
  expect(h.write).toHaveBeenCalledTimes(1);
  expect(h.pending).not.toHaveBeenCalled();
  expect(lines(h.logger.info, 'order_punish_sync_window_done')).toEqual([
    expect.objectContaining({
      applied: 1,
      rejected: 2,
      rejected_pending: 1,
      rejected_unreadable: 1,
    }),
  ]);
  expect(h.logger.warn).not.toHaveBeenCalled();
});

it('[AC-B1-08zzm-UNIT#9] 违规窗：坏行待处理写入失败，原错误外抛、不打完成日志；没接违规坏行端口而有坏行：窗口失败', async () => {
  const failing = harness({
    record: async () => {
      throw new Error('synthetic punish row failure');
    },
  });
  expect(await outcome(handlePunishWindow(job('punish'), failing.deps))).toBe(
    'synthetic punish row failure',
  );
  expect(lines(failing.logger.info, 'order_punish_sync_window_done')).toEqual([]);

  const bare = harness({});
  expect(await outcome(handlePunishWindow(job('punish'), bare.deps))).toBe(
    'order_punish_rejected_unwired',
  );
  expect(lines(bare.logger.info, 'order_punish_sync_window_done')).toEqual([]);

  const clean = harness({ rejected: [] });
  expect(await outcome(handlePunishWindow(job('punish'), clean.deps))).toBe('resolved');
  expect(lines(clean.logger.info, 'order_punish_sync_window_done')[0]).not.toHaveProperty(
    'rejected',
  );
});

it.each([
  ['rights', 'order_rights_sync_window'],
  ['punish', 'order_punish_sync_window'],
] as const)(
  '[AC-B1-08zzm-UNIT#10] %s 窗：说明已满、标记没追加的坏行单独计数并告警，不算进已追加的数',
  async (kind, event) => {
    const outcomes = ['full', 'pending'] as const;
    let next = 0;
    const record = vi.fn<RightsRowPendingPort['record']>(async () => outcomes[next++]!);
    const h = harness({
      record,
      rejected: [refused('3900000000000009401'), refused('3900000000000009402')],
    });
    const run = kind === 'rights' ? handleRightsWindow : handlePunishWindow;
    expect(await outcome(run(job(kind), h.deps))).toBe('resolved');
    expect(lines(h.logger.info, `${event}_done`)).toEqual([
      expect.objectContaining({ rejected: 2, rejected_pending: 1, rejected_full: 1 }),
    ]);
    expect(lines(h.logger.warn, `${event}_rejected_detail_full`)).toEqual([
      expect.objectContaining({ platform: 'taobao', rejected_full: 1 }),
    ]);
    const printed = JSON.stringify(h.logger.warn.mock.calls);
    expect(printed).not.toContain('3900000000000009401');
  },
);
