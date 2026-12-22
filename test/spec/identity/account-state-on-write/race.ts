import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { DB } from '@couli/db';
import { sql, type Kysely, type Transaction } from 'kysely';
import { expect } from 'vitest';
import { CANCEL_PATH, PATH } from '../deletion-request/kit.ts';
import type { Kit } from '../payout-account/kit.ts';

type Db = Kysely<DB>;
type Wire = { json<T>(): T };
type Envelope = { code: number; data?: unknown };
type Send = () => Promise<Wire>;

export async function bounded<T>(pending: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      try {
        expect.fail('请求应在 7 秒内完成');
      } catch (error) {
        reject(error);
      }
    }, 7000);
  });
  try {
    return await Promise.race([pending, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export async function response(send: Send, received?: Wire): Promise<Envelope> {
  const first = (received ?? (await bounded(send()))).json<Envelope>();
  return first.code === 40901 ? (await bounded(send())).json<Envelope>() : first;
}

export const cooling = { code: 10007, data: { stage: 'cooling' } };
export const merged = { code: 10002 };
export const processing = { code: 10007, data: { stage: 'processing' } };

export async function unstored(db: Db, appId: string, key: string) {
  const rows = await db
    .withSchema('app')
    .selectFrom('idempotency_keys')
    .select('status')
    .where('app_id', '=', appId)
    .where('key', '=', key)
    .where('status', '=', 'completed')
    .execute();
  expect(rows).toEqual([]);
}

// 每个文件使用独立测试库。只在有请求等锁或已应答时推进，事务退出后再收齐应答。
export async function queued(db: Db, request: Promise<unknown>, count = 1) {
  let ended = false;
  const finish = () => {
    ended = true;
  };
  void request.then(finish, finish);
  const deadline = performance.now() + 6000;
  while (!ended) {
    const result = await sql<{ n: number }>`SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'
      AND cardinality(pg_blocking_pids(pid)) > 0`.execute(db);
    if (result.rows[0]!.n >= count) return true;
    if (performance.now() >= deadline) expect.fail('请求应在 6 秒内等锁或应答');
  }
  return false;
}

export async function interleave<A, B>(
  db: Db,
  lock: (trx: Transaction<DB>) => Promise<unknown>,
  first: () => Promise<A>,
  second: () => Promise<B>,
  rollback = false,
): Promise<[A, B]> {
  let a!: Promise<A>;
  let b!: Promise<B>;
  const discard = new Error('撤销临时占位');
  try {
    await db.transaction().execute(async (trx) => {
      await lock(trx);
      a = first();
      const waiting = await queued(db, a);
      b = second();
      await queued(db, b, waiting ? 2 : 1);
      if (rollback) throw discard;
    });
  } catch (error) {
    if (error !== discard) throw error;
  } finally {
    await bounded(Promise.allSettled([a, b]));
  }
  return Promise.all([a, b]);
}

export async function whileHeld<T>(
  db: Db,
  prepare: (trx: Transaction<DB>) => Promise<unknown>,
  start: () => Promise<T>,
) {
  let pending!: Promise<T>;
  try {
    await db.transaction().execute(async (trx) => {
      await prepare(trx);
      pending = start();
      await queued(db, pending);
    });
  } finally {
    await bounded(Promise.allSettled([pending]));
  }
  return pending;
}

export function userLock(appId: string, uid: string) {
  return (trx: Transaction<DB>) =>
    trx
      .withSchema('app')
      .selectFrom('users')
      .select('id')
      .where('app_id', '=', appId)
      .where('id', '=', uid)
      .forNoKeyUpdate()
      .executeTakeFirstOrThrow();
}

export async function ordered(db: Db, uid: string, appId: string, first: Send, second: Send) {
  const [a, b] = await interleave(db, userLock(appId, uid), first, second);
  expect(await response(first, a)).toMatchObject({ code: 0 });
  return response(second, b);
}

// 独立设备和会话先备好，排队时只发业务请求。注销与撤回共用真实接口。
export async function deletion(kit: Kit, appId: string, uid: string) {
  const headers = {
    'x-app-id': appId,
    'x-platform': 'ios',
    'x-channel': 'appstore',
    'x-app-version': '2.0.0',
  };
  const result = await kit.app.inject({
    method: 'POST',
    url: '/v1/devices',
    headers: { ...headers, 'content-type': 'application/json' },
    payload: JSON.stringify({ device_hash: randomBytes(32).toString('hex'), id_source: 'idfv' }),
  });
  expect(result.json()).toMatchObject({ code: 0 });
  const device = result.json<{ data: { device_id: string; install_secret: string } }>().data;
  const actor = { app_id: appId, uid, device_id: device.device_id };
  const authDeps = { clock: kit.clock, tokens: kit.tokens };
  const session = await kit.db
    .transaction()
    .execute((trx) => kit.createSession(trx, { ...actor, scp: 'full' }, authDeps));
  const auth = {
    ...headers,
    'x-device-id': device.device_id,
    authorization: `Bearer ${session.access_token}`,
  };
  const cancel = () => kit.app.inject({ method: 'POST', url: CANCEL_PATH, headers: auth });
  const key = randomUUID();
  const jti = randomUUID();
  const token = await kit.signScopedToken(kit.keys, {
    audience: 'step_up',
    claims: { ...actor, sid: session.sid, action: 'account_deletion', jti },
    issuedAt: Math.floor(kit.clock.now().getTime() / 1000),
    ttlSeconds: 300,
  });
  const apply = () => {
    const timestamp = String(Math.floor(kit.clock.now().getTime() / 1000));
    const nonce = randomBytes(16).toString('hex');
    const digest = createHash('sha256').update('{}').digest('hex');
    const signature = createHmac('sha256', device.install_secret)
      .update(['POST', PATH, timestamp, nonce, digest].join('\n'))
      .digest('hex');
    return kit.app.inject({
      method: 'POST',
      url: PATH,
      payload: '{}',
      headers: {
        ...auth,
        'content-type': 'application/json',
        'x-timestamp': timestamp,
        'x-nonce': nonce,
        'x-sign': signature,
        'x-step-up-token': token,
        'idempotency-key': key,
        'x-trace-id': randomUUID(),
      },
    });
  };
  return { apply, cancel, key, jti };
}

export async function duringDeletion(
  kit: Kit,
  f: { appId: string; uid: string },
  key: string,
  send: Send,
) {
  const d = await deletion(kit, f.appId, f.uid);
  const result = await ordered(kit.db, f.uid, f.appId, d.apply, send);
  expect(result).toMatchObject(cooling);
  await unstored(kit.db, f.appId, key);
  return async (code = 0) => {
    expect(await response(d.cancel)).toMatchObject({ code: 0 });
    expect(await response(send)).toMatchObject({ code });
  };
}
