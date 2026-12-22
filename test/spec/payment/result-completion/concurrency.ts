import { AsyncLocalStorage } from 'node:async_hooks';
import { createRequire } from 'node:module';
import { createDb, destroyDb, type DB } from '@couli/db';
import { sql, type Kysely, type PostgresPool } from 'kysely';
import { afterAll, beforeAll, expect } from 'vitest';
import { adminChannels, ok, seedNeedsManual, withAdmin, type AdminSent } from '../admin/kit.ts';
import { fixture, type Fixture, type OrderRow } from '../orders/kit.ts';
import { refundChannels, refundQueryJob, seedPaid, seedRefund } from '../refund/kit.ts';
import { acked, jobKit, payJobHandler, withNotify, type Delivery } from '../result/kit.ts';
import {
  drained,
  expectEntitlement,
  expectPaid,
  gate,
  refundNotice,
  runtime,
  scriptRefund,
  withWorker,
  within,
} from './kit.ts';

const CHANNELS = ['wechat_pay', 'alipay'] as const;
const POOL_SIZE = CHANNELS.length;

interface Client {
  query(text: string, params?: unknown[]): Promise<unknown>;
}

interface Pool {
  connect(): Promise<Client>;
  on(event: 'error', handler: (error: unknown) => void): void;
}

const requireDb = createRequire(new URL('../../../../packages/db/package.json', import.meta.url));
const { Pool: PgPool } = requireDb('pg') as { Pool: new (config: unknown) => Pool };

export function poolSuite() {
  let db: Kysely<DB>;
  let database: { urlFor(role: string): string; drop(): Promise<void> };
  let redis: { url: string; stop(): Promise<void> };
  beforeAll(async () => {
    const testing = (await import(
      new URL('../../../../packages/db/src/testing/index.ts', import.meta.url).href
    )) as {
      createTestDatabase(): Promise<typeof database>;
      acquireTestRedis(): Promise<typeof redis>;
    };
    database = await testing.createTestDatabase();
    db = createDb({ connectionString: database.urlFor('couli_app'), max: 12 });
    redis = await testing.acquireTestRedis();
  }, 180_000);
  afterAll(async () => {
    try {
      if (db) await destroyDb(db);
    } finally {
      try {
        await database?.drop();
      } finally {
        await redis?.stop();
      }
    }
  }, 180_000);
  return {
    fixture: () => fixture({ db: () => db, holder: () => db, redisUrl: () => redis.url }),
    url: () => database.urlFor('couli_app'),
  };
}
type Suite = ReturnType<typeof poolSuite>;

/** Give each request a turn at every transaction boundary with both connections held. */
function smallPool(url: string) {
  const scope = new AsyncLocalStorage<{ phase: number }>();
  const phases = new Map<number, { latch: ReturnType<typeof gate>; arrived: number }>();
  let released = false;
  const db = createDb({
    connectionString: url,
    max: POOL_SIZE,
    poolFactory(config) {
      const pool = new PgPool({
        ...config,
        connectionTimeoutMillis: 10_000,
        statement_timeout: 12_000,
      });
      pool.on('error', () => undefined);
      return new Proxy(pool, {
        get(target, property) {
          if (property === 'connect') {
            return async () => {
              const client = await target.connect();
              return new Proxy(client, {
                get(connection, member) {
                  if (member === 'query') {
                    return async (text: string, params?: unknown[]) => {
                      const result = await connection.query(text, params);
                      const request = scope.getStore();
                      if (!released && request && text.toLowerCase() === 'begin') {
                        const index = request.phase++;
                        const phase = phases.get(index) ?? { latch: gate(), arrived: 0 };
                        phases.set(index, phase);
                        if (++phase.arrived === POOL_SIZE) phase.latch.open();
                        await phase.latch.ready;
                      }
                      return result;
                    };
                  }
                  const value: unknown = Reflect.get(connection, member);
                  return typeof value === 'function' ? value.bind(connection) : value;
                },
              });
            };
          }
          const value: unknown = Reflect.get(target, property);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      }) as unknown as PostgresPool;
    },
  });
  return {
    db,
    start: <T>(run: () => Promise<T>) => scope.run({ phase: 0 }, run),
    release() {
      released = true;
      for (const phase of phases.values()) phase.latch.open();
    },
  };
}
type SmallPool = ReturnType<typeof smallPool>;
interface Collection<T> {
  readonly timely: readonly T[];
  readonly reusable: boolean;
}

async function collect<T>(
  pool: SmallPool,
  calls: readonly (() => Promise<T>)[],
): Promise<Collection<T>> {
  const replies: T[] = [];
  const requests = Promise.allSettled(
    calls.map((call) => pool.start(call).then((reply) => replies.push(reply))),
  );
  await within(requests);
  const timely = [...replies];
  pool.release();
  const probe = sql<{ ready: number }>`SELECT 1 AS ready`.execute(pool.db).catch(() => undefined);
  const reusable = (await within(probe))?.rows[0]?.ready === 1;
  await requests;
  await probe;
  return { timely, reusable };
}

async function onPool<T>(
  s: Suite,
  f: Fixture,
  run: (isolated: Fixture, pool: SmallPool) => Promise<T>,
) {
  const pool = smallPool(s.url());
  try {
    return await run({ ...f, db: pool.db }, pool);
  } finally {
    pool.release();
    await destroyDb(pool.db);
  }
}

async function seedRefunds(f: Fixture) {
  const { channels } = refundChannels(f);
  const kit = await jobKit(f, channels);
  const seed = () =>
    Promise.all(
      CHANNELS.map(async (channel) => {
        const order = await seedPaid(f, kit, channel);
        const target = { type: 'pay_order', id: order.id } as const;
        const refund = await seedRefund(f, target, { amount_fen: order.amount_fen });
        return { channel, order, refund };
      }),
    );
  return { channels, seed };
}

async function expectRecovery(
  f: Fixture,
  channels: Parameters<typeof jobKit>[1],
  orders: readonly OrderRow[],
) {
  const handle = await payJobHandler(await jobKit(f, channels));
  await withWorker(f, handle, async () => {
    for (const order of orders) await drained(f, order);
  });
}

interface RefundReply {
  readonly channel: (typeof CHANNELS)[number];
  readonly reply: Delivery;
}

export async function concurrentRefunds(s: Suite, source: 'fresh' | 'expired' | 'query') {
  const f = await s.fixture();
  const { channels, seed } = await seedRefunds(f);
  const cases = await seed();
  const result = await onPool(s, f, async (isolated, pool) => {
    if (source === 'query') {
      const queue = runtime(f, 'api');
      try {
        await queue.start();
        const handle = await payJobHandler(await jobKit(isolated, channels, { queue }));
        for (const { order, refund } of cases) scriptRefund(channels, order, refund);
        const calls = cases.map(({ refund }) => async () => {
          await handle(refundQueryJob(f, refund));
          return null;
        });
        return await collect(pool, calls);
      } finally {
        await queue.stop();
      }
    }
    const warm = await seed();
    return withResults<Collection<RefundReply>>(async (save) => {
      await withNotify(isolated, channels, async ({ deliver }) => {
        for (const { channel, order, refund } of warm) {
          acked(channel, await deliver(channel, refundNotice(channels, order, refund)));
        }
        if (source === 'expired') f.clock.advanceMs(60_001);
        const calls = cases.map(({ channel, order, refund }) => async () => ({
          channel,
          reply: await deliver(channel, refundNotice(channels, order, refund)),
        }));
        save(await collect(pool, calls));
      });
    });
  });
  expect(result.timely).toHaveLength(cases.length);
  expect(result.reusable).toBe(true);
  for (const response of result.timely) {
    if (response !== null) acked(response.channel, response.reply);
  }
  for (const { order, refund } of cases) await expectPaid(f, order, refund.amount_fen, [refund]);
  const paidOrders = cases.map(({ order }) => order);
  await expectRecovery(f, channels, paidOrders);
  for (const { order, refund } of cases) {
    await expectEntitlement(f, order, 'revoked', refund.amount_fen);
  }
}

async function withResults<T>(run: (save: (result: T) => void) => Promise<void>): Promise<T> {
  let result!: T;
  await run((value) => {
    result = value;
  });
  return result;
}

export async function concurrentResolve(s: Suite, cache: 'fresh' | 'expired') {
  const f = await s.fixture();
  const channels = adminChannels(f);
  const orders = await Promise.all(
    CHANNELS.map(async (channel) => {
      const warm = await seedNeedsManual(f, channel);
      const order = await seedNeedsManual(f, channel);
      channels[channel].script(warm, 'paid');
      channels[channel].script(order, 'paid');
      return { warm, order };
    }),
  );
  const result = await onPool(s, f, (isolated, pool) => {
    return withResults<Collection<AdminSent>>(async (save) => {
      await withAdmin(isolated, channels, async (admin) => {
        for (const { warm } of orders) await ok(await admin.resolve(warm.id, { stepUp: null }));
        if (cache === 'expired') f.clock.advanceMs(60_001);
        const ids = orders.map(({ order }) => order.id);
        const calls = ids.map((id) => () => admin.resolve(id, { stepUp: null }));
        save(await collect(pool, calls));
      });
    });
  });
  expect(result.timely).toHaveLength(orders.length);
  expect(result.reusable).toBe(true);
  for (const reply of result.timely) await ok(reply);
  for (const { order } of orders) await expectPaid(f, order, 0n);
  const paidOrders = orders.map(({ order }) => order);
  await expectRecovery(f, channels, paidOrders);
  for (const { order } of orders) await expectEntitlement(f, order, 'active', 0n);
}
