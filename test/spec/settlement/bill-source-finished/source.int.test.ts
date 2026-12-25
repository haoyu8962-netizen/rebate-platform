// skipFinished of the bill source reader (BR-FUND-04 ③ ④ ⑫): the statement leaves out only orders on
// which a bill or a supplement has nothing to do; everything else comes back exactly as without it.
import { randomUUID } from 'node:crypto';
import type { DB } from '@couli/db';
import { createTestDatabase } from '@couli/db/testing';
import type { Kysely } from 'kysely';
import { expect, it } from 'vitest';
import {
  createBillSourceReader,
  type BillSourceRow,
} from '../../../../apps/api/src/modules/settlement/bill/index.ts';
import {
  AFTER,
  TIMEOUT,
  databaseFixture,
  newApp,
  readOnly,
  seedKey,
  seedOrder,
  seedSettlement,
  selection,
  type OrderPatch,
  type SeededOrder,
} from '../bill-ports/kit.ts';

type RebateStatus = NonNullable<OrderPatch['rebateStatus']>;

const database = databaseFixture(createTestDatabase);

async function obligation(
  db: Kysely<DB>,
  appId: string,
  o: SeededOrder,
  status: 'open' | 'done',
): Promise<void> {
  const at = new Date('2032-07-01T10:00:00+08:00');
  const closed = status === 'done';
  const userId = randomUUID();
  await db
    .withSchema('app')
    .insertInto('users')
    .values({
      id: userId,
      app_id: appId,
      nickname: 'synthetic',
      avatar: 'synthetic',
      invite_code: userId,
      attr_code: userId,
      level: 'L1',
      register_method: 'phone',
    })
    .execute();
  await db
    .withSchema('app')
    .insertInto('beneficiary_credits')
    .values({
      beneficiary_credit_id: randomUUID(),
      app_id: appId,
      order_id: o.orderId,
      user_id: userId,
      role: 'self',
      kind: 'first_credit',
      opened_by: 'R5',
      opened_ref: 'synthetic',
      split_ref: 'commission_version:1',
      status,
      opened_at: at,
      closed_by: closed ? 'R5a' : null,
      closed_ref: closed ? 'synthetic' : null,
      closed_at: closed ? at : null,
    })
    .execute();
}

it(
  '[AC-SETTLE-SOURCE#1] 只略去办完的单：已入账且没有未完成补记义务的（含义务已关闭的）、没有结算行的 ESTIMATED / VOID / CLAWED_BACK；其余各行与不过滤时逐字段相同，办完的单的结算行不冒充无单结算',
  async () => {
    const { db } = database;
    const appId = newApp();
    const settled = async (rebateStatus: RebateStatus, createdAt?: string) => {
      const o = await seedOrder(db, appId, { rebateStatus });
      await seedSettlement(db, o, createdAt === undefined ? {} : { createdAt });
      return o;
    };
    const finished = [
      await settled('CREDITED'),
      await settled('CREDITED', AFTER),
      await seedOrder(db, appId, { rebateStatus: 'CREDITED' }),
      await seedOrder(db, appId, { rebateStatus: 'ESTIMATED', settlePeriod: null }),
      await seedOrder(db, appId, { rebateStatus: 'VOID', settlePeriod: null }),
      await seedOrder(db, appId, { rebateStatus: 'CLAWED_BACK' }),
    ];
    const closed = await settled('CREDITED');
    await obligation(db, appId, closed, 'done');
    finished.push(closed);

    const owed = await settled('CREDITED');
    await obligation(db, appId, owed, 'open');
    const orphan = await seedKey(db, appId);
    await seedSettlement(db, orphan);
    const kept = [
      owed,
      orphan,
      await settled('WAITING'),
      await seedOrder(db, appId),
      await seedOrder(db, appId, { hold: true }),
      await seedOrder(db, appId, { settlePeriod: '2032-07' }),
      await settled('ESTIMATED'),
      await settled('VOID'),
      await settled('CLAWED_BACK'),
    ];

    const read = (skipFinished: boolean): Promise<readonly BillSourceRow[]> =>
      readOnly(db, (trx) =>
        createBillSourceReader({
          readUnionAuthoritative: async () => new Set<string>(),
          skipFinished,
        })(trx, selection(appId)),
      );
    const all = await read(false);
    const some = await read(true);

    expect(all.map((r) => r.orderKey)).toEqual([...finished, ...kept].map((o) => o.key).sort());
    expect(some.map((r) => r.orderKey)).toEqual(kept.map((o) => o.key).sort());
    const keptKeys = new Set(kept.map((o) => o.key));
    expect(some).toEqual(all.filter((r) => keptKeys.has(r.orderKey)));
  },
  TIMEOUT,
);
