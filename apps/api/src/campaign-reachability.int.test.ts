import { randomBytes, randomUUID } from 'node:crypto';
import { createDb, destroyDb } from '@couli/db';
import { createTestDatabase } from '@couli/db/testing';
import { sql } from 'kysely';
import { expect, it } from 'vitest';
import { campaignReminderReachable } from './app.module.ts';
import { lockUsersForUpdate } from './modules/identity/index.ts';

it('[B1-38-UNIT#14] 注销事务先锁用户，扫描不能读到旧状态并在冷静期发送提醒', async () => {
  const database = await createTestDatabase();
  const db = createDb({ connectionString: database.urlFor('couli_app'), max: 4 });
  try {
    const appId = 'cr_' + randomBytes(8).toString('hex');
    const userId = randomUUID();
    const code = () => randomBytes(6).toString('hex');
    const at = new Date('2026-12-28T08:00:00Z');
    await sql`INSERT INTO app.users
      (id, app_id, nickname, avatar, invite_code, attr_code, level, register_method, status, created_at, updated_at)
      VALUES (${userId}, ${appId}, '合成收件人', 'https://example.test/u.png',
        ${code()}, ${code()}, 'L1', 'sms', 'normal', ${at}, ${at})`.execute(db);
    const check = (app: string) =>
      db.transaction().execute(async (trx) => {
        await sql`SET LOCAL lock_timeout = '250ms'`.execute(trx);
        return campaignReminderReachable(trx, app, userId);
      });
    expect(await check(appId)).toBe(true);
    expect(await check('other_' + appId)).toBe(false);
    await db.transaction().execute(async (trx) => {
      const locked = await lockUsersForUpdate(trx, { appId, userIds: [userId] });
      expect(locked.has(userId)).toBe(true);
      await trx
        .withSchema('app')
        .insertInto('deletion_requests')
        .values({
          id: randomUUID(),
          app_id: appId,
          user_id: userId,
          status: 'cooling',
          apply_at: at,
          cooling_until: new Date('2027-01-04T08:00:00Z'),
          cancelled_at: null,
          cancel_reason: null,
          processed_at: null,
          balance_snapshot_fen: 0n,
          created_at: at,
          updated_at: at,
        })
        .execute();
      await expect(check(appId)).rejects.toMatchObject({ code: '55P03' });
    });
    expect(await check(appId)).toBe(false);
  } finally {
    try {
      await destroyDb(db);
    } finally {
      await database.drop();
    }
  }
}, 180_000);
