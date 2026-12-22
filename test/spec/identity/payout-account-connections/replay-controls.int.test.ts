// 收款账号保存与绑卡：同一个键重发时按首次的结果应答，不再调用供应商（BR-WDR-02）。
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import {
  acquireTestRedis,
  createTestDatabase,
  type TestDatabase,
  type TestRedis,
} from '@couli/db/testing';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
  ALIPAY,
  bankBody,
  close,
  envelope,
  fixture,
  open,
  state,
  type Kit,
} from '../payout-bank-card/kit.ts';

const DEADLINE_MS = 6_000;
const pool = vi.hoisted(() => ({ max: 0, name: '', useDefault: false }));

vi.mock('@couli/db', async (original) => {
  const db = await original<typeof import('@couli/db')>();
  const { createRequire } = await import('node:module');
  const requireDb = createRequire(new URL('../../../../packages/db/package.json', import.meta.url));
  type PoolFactory = NonNullable<Parameters<typeof db.createDb>[0]['poolFactory']>;
  const { Pool } = requireDb('pg') as {
    Pool: new (config: Parameters<PoolFactory>[0]) => ReturnType<PoolFactory>;
  };
  return {
    ...db,
    createDb(options: Parameters<typeof db.createDb>[0]) {
      if (options.max !== 12 || options.connectionString === undefined) return db.createDb(options);
      return db.createDb({
        connectionString: options.connectionString,
        max: pool.max,
        applicationName: pool.name,
        // 夹具的连接等待有收尾期限，业务完成断言使用单独的期限。
        ...(pool.useDefault
          ? {}
          : { poolFactory: (config) => new Pool({ ...config, connectionTimeoutMillis: 12_000 }) }),
      });
    },
  };
});

let database: TestDatabase;
let redis: TestRedis;

beforeAll(async () => {
  database = await createTestDatabase();
  redis = await acquireTestRedis();
});

afterAll(async () => {
  try {
    await redis?.stop();
  } finally {
    await database?.drop();
  }
});

type Track = <T>(work: Promise<T>) => Promise<T>;

async function withPool(
  settings: number | { max: number; useDefault: true },
  run: (kit: Kit, track: Track) => Promise<void>,
) {
  const { max, useDefault } =
    typeof settings === 'number' ? { max: settings, useDefault: false } : settings;
  Object.assign(pool, { max, name: `b1-13p-${randomUUID()}`, useDefault });
  const kit = await open(database, redis);
  const pending: Promise<unknown>[] = [];
  try {
    await run(kit, (work) => {
      pending.push(work.catch(() => undefined));
      return work;
    });
  } finally {
    await Promise.all(pending);
    await close(kit);
  }
}

async function completes<T>(work: Promise<T>, message: string): Promise<T> {
  const timer = new AbortController();
  try {
    const result = await Promise.race([
      work.then((value) => ({ kind: 'done' as const, value })),
      delay(DEADLINE_MS, { kind: 'deadline' as const }, { signal: timer.signal }),
    ]);
    if (result.kind === 'deadline') return expect.fail(message);
    return result.value;
  } finally {
    timer.abort();
  }
}

it('[AC-B1-13p#9] 对照：支付宝保存成功后同键返回原应答', async () => {
  await withPool(4, async (kit, track) => {
    const f = await fixture(kit);
    const key = randomUUID();
    const initial = await completes(track(f.submit(ALIPAY, key)), '支付宝保存应得到应答');
    envelope(kit, initial);
    const replay = await completes(track(f.submit(ALIPAY, key, '')), '支付宝同键重放应得到应答');
    envelope(kit, replay);
    expect(replay.body).toBe(initial.body);
    expect((await state(kit, f)).accounts).toHaveLength(1);
  });
});

it('[AC-B1-13p#10] 对照：正常提交核验不一致后同键仍返回 30307', async () => {
  await withPool(4, async (kit, track) => {
    const f = await fixture(kit);
    const key = randomUUID();
    kit.verify.mockResolvedValue('mismatch');
    const initial = await completes(track(f.submit(bankBody(), key)), '不一致核验应得到应答');
    envelope(kit, initial, 30307);
    const retry = track(f.submit(bankBody(), key, ''));
    const replay = await completes(retry, '核验不一致同键重放应得到应答');
    envelope(kit, replay, 30307);
    expect(replay.body).toBe(initial.body);
    expect(await f.attempts()).toMatchObject([{ idempotency_key: key, status: 'mismatched' }]);
    expect(await state(kit, f)).toEqual({ accounts: [], changes: [] });
    expect(kit.verify).toHaveBeenCalledTimes(1);
  });
});
