import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { createDb, destroyDb, type DB } from '@couli/db';
import type { Kysely, PostgresPool } from 'kysely';
import { afterAll, beforeAll, expect } from 'vitest';
import type { Clock, EventBus } from '../../../../apps/api/src/modules/platform/index.ts';
import { createSettleWorkerHandler } from '../../../../apps/api/src/modules/settlement/worker/assemble.ts';
import {
  EXECUTE,
  FAKE_CRYPTO,
  ROOT,
  TIMEOUT,
  capturedPorts,
  fakeQueue,
  receivedJob,
  silentRootLogger,
} from '../worker/kit.ts';

export type Store = Kysely<DB>;
export const LIMIT = 6000;

interface Database {
  urlFor(role: 'couli_app'): string;
  drop(): Promise<void>;
}

interface Redis {
  url: string;
  stop(): Promise<void>;
}

interface Client {
  query(text: unknown, ...values: unknown[]): Promise<unknown>;
}

interface Pool extends PostgresPool {
  on(event: 'connect', listener: (client: Client) => void): void;
}

const requireDb = createRequire(new URL('packages/db/package.json', ROOT));
const pg = requireDb('pg') as { Pool: new (options: object) => Pool };

export function suite(create: () => Promise<Database>, redis?: () => Promise<Redis>) {
  let database: Database;
  let server: Redis | undefined;
  let db: Store;
  beforeAll(async () => {
    database = await create();
    db = createDb({ connectionString: database.urlFor('couli_app'), max: 6 });
    server = await redis?.();
  }, TIMEOUT);

  afterAll(async () => {
    try {
      if (db) await destroyDb(db);
    } finally {
      await Promise.all([database?.drop(), server?.stop()]);
    }
  }, TIMEOUT);

  return {
    get db() {
      return db;
    },
    redisUrl: () => server!.url,
    async run(
      max: number,
      body: (db: Store, name: string) => Promise<void>,
      afterCommit?: () => Promise<void>,
    ) {
      const name = randomUUID();
      const via = createDb({
        connectionString: database.urlFor('couli_app'),
        applicationName: name,
        max,
        poolFactory(options) {
          // 回收等待中的借用请求，给业务完成断言留出独立的时间窗口。
          const pool = new pg.Pool({
            ...options,
            connectionTimeoutMillis: LIMIT + 2000,
            statement_timeout: LIMIT + 4000,
          });
          if (afterCommit) {
            pool.on('connect', (client) => {
              const query = client.query.bind(client);
              client.query = async (text, ...values) => {
                const result = await query(text, ...values);
                if (typeof text === 'string' && /^commit$/iu.test(text.trim())) await afterCommit();
                return result;
              };
            });
          }
          return pool;
        },
      });
      try {
        await body(via, name);
      } finally {
        await destroyDb(via);
      }
    },
  };
}

export type Suite = ReturnType<typeof suite>;

export async function completed<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), LIMIT);
  });
  try {
    const done = await Promise.race([work.then(() => true), deadline]);
    expect(done, '时限内已完成').toBe(true);
    return await work;
  } finally {
    clearTimeout(timer);
    await Promise.allSettled([work]);
  }
}

export async function worker(db: Store, clock: Clock, events: EventBus) {
  const queue = fakeQueue();
  const ports = await capturedPorts('worker');
  const handle = createSettleWorkerHandler(ports!, {
    db,
    clock,
    events,
    queue,
    crypto: FAKE_CRYPTO,
    logger: silentRootLogger(),
  });
  return {
    queue,
    handle,
    execute: (appId: string, batchId: string) =>
      handle(receivedJob(EXECUTE, { app_id: appId, batch_id: batchId })),
  };
}
