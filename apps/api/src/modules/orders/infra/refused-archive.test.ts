// B2-19a 源码旁单元测试：拒收合并进已有 open 待处理时归档号怎么变（writePending 的 trackRawPayload），以及据此判旧归档还能
// 不能用（hasNewerRefused）。不连库：内存里一条 open 行，按编译出的 SQL 求值。
import type { DB } from '@couli/db';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type DatabaseConnection,
  type QueryResult,
} from 'kysely';
import { expect, it } from 'vitest';
import { FixedClock } from '../../platform/index.ts';
import { hasNewerRefused, writePending, type PendingWriteOptions } from './pipeline-store.ts';

const MERGE =
  'on conflict ("app_id", "platform", "sub_order_id", "reason") where "status" = \'open\' do update set ' +
  '"detected_at" = "excluded"."detected_at"';
const TRACK =
  ', "raw_payload_id" = case when order_sync_pending.raw_payload_id is null or ' +
  'excluded.raw_payload_id is null then null else greatest(order_sync_pending.raw_payload_id, excluded.raw_payload_id) end';
const RETURNING = ' returning "id", "raw_status", "detail", (xmax = 0) as "inserted"';
const key = { app_id: 'unit-app', platform: 'jd', sub_order_id: '9001' };
const at = (iso: string) => new FixedClock(iso).now();

interface Open {
  readonly id: bigint;
  readonly raw_status: unknown;
  readonly detail: unknown;
  readonly raw_payload_id: bigint | null;
  readonly detected_at: unknown;
}

function pendingTable() {
  let open: Open | undefined;
  const sqls: string[] = [];
  const insert = (sql: string, parameters: readonly unknown[]): readonly unknown[] => {
    const columns = /\(([^)]+)\) values/.exec(sql)?.[1]?.replaceAll('"', '').split(', ') ?? [];
    const row = Object.fromEntries(columns.map((name, index) => [name, parameters[index]]));
    const incoming = row['raw_payload_id'] as bigint | null;
    const inserted = open === undefined;
    if (open === undefined) {
      const { raw_status, detail, detected_at } = row;
      open = { id: 1n, raw_status, detail, raw_payload_id: incoming, detected_at };
    } else {
      open = { ...open, detected_at: row['detected_at'] };
      if (sql.includes(TRACK)) {
        const before = open.raw_payload_id;
        const known = before !== null && incoming !== null;
        const latest = known ? (incoming > before ? incoming : before) : null;
        open = { ...open, raw_payload_id: latest };
      }
    }
    return [{ ...open, inserted }];
  };
  const newer = (parameters: readonly unknown[]): readonly unknown[] => {
    const candidate = parameters.find((value) => typeof value === 'bigint');
    if (open === undefined || candidate === undefined) return [];
    const id = open.raw_payload_id;
    return id === null || id > candidate ? [{ id: open.id }] : [];
  };
  class ScriptedDriver extends DummyDriver {
    override acquireConnection(): Promise<DatabaseConnection> {
      return Promise.resolve({
        executeQuery<R>(compiled: {
          sql: string;
          parameters: readonly unknown[];
        }): Promise<QueryResult<R>> {
          const { sql, parameters } = compiled;
          sqls.push(sql);
          const rows = sql.startsWith('insert')
            ? insert(sql, parameters)
            : sql.startsWith('select')
              ? newer(parameters)
              : [];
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
  const refuse = (
    raw_payload_id: bigint | null,
    options?: PendingWriteOptions,
    patch: { raw_status?: string; detected_at?: Date } = {},
  ) =>
    db.transaction().execute((trx) =>
      writePending(
        trx,
        {
          ...key,
          order_id: null,
          reason: 'ILLEGAL_TRANSITION',
          raw_status: '16',
          raw_payload_id,
          detected_at: at('2026-11-02T02:00:00.000Z'),
          detail: 'unit',
          ...patch,
        },
        options,
      ),
    );
  const blocks = (raw_payload_id: bigint) =>
    db.transaction().execute((trx) => hasNewerRefused(trx, { ...key, raw_payload_id }));
  const close = () => {
    open = undefined;
  };
  return { sqls, refuse, blocks, close, open: () => open };
}

// 错实现：不传选项也推进（别的平台、首次入库、坏行隔离跟着变）→ 前三例红。
it.each<[string, PendingWriteOptions | undefined, string]>([
  ['不传', undefined, MERGE + RETURNING],
  ['空选项', {}, MERGE + RETURNING],
  ['false', { trackRawPayload: false }, MERGE + RETURNING],
  ['true', { trackRawPayload: true }, MERGE + TRACK + RETURNING],
])('[AC-B2-19a-UNIT#33] 合并语句（选项 %s）', async (_name, options, tail) => {
  const { sqls, refuse, open } = pendingTable();
  await refuse(6n, options);
  expect(sqls.filter((sql) => sql.startsWith('insert'))).toHaveLength(1);
  const sql = sqls[0] ?? '';
  expect(sql.slice(sql.indexOf('on conflict'))).toBe(tail);
  await refuse(8n, options);
  expect(open()?.raw_payload_id).toBe(options?.trackRawPayload === true ? 8n : 6n);
});

// 错实现：顺手覆盖 raw_status / detail，或按归档号判真重复。
it('[AC-B2-19a-UNIT#34] 推进归档号的合并：raw_status、detail 不变，真重复仍只看这两列', async () => {
  const { refuse, open } = pendingTable();
  const track = { trackRawPayload: true };
  expect(await refuse(6n, track)).toEqual({ id: 1n, repeat: false });
  const detected_at = at('2026-11-03T02:00:00.000Z');
  expect(await refuse(8n, track, { detected_at })).toEqual({ id: 1n, repeat: true });
  expect(await refuse(9n, track, { raw_status: '22' })).toEqual({ id: 1n, repeat: false });
  expect(open()).toMatchObject({ raw_status: '16', detail: 'unit', raw_payload_id: 9n });
  expect(await refuse(null, track)).toEqual({ id: 1n, repeat: true });
  expect(await refuse(12n, track)).toEqual({ id: 1n, repeat: true });
  expect(open()).toMatchObject({ raw_status: '16', detail: 'unit', raw_payload_id: null });
});

type Refusals = readonly (bigint | null | 'close')[];

// 合并表达式的写法由 #33 逐字钉住，这里按它的含义求值。错实现：合并不推进、取大而不置空、总取本次的号、存量为空时补本次的号 →
// #33 的 true 一例与本条「12 拒（合并）」「合并进来的没号」等红；先后比处理时刻 → 「10 拒处理得晚」红。
it.each<[string, Refusals, bigint, boolean]>([
  ['10 拒处理得晚，指针已是 11：照常处理', [10n], 11n, false],
  ['10 拒 → 11 收 → 12 拒（合并）：不处理', [10n, 12n], 11n, true],
  ['再 13 收：恢复', [10n, 12n], 13n, false],
  ['合并进来的拒收没号：不处理', [10n, null], 11n, true],
  ['11 收之后合并一条更旧的 9：照常处理', [10n, 9n], 11n, false],
  ['8 拒 → 11 收 → 合并更旧的 9：照常处理', [8n, 9n], 11n, false],
  ['12 拒 → 合并更旧的 9，指针 11：不处理', [12n, 9n], 11n, true],
  ['先没号，后一次拒收有号 12，指针 13：不处理', [null, 12n], 13n, true],
  ['先没号，后一次拒收有号 12，指针 11：不处理', [null, 12n], 11n, true],
  ['先没号，后合并更旧的 10，指针 11：不处理', [null, 10n], 11n, true],
  ['先有号 10，再没号，再有号 9，指针 11：不处理', [10n, null, 9n], 11n, true],
  ['没号的关闭后新开的行有号 10，指针 11：照常处理', [null, 'close', 10n], 11n, false],
  ['没号的关闭后新开的行有号 12，指针 11：不处理', [null, 'close', 12n], 11n, true],
  ['10 位数与 9 位数按数值比', [999_999_999n, 1_000_000_000n], 999_999_999n, true],
])('[AC-B2-19a-UNIT#35] 拒收先后只看归档号——%s', async (_name, refusals, pointer, blocked) => {
  const { refuse, blocks, close } = pendingTable();
  for (const id of refusals) {
    if (id === 'close') close();
    else await refuse(id, { trackRawPayload: true });
  }
  expect(await blocks(pointer)).toBe(blocked);
});
