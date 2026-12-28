import { randomUUID } from 'node:crypto';
import type { DB } from '@couli/db';
import type { Kysely } from 'kysely';
import { member, rowsOf } from '../../notification/balance-corrected/db-kit.ts';

export const now = new Date('2026-12-28T16:27:00Z');
export const at = (minutes: number) => new Date(now.getTime() + minutes * 60000);
export const clock = { now: () => now };
export const key = 'campaign.remind.enabled';
export const title = '合成迎新专场';

export async function fixture(db: Kysely<DB>) {
  const { appId, uid: userId } = await member(db, { status: 'normal' });
  const config = {
    configValue: async (app: string, k: string) =>
      app === appId && k === key ? { value: true, version: 1 } : null,
  };
  async function campaigns(count = 1, start = 30, app = appId) {
    const ids = Array.from({ length: count }, () => randomUUID());
    await db
      .insertInto('campaigns')
      .values(
        ids.map((id) => ({
          id,
          app_id: app,
          platform: 'jd',
          source: 'manual',
          source_ref: id,
          title,
          start_at: at(start),
          end_at: at(start + 120),
          created_at: at(-180),
          updated_at: at(-180),
        })),
      )
      .execute();
    return ids;
  }
  async function campaign(start = 30, app = appId) {
    return (await campaigns(1, start, app))[0]!;
  }
  async function seed(ids: string[], user = userId, app = appId) {
    const rows = ids.map((campaign_id) => ({
      id: randomUUID(),
      app_id: app,
      user_id: user,
      campaign_id,
      created_at: at(-150),
    }));
    await db.insertInto('campaign_reminders').values(rows).execute();
    return rows;
  }
  const pending = (app = appId) =>
    db
      .selectFrom('campaign_reminders')
      .selectAll()
      .where('app_id', '=', app)
      .orderBy('id')
      .execute();
  const messages = () => rowsOf(db, appId);
  return { appId, userId, config, campaigns, campaign, seed, pending, messages };
}
