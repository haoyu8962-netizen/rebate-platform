import { randomUUID } from 'node:crypto';
import {
  acquireTestRedis,
  createTestDatabase,
  type TestDatabase,
  type TestRedis,
} from '@couli/db/testing';
import { sql } from 'kysely';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { client } from '../../payout/withdraw-no-step-up/kit.ts';
import { close, open, type Kit } from '../payout-account/kit.ts';
import { bounded, deletion, queued, response } from './race.ts';

let database: TestDatabase;
let redis: TestRedis;
let kit: Kit;
beforeAll(async () => {
  database = await createTestDatabase();
  redis = await acquireTestRedis();
  kit = await open(database, redis);
}, 180_000);
afterAll(async () => {
  try {
    await close(kit);
  } finally {
    try {
      await redis?.stop();
    } finally {
      await database?.drop();
    }
  }
});

it('[AC-B1-15ze#44] 提现先建单，随后申请注销返回 30412', async () => {
  const { db } = kit;
  const c = await client(kit);
  const { appId, uid } = c.f;
  const { apply } = await deletion(kit, appId, uid);
  const key = randomUUID();
  const submit = () => c.post({ key });
  let withdrawal!: ReturnType<typeof submit>;
  let removal!: ReturnType<typeof apply>;
  try {
    await db.transaction().execute(async (trx) => {
      await sql`SET LOCAL lock_timeout = '5s'`.execute(trx);
      await c.ledger.lockBalances(trx, { appId, userIds: [uid] });
      withdrawal = submit();
      if (!(await queued(db, withdrawal, 1))) expect.fail('提现应等待本人的余额行锁');
      removal = apply();
      if (!(await queued(db, removal, 2))) expect.fail('注销申请应等待提现持有的本人账号行锁');
    });
  } finally {
    await bounded(Promise.allSettled([withdrawal, removal]));
  }
  expect(await response(submit, await withdrawal)).toMatchObject({ code: 0 });
  expect(await response(apply, await removal)).toMatchObject({ code: 30412 });
  expect((await c.state()).withdrawals).toHaveLength(1);
});
