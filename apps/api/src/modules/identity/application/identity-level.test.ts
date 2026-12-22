import type { DB } from '@couli/db';
import { Kysely, PostgresDialect, type PostgresPool } from 'kysely';
import { expect, it, vi } from 'vitest';
import {
  FixedClock,
  createIdempotency,
  registerIdempotencyPostMissCheck,
} from '../../platform/index.ts';
import { RiskModule } from '../../risk/index.ts';
import {
  createDefaultRealnameStatusReader,
  createIdentityLevelChecks,
  identityLevelRefusal,
  type RealnameStatusReader,
} from './identity-level.ts';

const PAYOUT = '/v1/me/payout-account';
const principal = {
  app_id: 'couli',
  uid: '0199a3b4-5c6d-7e8f-9a0b-000000000001',
  sid: '0199a3b4-5c6d-7e8f-9a0b-000000000002',
  device_id: '0199a3b4-5c6d-7e8f-9a0b-000000000003',
  scp: 'full' as const,
};

// A scripted driver: answers the users read with the given rows, no PG connection.
function scriptedDb(rows: unknown[]) {
  const queries: string[] = [];
  const client = {
    release: () => undefined,
    async query(text: string) {
      queries.push(text);
      return { command: 'SELECT', rowCount: rows.length, rows };
    },
  };
  const pool = { connect: async () => client, end: async () => undefined, options: {} };
  const db = new Kysely<DB>({
    dialect: new PostgresDialect({ pool: pool as unknown as PostgresPool }),
  });
  return { db, queries };
}

function context(method: string, url: string, withPrincipal = true) {
  const request = {
    id: 'trace',
    method,
    headers: {},
    routeOptions: { url },
    ...(withPrincipal ? { principal } : {}),
  };
  return { switchToHttp: () => ({ getRequest: () => request }) };
}

it('[BR-ID-01] phone before realname; only phone / realname levels are judged', () => {
  expect(
    identityLevelRefusal({ required: 'phone', phoneBound: false, realnameStatus: 'verified' }),
  ).toBe(10005);
  expect(
    identityLevelRefusal({ required: 'realname', phoneBound: false, realnameStatus: 'verified' }),
  ).toBe(10005);
  expect(
    identityLevelRefusal({ required: 'realname', phoneBound: true, realnameStatus: 'failed' }),
  ).toBe(30304);
  expect(
    identityLevelRefusal({ required: 'realname', phoneBound: true, realnameStatus: 'verified' }),
  ).toBeNull();
  expect(
    identityLevelRefusal({ required: 'admin', phoneBound: false, realnameStatus: 'none' }),
  ).toBeNull();
});

it('[BR-ID-01] the guard judges a realname GET from the database: no row → 10005, bound → port decides', async () => {
  const read = vi.fn<RealnameStatusReader['read']>(async () => 'none');
  const missing = scriptedDb([]);
  await expect(
    createIdentityLevelChecks({ db: missing.db, realname: { read } }).guard.canActivate(
      context('GET', PAYOUT),
    ),
  ).rejects.toMatchObject({ code: 10005, statusCode: 403 });
  expect(read).not.toHaveBeenCalled();
  const bound = scriptedDb([{ phone_hmac: 'a'.repeat(64) }]);
  await expect(
    createIdentityLevelChecks({ db: bound.db, realname: { read } }).guard.canActivate(
      context('GET', PAYOUT),
    ),
  ).rejects.toMatchObject({ code: 30304, statusCode: 422 });
  read.mockResolvedValueOnce('verified');
  await expect(
    createIdentityLevelChecks({ db: bound.db, realname: { read } }).guard.canActivate(
      context('GET', PAYOUT),
    ),
  ).resolves.toBe(true);
  expect(bound.queries).toHaveLength(2);
  await missing.db.destroy();
  await bound.db.destroy();
});

it('[BR-ID-01] the guard fails closed: no database → 50001, no principal → 10005', async () => {
  const read = vi.fn<RealnameStatusReader['read']>(async () => 'verified');
  const checks = createIdentityLevelChecks({ db: null, realname: { read } });
  await expect(checks.guard.canActivate(context('GET', PAYOUT))).rejects.toMatchObject({
    code: 50001,
    statusCode: 500,
  });
  await expect(checks.guard.canActivate(context('GET', PAYOUT, false))).rejects.toMatchObject({
    code: 10005,
  });
});

it('[BR-ID-01] skipped: idempotent, agent, login-level and unknown routes; post-miss outside HTTP', async () => {
  const read = vi.fn<RealnameStatusReader['read']>(async () => 'verified');
  const checks = createIdentityLevelChecks({ db: null, realname: { read } });
  for (const [method, url] of [
    ['PUT', PAYOUT],
    ['GET', '/v1/me'],
    ['POST', '/v1/agent/sessions'],
    ['GET', '/nowhere'],
  ] as const) {
    await expect(checks.guard.canActivate(context(method, url))).resolves.toBe(true);
  }
  await expect(
    checks.postMiss({
      appId: 'couli',
      actor: { userId: principal.uid, deviceId: null, phoneHmac: null },
      method: 'PUT',
      path: PAYOUT,
      key: 'k',
      body: {},
      traceId: 't',
    }),
  ).resolves.toBeUndefined();
  expect(read).not.toHaveBeenCalled();
});

it('[BR-ID-01] the default real-name reader reads none without touching the handle', async () => {
  const handle = {} as Kysely<DB>;
  await expect(
    createDefaultRealnameStatusReader().read(handle, { app_id: 'couli', user_id: principal.uid }),
  ).resolves.toBe('none');
});

/** PUT payout-account through the real claim; `account` is what its users row lock finds. */
async function claimed(account: { stage?: string; reason?: string; lockError?: string }) {
  const statements: string[] = [];
  const client = {
    release: () => undefined,
    async query(text: string) {
      statements.push(text);
      let rows: unknown[] = [];
      if (text.includes('pg_try_advisory_xact_lock')) rows = [{ acquired: true }];
      else if (text.includes('current_setting')) rows = [{ value: '0' }];
      else if (text.includes('for no key update')) {
        if (account.lockError !== undefined) {
          throw Object.assign(new Error('scripted'), { code: account.lockError });
        }
        rows = [{ id: principal.uid }];
      } else if (text.includes('"deletion_requests"')) {
        const status = account.stage === 'done' ? 'deleted' : 'normal';
        rows = [{ id: principal.uid, status, request_status: account.stage ?? null }];
      } else if (text.includes('"deleted_reason"')) rows = [{ deleted_reason: account.reason }];
      else if (text.includes('"phone_hmac"')) rows = [{ phone_hmac: 'a'.repeat(64) }];
      else if (text.startsWith('insert')) {
        rows = [{ id: 1n, created_at: new Date(), ownership_created_at: '2031-01-01T00:00:00Z' }];
      } else if (text.startsWith('update')) rows = [{ id: 1n }];
      return { command: 'SELECT', rowCount: rows.length, rows };
    },
  };
  const pool = { connect: async () => client, end: async () => undefined, options: {} };
  const db = new Kysely<DB>({
    dialect: new PostgresDialect({ pool: pool as unknown as PostgresPool }),
  }).withSchema('app');
  const idempotency = createIdempotency({
    db,
    clock: new FixedClock('2031-01-01T00:00:00Z'),
    logger: { warn: vi.fn() },
  });
  const checks = createIdentityLevelChecks({ db: null, realname: { read: async () => 'none' } });
  registerIdempotencyPostMissCheck(idempotency, checks.postMiss);
  const request = context('PUT', PAYOUT).switchToHttp().getRequest();
  const inScope = vi.spyOn(RiskModule, 'httpRequestInScope').mockReturnValue(request);
  const business = vi.fn();
  const answer = await idempotency
    .executeInTransaction(
      {
        appId: principal.app_id,
        actor: { userId: principal.uid, deviceId: null, phoneHmac: null },
        method: 'PUT',
        path: PAYOUT,
        key: 'unit-key-0001',
        body: {},
        traceId: 'trace',
      },
      business,
    )
    .then(
      (response): unknown => JSON.parse(response.body),
      (error: { getResponse?: () => unknown; code?: number }) =>
        error.getResponse?.() ?? { code: error.code },
    )
    .finally(() => inScope.mockRestore());
  await db.destroy();
  expect(business).not.toHaveBeenCalled();
  return { answer, statements, stored: statements.some((text) => text.startsWith('update')) };
}

it.each([
  ['冷静期内', { stage: 'cooling' }, { code: 10007, data: { stage: 'cooling' } }],
  [
    '注销完成',
    { stage: 'done', reason: 'account_deleted' },
    { code: 10007, data: { stage: 'processing' } },
  ],
  ['已并入另一账号', { stage: 'done', reason: 'merged' }, { code: 10002 }],
])(
  '[BR-ID-01][BR-ID-27][BR-ID-06] 未实名、此时账号%s：先锁本人 users 行再按账号状态答复，不保存 30304',
  async (_label, account, answer) => {
    const f = await claimed(account);
    expect(f.answer).toMatchObject(answer);
    expect(f.stored).toBe(false);
    const locked = f.statements.findIndex((text) => text.includes('for no key update'));
    expect(locked).toBeGreaterThanOrEqual(0);
    expect(f.statements.findIndex((text) => text.includes('"deletion_requests"'))).toBeGreaterThan(
      locked,
    );
  },
);

it('[BR-ID-01] 未实名、账号正常：锁内判过后照旧回 30304 并随键保存', async () => {
  const f = await claimed({});
  expect(f.answer).toMatchObject({ code: 30304 });
  expect(f.stored).toBe(true);
  expect(f.statements.filter((text) => text.includes('for no key update'))).toHaveLength(1);
});

it('[BR-ID-01] 未实名、等不到 users 行锁：回 40901 不保存，原键可再用；加锁出错：50001', async () => {
  const busy = await claimed({ lockError: '55P03' });
  expect(busy.answer).toMatchObject({ code: 40901 });
  expect(busy.stored).toBe(false);
  const failed = await claimed({ lockError: 'XX000' });
  expect(failed.answer).toEqual({ code: 50001 });
  expect(failed.stored).toBe(false);
});
