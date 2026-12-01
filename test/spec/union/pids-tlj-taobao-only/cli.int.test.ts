import { createDb, destroyDb, type DB } from '@couli/db';
import { createTestDatabase, type TestDatabase } from '@couli/db/testing';
import type { Kysely } from 'kysely';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { UnionPidError } from '../../../../apps/api/src/modules/union/pids/service.ts';
import {
  harness,
  registration,
  rejectedUnchanged,
  seedAccount,
  seedAdmin,
  storedPid,
} from '../pids/kit.ts';

let database: TestDatabase;
let db: Kysely<DB>;

beforeAll(async () => {
  database = await createTestDatabase();
  db = createDb({ connectionString: database.urlFor('couli_app'), max: 4 });
});

afterAll(async () => {
  if (db) await destroyDb(db);
  if (database) await database.drop();
});

it.each(['jd', 'pdd'] as const)(
  '[AC-B1-22zf#4] CLI 登记拒绝 %s 淘礼金推广位，库和审计不变，淘宝仍可登记',
  async (platform) => {
    const h = harness(db);
    await seedAdmin(h);
    const account = await seedAccount(h, { platform });
    const input = registration(h, account.id, platform);

    let rejection: unknown;
    await rejectedUnchanged(h, () =>
      h.service.registerPid({ ...input, pidScene: 'taolijin' }).catch((error: unknown) => {
        rejection = error;
        throw error;
      }),
    );
    expect(rejection).toBeInstanceOf(UnionPidError);
    expect(rejection).toHaveProperty('code', 'invalid_input');

    const regular = await h.service.registerPid(input);
    expect(await storedPid(h, regular.id)).toMatchObject({
      platform,
      pid: input.pid,
      pid_scene: 'self_buy',
      status: 'pending',
    });

    const taobao = await seedAccount(h, { platform: 'taobao' });
    const taobaoInput = registration(h, taobao.id, 'taobao');
    const registered = await h.service.registerPid({ ...taobaoInput, pidScene: 'taolijin' });
    expect(await storedPid(h, registered.id)).toMatchObject({
      platform: 'taobao',
      union_account_id: taobao.id,
      site_id: taobaoInput.siteId,
      pid: taobaoInput.pid,
      pid_scene: 'taolijin',
      status: 'pending',
    });
  },
);
