// B2-04zzt unit tests of the CLAWBACK_NO_COMMISSION pending row's close (compile-only db: DummyDriver,
// no connection): the columns written and the rows the statement is limited to. Synthetic ids only.
import type { DB } from '@couli/db';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
} from 'kysely';
import { expect, it } from 'vitest';
import {
  CLAWBACK_PENDING_RIGHTS_FAILED_NOTE,
  CLAWBACK_PENDING_RIGHTS_SUCCEEDED_NOTE,
  createClawbackPendingPort,
} from './clawback-pending.ts';

/** `"column" = $n` pairs of one clause (joined by `separator`) → column → parameter. */
function pairs(clause: string, separator: string, parameters: readonly unknown[]) {
  return Object.fromEntries(
    clause.split(separator).map((part) => {
      const match = /^"([^"]+)" = \$(\d+)$/u.exec(part.trim());
      if (match === null) throw new Error(`unexpected clause part: ${part}`);
      return [match[1], parameters[Number(match[2]) - 1]];
    }),
  );
}

it.each([
  ['失败的说明', CLAWBACK_PENDING_RIGHTS_FAILED_NOTE, 'rights failed, closed without a clawback'],
  [
    '成功的说明',
    CLAWBACK_PENDING_RIGHTS_SUCCEEDED_NOTE,
    'rights succeeded, closed without a further clawback',
  ],
  ['不给说明', undefined, 'clawback written after the union commission arrived'],
])(
  '[AC-B2-04zzt-U#21] 关闭待处理（%s）：resolved_at 取传入时刻、resolved_by 为空、resolution_note 写入说明，只关该子订单还开着的这一类',
  async (_, note, expected) => {
    const statements: { sql: string; parameters: readonly unknown[] }[] = [];
    const db = new Kysely<DB>({
      dialect: {
        createAdapter: () => new PostgresAdapter(),
        createDriver: () => new DummyDriver(),
        createIntrospector: (handle) => new PostgresIntrospector(handle),
        createQueryCompiler: () => new PostgresQueryCompiler(),
      },
      log({ query }) {
        statements.push({ sql: query.sql, parameters: query.parameters });
      },
    });
    const at = new Date('2026-11-08T00:00:00.000Z');
    const port = createClawbackPendingPort({ clock: { now: () => new Date(0) } });
    await db
      .transaction()
      .execute((trx) =>
        port.resolve(trx, { appId: 'unit', platform: 'taobao', subOrderId: 'sub-1', at, note }),
      );
    const updates = statements.filter(({ sql }) => sql.startsWith('update '));
    expect(updates).toHaveLength(1);
    const { sql, parameters } = updates[0] ?? { sql: '', parameters: [] };
    const match = /^update "app"\."order_sync_pending" set (.*) where (.*)$/u.exec(sql);
    expect(pairs(match?.[1] ?? '', ', ', parameters)).toEqual({
      status: 'resolved',
      resolved_at: at,
      resolved_by: null,
      resolution_note: expected,
    });
    expect(pairs(match?.[2] ?? '', ' and ', parameters)).toEqual({
      app_id: 'unit',
      platform: 'taobao',
      sub_order_id: 'sub-1',
      reason: 'CLAWBACK_NO_COMMISSION',
      status: 'open',
    });
  },
);
