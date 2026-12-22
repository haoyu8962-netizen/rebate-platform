// Unit tests of the refused-row recorder (compile-only db: DummyDriver, no connection): a sub-order
// number the database cannot store takes no lock and reads nothing; a punish window's row of an order
// this app does not hold is kept (BR-FUND-02), a refund window's is not.
import type { DB } from '@couli/db';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type DatabaseConnection,
} from 'kysely';
import { afterEach, expect, it } from 'vitest';
import { createRightsRowPendingRecorder } from './rights-row-pending.ts';

const dbs: Kysely<DB>[] = [];
afterEach(async () => {
  for (const db of dbs.splice(0)) await db.destroy();
});

function compileOnly(queries: string[]): Kysely<DB> {
  const db = new Kysely<DB>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new DummyDriver(),
      createIntrospector: (handle) => new PostgresIntrospector(handle),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
    log(event) {
      queries.push(event.query.sql);
    },
  });
  dbs.push(db);
  return db;
}

function signal(subOrderId: string) {
  return {
    app_id: 'unit',
    platform: 'taobao',
    sub_order_id: subOrderId,
    raw_payload_id: '71',
    detail: 'unit_row_skipped field=unit_field',
    row_hash: 'ab'.repeat(16),
    detected_at: new Date('2026-11-06T04:00:00.000Z'),
  } as const;
}

async function recorded(window: 'rights.window' | 'punish.window', subOrderId: string) {
  const queries: string[] = [];
  const recorder = createRightsRowPendingRecorder({ db: compileOnly(queries), window });
  return { outcome: await recorder.record(signal(subOrderId)), queries };
}

const LOCK = /pg_advisory_xact_lock/;
const READ_KEY = /^select .* from "app"\."order_keys"/;

it('[AC-B1-08zzm-UNIT#1] 坏行记录器：单号含 NUL（两种窗口）或不能作订单键（维权窗）时不取锁、不查库，记为 not_ours；维权窗正常单号先取锁再查本 App 订单，没有就不写', async () => {
  for (const [window, bad] of [
    ['rights.window', '3900000\u00000006001'],
    ['rights.window', '\u0000'],
    ['rights.window', '3900:0006001'],
    ['punish.window', '3900000\u00000006001'],
    ['punish.window', '\u0000'],
  ] as const) {
    expect(await recorded(window, bad)).toEqual({ outcome: 'not_ours', queries: [] });
  }
  const { outcome, queries } = await recorded('rights.window', '3900000000000006001');
  expect(outcome).toBe('not_ours');
  expect(queries).toEqual([expect.stringMatching(LOCK), expect.stringMatching(READ_KEY)]);
});

it('[AC-B1-08zzm-UNIT#2] 违规窗：单号不能作订单键的坏行照样留待处理，只是不取锁、不查订单', async () => {
  const { outcome, queries } = await recorded('punish.window', '3900:0006001');
  expect(outcome).toBe('pending');
  expect(queries).toEqual([
    expect.stringMatching(/^select .* from "app"\."order_sync_pending"/),
    expect.stringMatching(/^insert into "app"\."order_sync_pending"/),
  ]);
});

const mark = (window: 'rights.window' | 'punish.window') =>
  `${window} unit_row_skipped field=unit_field row=${'ab'.repeat(16)}`;

interface Pending {
  status: 'open' | 'resolved';
  detail: string;
}

/** 一条待处理插入语句的取值（按列名）。 */
function insertedValues(sql: string, parameters: readonly unknown[]): Record<string, unknown> {
  const [, columns, values] = /^insert into [^(]+\(([^)]*)\) values \(([^)]*)\)/.exec(sql)!;
  const cells = values!.split(', ');
  return Object.fromEntries(
    columns!.split(', ').map((column, i) => {
      const at = /^\$(\d+)$/.exec(cells[i]!)?.[1];
      return [column.replaceAll('"', ''), at === undefined ? cells[i] : parameters[Number(at) - 1]];
    }),
  );
}

/** 本 App 的订单（orderId 为 null 时没有入库）与它的 UNMAPPED_STATUS 待处理。 */
function world(options: {
  readonly window: 'rights.window' | 'punish.window';
  readonly orderId: string | null;
  readonly pending?: Pending[];
  readonly inserts?: Record<string, unknown>[];
}) {
  const { window, orderId, pending = [], inserts = [] } = options;
  const answer = (sql: string, parameters: readonly unknown[]): unknown[] => {
    if (sql.includes('from "app"."order_keys"')) {
      return orderId === null ? [] : [{ order_id: orderId }];
    }
    if (sql.startsWith('select') && sql.includes('from "app"."order_sync_pending"')) {
      const hit = pending.some(
        (row) =>
          row.status !== 'open' && row.detail.split('; ').some((part) => parameters.includes(part)),
      );
      return hit ? [{ id: 1n }] : [];
    }
    if (sql.startsWith('insert')) {
      inserts.push(insertedValues(sql, parameters));
      const added = parameters.find(
        (value): value is string => typeof value === 'string' && value.startsWith(window),
      )!;
      let row = pending.find((one) => one.status === 'open');
      if (row === undefined) pending.push((row = { status: 'open', detail: added }));
      else if (!row.detail.split('; ').includes(added)) row.detail += `; ${added}`;
      return [{ detail: row.detail }];
    }
    return [];
  };
  class ScriptedDriver extends DummyDriver {
    override acquireConnection(): Promise<DatabaseConnection> {
      return Promise.resolve({
        executeQuery: <R>(query: { sql: string; parameters: readonly unknown[] }) =>
          Promise.resolve({ rows: answer(query.sql, query.parameters) as R[] }),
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
  return createRightsRowPendingRecorder({ db, window });
}

it.each([
  ['punish.window', null],
  ['punish.window', 'o-1'],
  ['rights.window', 'o-1'],
] as const)(
  '[AC-B1-08zzm-UNIT#3] %s 坏行留一条待处理，带上本 App 的订单（%j，没入库的留空）；重报不多开，人工关闭后同一行不再开、内容变了再开',
  async (window, orderId) => {
    const pending: Pending[] = [];
    const inserts: Record<string, unknown>[] = [];
    const recorder = world({ window, orderId, pending, inserts });
    const row = signal('3900000000000006001');
    expect(await recorder.record(row)).toBe('pending');
    expect(await recorder.record(row)).toBe('pending');
    expect(pending).toEqual([{ status: 'open', detail: mark(window) }]);
    expect(inserts[0]).toMatchObject({
      app_id: 'unit',
      platform: 'taobao',
      sub_order_id: '3900000000000006001',
      order_id: orderId,
      reason: 'UNMAPPED_STATUS',
      raw_status: null,
      raw_payload_id: 71n,
      status: 'open',
    });

    pending[0]!.status = 'resolved';
    expect(await recorder.record(row)).toBe('handled');
    expect(pending).toHaveLength(1);
    expect(await recorder.record({ ...row, row_hash: 'cd'.repeat(16) })).toBe('pending');
    expect(pending).toHaveLength(2);
  },
);

it('[AC-B1-08zzm-UNIT#4] 维权窗：本 App 没有这张订单的坏行不写待处理', async () => {
  const pending: Pending[] = [];
  const recorder = world({ window: 'rights.window', orderId: null, pending });
  expect(await recorder.record(signal('3900000000000006001'))).toBe('not_ours');
  expect(pending).toEqual([]);
});

it('[AC-B1-08zzm-UNIT#26] 违规坏行的原始状态：新开的待处理记在 raw_status，并进已有记录时写进说明；超过 64 个字符的截断', async () => {
  const pending: Pending[] = [];
  const inserts: Record<string, unknown>[] = [];
  const recorder = world({ window: 'punish.window', orderId: null, pending, inserts });
  const row = signal('3900000000000006001');
  const marked = (status: string) =>
    `punish.window unit_row_skipped field=unit_field punish_status=${status} row=${'ab'.repeat(16)}`;
  expect(await recorder.record({ ...row, raw_status: 'false' })).toBe('pending');
  expect(await recorder.record({ ...row, raw_status: '["0; 1"]' })).toBe('pending');
  expect(await recorder.record({ ...row, raw_status: '9'.repeat(65) })).toBe('pending');
  expect(inserts.map((one) => one.raw_status)).toEqual(['false', '["0; 1"]', '9'.repeat(64)]);
  expect(pending.map((one) => one.detail.split('; '))).toEqual([
    [marked('false'), marked('%u005B%u00220%u003B%u00201%u0022%u005D'), marked('9'.repeat(64))],
  ]);
});

it('[AC-B1-08zzm-UNIT#27] 坏行并进已有的待处理：原来没有原始状态的补上，有的不覆盖', async () => {
  const { queries } = await recorded('punish.window', '3900:0006001');
  expect(queries.at(-1)).toContain(
    '"raw_status" = coalesce(order_sync_pending.raw_status, excluded.raw_status)',
  );
});
