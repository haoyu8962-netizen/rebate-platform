import { randomUUID } from 'node:crypto';
import { createDb, destroyDb, type DB } from '@couli/db';
import type { Insertable, Kysely } from 'kysely';
import { afterAll, beforeAll } from 'vitest';

interface Database {
  urlFor(role: 'couli_app'): string;
  drop(): Promise<void>;
}
export function useDb(create: () => Promise<Database>) {
  let database: Database | undefined;
  let db: Kysely<DB>;
  beforeAll(async () => {
    database = await create();
    db = createDb({ connectionString: database.urlFor('couli_app'), max: 8 });
  }, 180_000);
  afterAll(async () => {
    try {
      if (db) await destroyDb(db);
    } finally {
      await database?.drop();
    }
  });
  return () => db;
}

export const day = '2026-03-01';
export const start = new Date('2026-03-01T00:10:00+08:00');
export const end = new Date('2026-03-01T00:10:30+08:00');
export const venue = 'https://venue.invalid/synthetic/123';
export function id() {
  const time = start.getTime().toString(16).padStart(12, '0');
  return `${time.slice(0, 8)}-${time.slice(8)}-7${randomUUID().slice(15)}`;
}
export function fixture(db: Kysely<DB>) {
  const appId = 'cm_' + randomUUID().slice(0, 13);
  let now = start.getTime();
  const clock = { now: () => new Date(now) };
  const switches = new Map<string, DB['config_items']['value'] | Error>();
  const config = {
    configValue: (app: string, key: string) => {
      const value = app === appId ? switches.get(key) : undefined;
      if (value instanceof Error) return Promise.reject(value);
      return Promise.resolve(value === undefined ? null : { value, version: 1 });
    },
  };
  async function seed(fields: Partial<Insertable<DB['campaigns']>> = {}) {
    const key = id();
    const row = {
      id: key,
      app_id: appId,
      platform: 'jd',
      source: 'api',
      source_ref: key,
      title: '合成春季活动',
      start_at: start,
      end_at: end,
      target_ref: venue,
      ...fields,
    };
    await db.insertInto('campaigns').values(row).execute();
    return row.id;
  }
  const rows = () =>
    db.selectFrom('campaigns').selectAll().where('app_id', '=', appId).orderBy('id').execute();
  return {
    db,
    appId,
    clock,
    config,
    switches,
    seed,
    rows,
    advance: (ms: number) => {
      now += ms;
    },
  };
}
export function invalid(...fields: string[]) {
  return { code: 20001, data: { fields } };
}
