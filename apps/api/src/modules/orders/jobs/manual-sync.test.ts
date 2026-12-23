// B1-09i: the manual sync handler's breaker check and its per-job write-back (its row sync_seq).
import { expect, it, vi } from 'vitest';
import { FixedClock, type ReceivedJob } from '../../platform/index.ts';
import { UnionError, type UnionAdapter } from '../../union/index.ts';
import {
  MANUAL_SYNC_ORDER_NOS_JOB,
  MANUAL_SYNC_ORDER_NOS_KIND,
} from '../application/manual-sync.ts';
import type { SyncLogger } from '../application/sync-ports.ts';
import type { OrderSyncRequestProgress } from '../infra/order-sync-requests.ts';
import {
  handleManualSyncJob,
  MANUAL_SYNC_RETRY_LIMIT,
  type ManualSyncHandlerDeps,
} from './manual-sync.ts';

const ACC = '10000000-0000-4000-8000-00000000000a';
const SYNC = '10000000-0000-4000-8000-000000000001';

function job(attempt: number, seq = 0): ReceivedJob {
  return {
    id: 'j1',
    queue: 'order-sync',
    name: 'manual_window',
    payload: {
      app_id: 'unit',
      platform: 'pdd',
      union_account_id: ACC,
      scene: '-',
      query_kind: 'increment',
      window_start: '2026-10-17T00:00:00.000Z',
      window_end: '2026-10-17T00:30:00.000Z',
      sync_id: SYNC,
      sync_seq: seq,
    },
    attempt,
  };
}

function setup(open = false) {
  const listOrders = vi
    .fn<UnionAdapter['listOrders']>()
    .mockResolvedValue({ items: [], nextCursor: null });
  const requests = {
    status: vi.fn<OrderSyncRequestProgress['status']>().mockResolvedValue('running'),
    start: vi.fn<OrderSyncRequestProgress['start']>().mockResolvedValue(undefined),
    finish: vi.fn<OrderSyncRequestProgress['finish']>().mockResolvedValue(undefined),
  };
  const offlineCircuitOpen = vi.fn().mockResolvedValue(open);
  const deps: ManualSyncHandlerDeps = {
    access: {
      listEnabledAccounts: vi.fn(),
      siteAuthAvailable: vi.fn().mockResolvedValue(true),
      offlineCircuitOpen,
      queryableAccount: vi.fn().mockResolvedValue(ACC),
    },
    registry: { get: () => ({ listOrders }) },
    pipeline: { process: vi.fn().mockResolvedValue(undefined) },
    requests,
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as SyncLogger,
  };
  return { deps, listOrders, requests, offlineCircuitOpen };
}

it('[AC-B1-09i#u1] worker 的离线熔断打开时取到任务不拉取，本窗与请求记 failed（offline_circuit_open）', async () => {
  const s = setup(true);
  await handleManualSyncJob(job(1, 2), s.deps);
  expect(s.offlineCircuitOpen).toHaveBeenCalledWith('pdd');
  expect(s.listOrders).not.toHaveBeenCalled();
  expect(s.requests.start).not.toHaveBeenCalled();
  expect(s.requests.finish).toHaveBeenCalledWith('unit', SYNC, 2, {
    status: 'failed',
    error: 'offline_circuit_open',
  });
});

it('[AC-B1-09i#u2] 未到最后一次的拉取失败只抛出交队列重试，不结束本窗、不计数', async () => {
  const s = setup();
  s.listOrders.mockRejectedValueOnce(new Error('synthetic outage'));
  await expect(handleManualSyncJob(job(MANUAL_SYNC_RETRY_LIMIT), s.deps)).rejects.toThrow(
    'synthetic outage',
  );
  expect(s.requests.finish).not.toHaveBeenCalled();
});

it('[AC-B1-09i#u3] 最后一次尝试失败（将进死信）时先把本窗记 failed（retries_exhausted），再抛出', async () => {
  const s = setup();
  s.listOrders.mockRejectedValueOnce(new Error('synthetic outage'));
  await expect(handleManualSyncJob(job(MANUAL_SYNC_RETRY_LIMIT + 1, 1), s.deps)).rejects.toThrow(
    'synthetic outage',
  );
  expect(s.requests.finish).toHaveBeenCalledTimes(1);
  expect(s.requests.finish).toHaveBeenCalledWith('unit', SYNC, 1, {
    status: 'failed',
    error: 'retries_exhausted',
  });
});

it('[AC-B1-09i#u4] retryLimit 可注入：按注入值判定最后一次', async () => {
  const s = setup();
  s.listOrders.mockRejectedValueOnce(new Error('synthetic outage'));
  await expect(handleManualSyncJob(job(2), { ...s.deps, retryLimit: 1 })).rejects.toThrow();
  expect(s.requests.finish).toHaveBeenCalledWith('unit', SYNC, 0, {
    status: 'failed',
    error: 'retries_exhausted',
  });
});

it('[AC-B1-09i#u5] 熔断关闭时照常拉取，按本窗编号开始与结束并写本窗计数', async () => {
  const s = setup();
  s.listOrders.mockResolvedValueOnce({ items: [{} as never, {} as never], nextCursor: null });
  vi.mocked(s.deps.pipeline.process)
    .mockResolvedValueOnce({ kind: 'inserted' } as never)
    .mockResolvedValueOnce({ kind: 'unchanged' } as never);
  await handleManualSyncJob(job(1, 3), s.deps);
  expect(s.listOrders).toHaveBeenCalledTimes(1);
  expect(s.requests.start).toHaveBeenCalledWith('unit', SYNC, 3);
  expect(s.requests.finish).toHaveBeenCalledTimes(1);
  expect(s.requests.finish).toHaveBeenCalledWith('unit', SYNC, 3, {
    status: 'done',
    fetched: 2,
    stored: 1,
  });
});

it('[AC-B1-09i#u6] 载荷缺 sync_seq 或不是非负整数时拒绝（不拉取、不回写）', async () => {
  for (const seq of [undefined, -1, 1.5, '0']) {
    const s = setup();
    const bad = job(1);
    const payload = { ...bad.payload } as Record<string, unknown>;
    if (seq === undefined) delete payload['sync_seq'];
    else payload['sync_seq'] = seq;
    await expect(
      handleManualSyncJob({ ...bad, payload: payload as ReceivedJob['payload'] }, s.deps),
    ).rejects.toThrow('invalid sync_seq');
    expect(s.listOrders).not.toHaveBeenCalled();
    expect(s.requests.finish).not.toHaveBeenCalled();
  }
});

it('[AC-B1-09i#u10] 请求已 done（各窗都已结束）时重投的任务不拉取、不回写', async () => {
  const s = setup();
  s.requests.status.mockResolvedValue('done');
  await handleManualSyncJob(job(1, 1), s.deps);
  expect(s.listOrders).not.toHaveBeenCalled();
  expect(s.requests.start).not.toHaveBeenCalled();
  expect(s.requests.finish).not.toHaveBeenCalled();
});

it('时间窗执行时起点已超出 90 天：只把起点收进来，止点不变，日志写明原起点与实际起点；整窗超出的记 failed', async () => {
  const s = setup();
  // 90 days before is 2026-10-17T00:10Z, inside the job's window.
  const clamped = { ...s.deps, clock: new FixedClock('2027-01-15T00:10:00.000Z') };
  await handleManualSyncJob(job(1), clamped);
  expect(s.listOrders.mock.calls.map(([range]) => range)).toEqual([
    { from: '2026-10-17T00:15:00.000Z', to: '2026-10-17T00:30:00.000Z' },
  ]);
  expect(s.deps.logger!.warn).toHaveBeenCalledWith(
    expect.objectContaining({
      sync_id: SYNC,
      seq: 0,
      window_start: '2026-10-17T00:00:00.000Z',
      fetched_from: '2026-10-17T00:15:00.000Z',
    }),
    'order_manual_sync_start_clamped',
  );
  expect(s.requests.finish).toHaveBeenCalledWith(
    'unit',
    SYNC,
    0,
    expect.objectContaining({ status: 'done' }),
  );

  const gone = setup();
  await handleManualSyncJob(job(1), {
    ...gone.deps,
    clock: new FixedClock('2027-01-15T00:30:00.000Z'),
  });
  expect(gone.listOrders).not.toHaveBeenCalled();
  expect(gone.requests.finish).toHaveBeenCalledWith('unit', SYNC, 0, {
    status: 'failed',
    error: 'window_expired',
  });
});

function orderNosJob(numbers: readonly string[]): ReceivedJob {
  return {
    ...job(1),
    name: MANUAL_SYNC_ORDER_NOS_JOB,
    payload: { ...job(1).payload, query_kind: MANUAL_SYNC_ORDER_NOS_KIND, order_nos: [...numbers] },
  };
}

it('按单号同步：查不出合法订单的单号只略过它，其余照常入库，请求记 failed、不重试；别的错误整份抛出重试', async () => {
  const refused = [
    new UnionError('invalid_dto', 'synthetic', 'pdd'),
    new UnionError('upstream_rejected', 'synthetic', 'pdd', { parameterInvalid: true }),
  ];
  for (const failure of refused) {
    const s = setup();
    const getPddOrderDetail = vi
      .fn<NonNullable<UnionAdapter['getPddOrderDetail']>>()
      .mockResolvedValueOnce({ sub_order_id: 'n-1' } as never)
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce({ sub_order_id: 'n-3' } as never);
    vi.mocked(s.deps.pipeline.process).mockResolvedValue({ kind: 'inserted' } as never);
    const registry = { get: () => ({ listOrders: s.listOrders, getPddOrderDetail }) };
    await handleManualSyncJob(orderNosJob(['n-1', 'n-2', 'n-3']), { ...s.deps, registry });
    expect(getPddOrderDetail).toHaveBeenCalledTimes(3);
    expect(s.requests.finish.mock.calls).toEqual([
      [
        'unit',
        SYNC,
        0,
        { status: 'failed', error: 'order_nos_failed', counts: { fetched: 2, stored: 2 } },
      ],
    ]);
  }

  const s = setup();
  const outage = new UnionError('upstream_unavailable', 'synthetic', 'pdd');
  const getPddOrderDetail = vi.fn().mockRejectedValue(outage);
  const registry = { get: () => ({ listOrders: s.listOrders, getPddOrderDetail }) };
  await expect(
    handleManualSyncJob(orderNosJob(['n-1', 'n-2']), { ...s.deps, registry }),
  ).rejects.toBe(outage);
  expect(getPddOrderDetail).toHaveBeenCalledTimes(1);
  expect(s.requests.finish).not.toHaveBeenCalled();
});

it('[AC-B1-08zzm-UNIT#22] 按单号同步：订单在而字段不合法的，计入拉到的单数，坏行进待处理后略过；待处理没写成的整份抛出重试', async () => {
  const row = {
    sub_order_id: 'n-1',
    raw_status: '4',
    raw_payload_id: '71',
    detail: 'synthetic field is missing',
    row_key: 'n-1',
  };
  const refusal = new UnionError('invalid_dto', 'synthetic', 'pdd', { rejectedRow: row });
  const run = (quarantine: NonNullable<ManualSyncHandlerDeps['pipeline']['quarantine']>) => {
    const s = setup();
    const getPddOrderDetail = vi.fn().mockRejectedValue(refusal);
    const deps = {
      ...s.deps,
      registry: { get: () => ({ listOrders: s.listOrders, getPddOrderDetail }) },
      pipeline: { ...s.deps.pipeline, quarantine },
    };
    return { s, done: handleManualSyncJob(orderNosJob(['n-1']), deps) };
  };
  const quarantine = vi.fn().mockResolvedValue(undefined);
  const kept = run(quarantine);
  await kept.done;
  expect(quarantine.mock.calls.map(([rows]) => rows as unknown)).toEqual([[row]]);
  expect(kept.s.requests.finish).toHaveBeenCalledWith('unit', SYNC, 0, {
    status: 'failed',
    error: 'order_nos_failed',
    counts: { fetched: 1, stored: 0 },
  });
  expect(JSON.stringify(vi.mocked(kept.s.deps.logger!.warn).mock.calls)).not.toContain('n-1');

  const lost = run(vi.fn().mockRejectedValue(new Error('synthetic write failure')));
  await expect(lost.done).rejects.toThrow('synthetic write failure');
  expect(lost.s.requests.finish).not.toHaveBeenCalled();
});

it('[AC-B1-08zzm-UNIT#23] 重试：失败那次已入库的单数留在本窗；先前已入库的单重试时不再计', async () => {
  const s = setup();
  const requests = {
    ...s.requests,
    record: vi.fn<NonNullable<OrderSyncRequestProgress['record']>>().mockResolvedValue(undefined),
    writtenSince: vi
      .fn<NonNullable<OrderSyncRequestProgress['writtenSince']>>()
      .mockImplementation(async (_app, _id, _platform, keys) =>
        keys.filter((key) => key === 'n-1'),
      ),
  };
  vi.mocked(s.deps.pipeline.process).mockResolvedValue({ kind: 'updated' } as never);
  const getPddOrderDetail = vi
    .fn()
    .mockResolvedValueOnce({ sub_order_id: 'n-1' })
    .mockRejectedValueOnce(new UnionError('upstream_unavailable', 'synthetic', 'pdd'))
    .mockResolvedValueOnce({ sub_order_id: 'n-1' })
    .mockResolvedValueOnce({ sub_order_id: 'n-2' });
  const deps = {
    ...s.deps,
    requests,
    registry: { get: () => ({ listOrders: s.listOrders, getPddOrderDetail }) },
  };
  const numbers = orderNosJob(['n-1', 'n-2']);
  await expect(handleManualSyncJob(numbers, deps)).rejects.toThrow('synthetic');
  expect(requests.record.mock.calls).toEqual([['unit', SYNC, 0, { fetched: 1, stored: 1 }]]);
  await handleManualSyncJob({ ...numbers, attempt: 2 }, deps);
  expect(requests.finish.mock.calls).toEqual([
    ['unit', SYNC, 0, { status: 'done', fetched: 2, stored: 1 }],
  ]);
});
