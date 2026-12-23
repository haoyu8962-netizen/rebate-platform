import type { DB } from '@couli/db';
import { Kysely, PostgresDialect, type PostgresPool } from 'kysely';
import { expect, it, vi } from 'vitest';
import { FixedClock } from '../clock/index.ts';
import {
  COMPLETION_ATTEMPTS,
  COMPLETION_DEADLINE_MS,
  createIdempotency,
  type HandlerResult,
  type IdempotentStandardRequest,
} from './index.ts';

const REQUEST: IdempotentStandardRequest = {
  appId: 'couli',
  actor: { userId: '0199a3b4-5c6d-7e8f-9a0b-000000000001', deviceId: null, phoneHmac: null },
  method: 'POST',
  path: '/v1/me/realname',
  key: 'before-store-key',
  body: {},
  traceId: 'unit-trace',
};
const answer = (status: number, code: number): HandlerResult => ({
  status,
  envelope: { code, msg: '', trace_id: 'unit-trace' },
});
const KEPT = answer(422, 30406);
const REFUSED = answer(403, 10007);

// The whole statements of the saving step, ownership condition included.
const START = 'start transaction isolation level read committed';
const LOCK_TIMEOUT = "SELECT set_config('lock_timeout', $1, true)";
const JUDGE = 'select "id" from "app"."users" for no key update';
const UPDATE = `update "app"."idempotency_keys" set "status" = $1, "response" = $2 where id = $3 AND status = 'processing'
      AND created_at = $4::timestamptz returning "id"`;
const DELETE = `delete from "app"."idempotency_keys" where id = $1 AND status = 'processing'
      AND created_at = $2::timestamptz returning "id"`;

// A scripted driver (as in failures.test.ts): Kysely's real transaction wrapper, no PG connection.
// `lockWaits`: how many times the lock on users is not granted; the wait then lasts as long as the
// transaction's lock_timeout (for ever without one) and ends in 55P03, as in PostgreSQL.
// Every connect() hands out a new numbered connection (1 is the claim's), with a lock_timeout of its
// own, and each statement is recorded with the connection it ran on.
function fixture(owned = true, lockWaits = 0) {
  const statements: string[] = [];
  const ranOn: number[] = [];
  const written: unknown[] = [];
  const lockTimeouts: unknown[] = [];
  let waits = 0;
  let connections = 0;
  const release = vi.fn<(connection: number) => void>();
  const client = (connection: number, lockTimeout?: number) => ({
    release: () => release(connection),
    async query(text: string, params: readonly unknown[] = []) {
      statements.push(text);
      ranOn.push(connection);
      let rows: unknown[] = [];
      if (text.startsWith('start') || text === 'commit' || text === 'rollback')
        lockTimeout = undefined;
      if (text === LOCK_TIMEOUT && statements.includes('commit')) {
        lockTimeouts.push(params[0]);
        lockTimeout = Number(/^(\d+)ms$/.exec(String(params[0]))?.[1]);
      }
      if (text === JUDGE && waits < lockWaits) {
        waits += 1;
        const timeout = lockTimeout;
        await new Promise<never>((_, reject) => {
          if (timeout === undefined) return;
          setTimeout(() => {
            reject(Object.assign(new Error('driver failure'), { code: '55P03' }));
          }, timeout);
        });
      }
      if (text.includes('pg_try_advisory_xact_lock')) rows = [{ acquired: true }];
      else if (text.includes('current_setting')) rows = [{ value: '0' }];
      else if (text.startsWith('insert'))
        rows = [{ id: 1n, ownership_created_at: '2031-01-01 00:00:00+00' }];
      else if (text.startsWith('update')) {
        written.push(params.find((value) => typeof value === 'object'));
        rows = owned ? [{ id: 1n }] : [];
      } else if (text.startsWith('delete')) rows = owned ? [{ id: 1n }] : [];
      return { command: 'SELECT', rowCount: rows.length, rows };
    },
  });
  const connect = vi.fn(async () => client((connections += 1)));
  const pool = { connect, end: async () => undefined, options: {} };
  const db = new Kysely<DB>({
    dialect: new PostgresDialect({ pool: pool as unknown as PostgresPool }),
  }).withSchema('app');
  const logger = { warn: vi.fn(), error: vi.fn() };
  const idem = createIdempotency({ db, clock: new FixedClock('2031-01-01T00:00:00Z'), logger });
  /** The statements after the claim's commit: what the saving step runs. */
  const saving = () => statements.slice(statements.indexOf('commit') + 1);
  /** The connection each of those statements ran on, in the same order. */
  const savingOn = () => ranOn.slice(statements.indexOf('commit') + 1);
  return { db, idem, logger, saving, savingOn, written, lockTimeouts, connect, release };
}

type Judge = NonNullable<IdempotentStandardRequest['beforeStore']>;

it('[BR-ID-27] 保存事务内的判定返回别的结果：回那个结果，不存原结果，键不留记录', async () => {
  const f = fixture();
  try {
    const beforeStore = vi.fn<Judge>(async (trx) => {
      await trx.selectFrom('users').select('id').forNoKeyUpdate().execute();
      return REFUSED;
    });
    const response = await f.idem.execute({ ...REQUEST, beforeStore }, async () => KEPT);
    expect(response).toEqual({
      status: 403,
      body: JSON.stringify(REFUSED.envelope),
      source: 'handler',
    });
    expect(beforeStore).toHaveBeenCalledTimes(1);
    expect(beforeStore.mock.calls[0]![1]).toBe(KEPT);
    // The judgement and the row's removal are one transaction, in this order.
    expect(f.saving()).toEqual([START, LOCK_TIMEOUT, JUDGE, DELETE, 'commit']);
    expect(f.savingOn()).toEqual([2, 2, 2, 2, 2]);
    expect(f.written).toEqual([]);
    expect(f.logger.warn).not.toHaveBeenCalled();
  } finally {
    await f.db.destroy();
  }
});

it('[BR-ID-27] 判定放行：在同一事务里存原结果并原样返回', async () => {
  const f = fixture();
  try {
    const beforeStore = vi.fn<Judge>(async (trx) => {
      await trx.selectFrom('users').select('id').forNoKeyUpdate().execute();
      return null;
    });
    const body = JSON.stringify(KEPT.envelope);
    expect(await f.idem.execute({ ...REQUEST, beforeStore }, async () => KEPT)).toEqual({
      status: 422,
      body,
      source: 'handler',
    });
    expect(f.saving()).toEqual([START, LOCK_TIMEOUT, JUDGE, UPDATE, 'commit']);
    expect(f.savingOn()).toEqual([2, 2, 2, 2, 2]);
    expect(f.written).toEqual([{ status: 422, body }]);
  } finally {
    await f.db.destroy();
  }
});

it('[BR-ID-27] 判定换成另一个可存的结果：在同一事务里存换后的结果并回它', async () => {
  const f = fixture();
  try {
    const other = answer(422, 30001);
    const beforeStore = vi.fn<Judge>(async (trx) => {
      await trx.selectFrom('users').select('id').forNoKeyUpdate().execute();
      return other;
    });
    const body = JSON.stringify(other.envelope);
    expect(await f.idem.execute({ ...REQUEST, beforeStore }, async () => KEPT)).toEqual({
      status: 422,
      body,
      source: 'handler',
    });
    expect(f.saving()).toEqual([START, LOCK_TIMEOUT, JUDGE, UPDATE, 'commit']);
    expect(f.savingOn()).toEqual([2, 2, 2, 2, 2]);
    expect(f.written).toEqual([{ status: 422, body }]);
  } finally {
    await f.db.destroy();
  }
});

it.each([
  { name: 'code 0', result: answer(200, 0), statement: UPDATE },
  { name: '3xxxx', result: KEPT, statement: UPDATE },
  { name: '503', result: answer(503, 50301), statement: DELETE },
  { name: '2xxxx', result: answer(400, 29999), statement: DELETE },
  { name: '4xxxx', result: answer(409, 40000), statement: DELETE },
])(
  '[BR-WDR-07] 不传判定（$name）：保存这一步只有一条完整语句，不另开事务、不设锁等待上限',
  async ({ result, statement }) => {
    const f = fixture();
    try {
      const body = JSON.stringify(result.envelope);
      expect(await f.idem.execute(REQUEST, async () => result)).toEqual({
        status: result.status,
        body,
        source: 'handler',
      });
      expect(f.saving()).toEqual([statement]);
      expect(f.written).toEqual(statement === UPDATE ? [{ status: result.status, body }] : []);
      expect(f.logger.warn).not.toHaveBeenCalled();
    } finally {
      await f.db.destroy();
    }
  },
);

it('[BR-WDR-07] 传了判定但结果本来就不存：不调用判定，只删一行', async () => {
  const f = fixture();
  try {
    const beforeStore = vi.fn<Judge>(async () => REFUSED);
    expect(
      await f.idem.execute({ ...REQUEST, beforeStore }, async () => answer(503, 50301)),
    ).toMatchObject({ status: 503 });
    expect(beforeStore).not.toHaveBeenCalled();
    expect(f.saving()).toEqual([DELETE]);
  } finally {
    await f.db.destroy();
  }
});

/** A judgement that needs the lock on users; `lockWaits` of its waits time out. */
async function judgeBehindLock(lockWaits: number) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const f = fixture(true, lockWaits);
  try {
    const beforeStore = vi.fn<Judge>(async (trx) => {
      await trx.selectFrom('users').select('id').forNoKeyUpdate().execute();
      return null;
    });
    let outcome: unknown = 'pending';
    const call = f.idem
      .execute({ ...REQUEST, beforeStore }, async () => KEPT)
      .then(
        (value) => {
          outcome = value;
        },
        (error: unknown) => {
          outcome = error;
        },
      );
    // Settled before the deadline: by the attempts themselves, not by giving up on them.
    await vi.advanceTimersByTimeAsync(COMPLETION_DEADLINE_MS - 1);
    expect(outcome).not.toBe('pending');
    await call;
    return { ...f, beforeStore, outcome };
  } finally {
    vi.useRealTimers();
    await f.db.destroy();
  }
}

it('[BR-WDR-07] 判定每次都等不到锁：截止前自己结束并归还连接，重试用完按结果未知结束，不存不删', async () => {
  const f = await judgeBehindLock(Infinity);
  expect(f.outcome).toMatchObject({ name: 'IdempotencyError', code: 'outcome_unknown' });
  expect(f.beforeStore).toHaveBeenCalledTimes(COMPLETION_ATTEMPTS);
  const attempt = [START, LOCK_TIMEOUT, JUDGE, 'rollback'];
  expect(f.saving()).toEqual(Array.from({ length: COMPLETION_ATTEMPTS }, () => attempt).flat());
  expect(f.lockTimeouts).toEqual(Array.from({ length: COMPLETION_ATTEMPTS }, () => '500ms'));
  expect(f.written).toEqual([]);
  // The claim's connection and one per attempt, all returned.
  expect(f.connect).toHaveBeenCalledTimes(1 + COMPLETION_ATTEMPTS);
  expect(f.savingOn()).toEqual([2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4]);
  expect(f.release.mock.calls).toEqual([[1], [2], [3], [4]]);
  expect(f.logger.error).toHaveBeenCalledExactlyOnceWith(
    { method: 'POST', path: '/v1/me/realname', attempts: COMPLETION_ATTEMPTS },
    'idempotency_completion_unknown',
  );
});

it('[BR-WDR-07] 判定第一次等锁超时、第二次等到：重新判定后存原结果', async () => {
  const f = await judgeBehindLock(1);
  const body = JSON.stringify(KEPT.envelope);
  expect(f.outcome).toEqual({ status: 422, body, source: 'handler' });
  expect(f.saving()).toEqual([
    ...[START, LOCK_TIMEOUT, JUDGE, 'rollback'],
    ...[START, LOCK_TIMEOUT, JUDGE, UPDATE, 'commit'],
  ]);
  expect(f.savingOn()).toEqual([2, 2, 2, 2, 3, 3, 3, 3, 3]);
  expect(f.written).toEqual([{ status: 422, body }]);
});

it('[BR-WDR-07] 判定一直失败：不存、不当作放行，按结果未知结束，键留在处理中', async () => {
  const f = fixture();
  try {
    const beforeStore = vi.fn<Judge>(async () => {
      throw new Error('driver failure');
    });
    await expect(
      f.idem.execute({ ...REQUEST, beforeStore }, async () => KEPT),
    ).rejects.toMatchObject({ code: 'outcome_unknown' });
    expect(beforeStore).toHaveBeenCalledTimes(COMPLETION_ATTEMPTS);
    expect(f.written).toEqual([]);
    expect(f.saving().some((text) => text.startsWith('delete'))).toBe(false);
  } finally {
    await f.db.destroy();
  }
});

it('[BR-WDR-07] 这行已被接手：判定结果照回，不动接手者的行，记一行日志', async () => {
  const f = fixture(false);
  try {
    expect(
      await f.idem.execute({ ...REQUEST, beforeStore: async () => REFUSED }, async () => KEPT),
    ).toMatchObject({ status: 403 });
    expect(f.logger.warn).toHaveBeenCalledExactlyOnceWith(
      { method: 'POST', path: '/v1/me/realname' },
      'idempotency_record_lost',
    );
  } finally {
    await f.db.destroy();
  }
});
