// Unit tests of the time range of a manual sync request (规划/02 §7.1「手动同步的边界」) over a scripted
// driver, no connection: what is written and sent, not how the database keeps it.
import type { DB } from '@couli/db';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type DatabaseConnection,
} from 'kysely';
import { afterEach, expect, it, vi } from 'vitest';
import { FixedClock, type JobQueue } from '../../platform/index.ts';
import { createManualOrderSyncs, ManualOrderSyncFieldsError } from './manual-sync.ts';

const NOW = '2026-11-06T04:00:00.000Z';
const account = {
  app_id: 'unit',
  platform: 'taobao' as const,
  union_account_id: '20000000-0000-4000-8000-0000000000b1',
  sync_start_at: null,
};

const dbs: Kysely<DB>[] = [];
afterEach(async () => {
  for (const db of dbs.splice(0)) await db.destroy();
});

/** The first VALUES row of an insert by column name. */
function firstRow(sql: string, parameters: readonly unknown[]): Record<string, unknown> {
  const [, columns, values] = /^insert into [^(]+\(([^)]*)\) values \(([^)]*)\)/.exec(sql)!;
  const cells = values!.split(', ');
  return Object.fromEntries(
    columns!.split(', ').map((column, i) => {
      const at = /^\$(\d+)$/.exec(cells[i]!)?.[1];
      return [column.replaceAll('"', ''), at === undefined ? null : parameters[Number(at) - 1]];
    }),
  );
}

function setup() {
  const statements: { sql: string; parameters: readonly unknown[] }[] = [];
  class ScriptedDriver extends DummyDriver {
    override acquireConnection(): Promise<DatabaseConnection> {
      return Promise.resolve({
        executeQuery: <R>(query: { sql: string; parameters: readonly unknown[] }) => {
          statements.push({ sql: query.sql, parameters: query.parameters });
          const request = query.sql.startsWith('insert into "app"."order_sync_requests"');
          const rows = request ? [firstRow(query.sql, query.parameters)] : [];
          return Promise.resolve({ rows: rows as R[] });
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
      createDriver: () => new ScriptedDriver(),
      createIntrospector: (handle) => new PostgresIntrospector(handle),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  dbs.push(db);
  const send = vi.fn<JobQueue['send']>().mockResolvedValue('job');
  const syncs = createManualOrderSyncs({
    db,
    clock: new FixedClock(NOW),
    queue: { send },
    access: {
      listEnabledAccounts: async () => [account],
      siteAuthAvailable: async () => true,
      offlineCircuitOpen: async () => false,
    },
  });
  const create = (from: string, to: string) =>
    syncs.create({ appId: 'unit', adminId: 'admin' }, { platform: 'taobao', from, to } as never);
  const inserts = (table: string) =>
    statements.filter((one) => one.sql.startsWith(`insert into "app"."${table}"`));
  const sent = () => send.mock.calls.map((call) => call[2] as Record<string, string>);
  return { create, inserts, sent, statements };
}

it('[AC-B1-08zzm-UNIT#19] 整个 90 天都受理：窗口首尾相接、每窗一个任务，窗口行分批写，单条语句的参数不超过上限', async () => {
  const s = setup();
  const from = '2026-08-08T04:00:00.000Z';
  await s.create(from, NOW);
  const windows = s.sent();
  expect(windows[0]!.window_start).toBe(from);
  expect(windows.at(-1)!.window_end).toBe(NOW);
  for (const [i, win] of windows.slice(1).entries()) {
    expect(win.window_start).toBe(windows[i]!.window_end);
  }
  expect(new Set(windows.map((win) => win.window_start)).size).toBe(windows.length);
  const batches = s.inserts('order_sync_request_windows');
  const rows = batches.map((one) => one.sql.split('), (').length);
  expect(rows.reduce((sum, count) => sum + count, 0)).toBe(windows.length);
  for (const one of batches) expect(one.parameters.length).toBeLessThanOrEqual(65_535);
});

it('[AC-B1-08zzm-UNIT#20] 结束时间晚于受理时刻：照常受理，请求与最后一窗都止于受理时刻', async () => {
  const s = setup();
  await s.create('2026-11-06T02:00:00.000Z', '2026-11-07T04:00:00.000Z');
  expect(s.sent().at(-1)!.window_end).toBe(NOW);
  const request = s.inserts('order_sync_requests')[0]!;
  expect(firstRow(request.sql, request.parameters).to).toEqual(new Date(NOW));
});

it('[AC-B1-08zzm-UNIT#21] 起点不早于受理时刻：20001 指向 to，什么都不写、不投递', async () => {
  const s = setup();
  for (const from of [NOW, '2026-11-06T05:00:00.000Z']) {
    const refusal: unknown = await s.create(from, '2026-11-07T04:00:00.000Z').catch((e) => e);
    expect(refusal).toBeInstanceOf(ManualOrderSyncFieldsError);
    expect((refusal as ManualOrderSyncFieldsError).fields).toEqual(['to']);
  }
  expect(s.statements).toEqual([]);
  expect(s.sent()).toEqual([]);
});
