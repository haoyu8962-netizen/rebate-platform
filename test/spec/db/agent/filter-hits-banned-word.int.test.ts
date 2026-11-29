import { randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { expect, it } from 'vitest';
import { createDb, destroyDb } from '../../../../packages/db/src/index.ts';
import { createTestDatabase } from '../../../../packages/db/src/testing/index.ts';
import { sqlState } from '../linking-bindings/kit.ts';

const APP = 'couli';
const AT = new Date('2026-10-06T08:00:00Z');

async function createSession(db: ReturnType<typeof createDb>): Promise<string> {
  const device = randomUUID();
  await db
    .insertInto('devices')
    .values({
      id: device,
      app_id: APP,
      device_hash: randomBytes(32).toString('hex'),
      id_source: 'android_id',
      platform: 'android',
      app_version: '1.0.0',
      install_secret_cipher: Buffer.from('synthetic-install-secret'),
      last_seen_at: AT,
    })
    .execute();
  const session = randomUUID();
  await db
    .insertInto('agent_sessions')
    .values({ id: session, app_id: APP, device_id: device, started_at: AT, last_active_at: AT })
    .execute();
  return session;
}

it('[AC-B3-06e#22] agent_runs 接受 banned_word 并继续拒收非法命中类型', async () => {
  const database = await createTestDatabase();
  const db = createDb({ connectionString: database.urlFor('couli_app'), max: 1 });
  try {
    const session = await createSession(db);
    const insertRun = (hits: (string | null)[]) =>
      sqlState(
        sql`INSERT INTO app.agent_runs
          (id, app_id, session_id, accepted_at, quota_subjects, prompt_version, output_filtered, filter_hits)
          VALUES (${randomUUID()}, ${APP}, ${session}, ${AT},
            ${['synthetic-device', 'synthetic-ip']}::text[], 'synthetic@1', true, ${hits}::text[])`.execute(
          db,
        ),
      );

    for (const hits of [
      ['banned_word'],
      ['amount', 'banned_word'],
      ['amount', 'url', 'tpwd', 'banned_word'],
    ]) {
      expect(await insertRun(hits), JSON.stringify(hits)).toBe('no error');
    }
    for (const hits of [
      ['banned_word', 'unknown'],
      ['BANNED_WORD'],
      ['banned-word'],
      ['banned_word', ''],
      ['banned_word', null],
    ]) {
      expect(await insertRun(hits), JSON.stringify(hits)).toBe('23514');
    }
  } finally {
    await destroyDb(db);
    await database.drop();
  }
}, 60_000);
