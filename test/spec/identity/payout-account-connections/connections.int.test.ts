import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createDb, destroyDb, type DB } from '@couli/db';
import {
  acquireTestRedis,
  createTestDatabase,
  type TestDatabase,
  type TestRedis,
} from '@couli/db/testing';
import { sql, type Kysely, type Transaction } from 'kysely';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
  ALIPAY_CONTEXT,
  NOW,
  block as blockAlipay,
  envelope as readEnvelope,
} from '../payout-account/kit.ts';
import {
  ALIPAY,
  BANK_CONTEXT,
  PATH,
  account,
  bankBody,
  block as blockBankCard,
  card,
  close,
  deferred,
  envelope,
  fixture,
  open,
  state,
  type Fixture,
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
let observer: Kysely<DB>;

beforeAll(async () => {
  database = await createTestDatabase();
  redis = await acquireTestRedis();
  observer = createDb({ connectionString: database.urlFor('couli_app'), max: 2 });
});

afterAll(async () => {
  try {
    if (observer) await destroyDb(observer);
  } finally {
    try {
      await redis?.stop();
    } finally {
      await database?.drop();
    }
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

async function expectPoolAvailable(kit: Kit, track: Track, slots: number) {
  const ready = deferred<void>();
  const release = deferred<void>();
  const values: number[] = [];
  const probes = Array.from({ length: slots }, () =>
    track(
      kit.db.connection().execute(async (connection) => {
        const result = await sql<{ value: number }>`SELECT 1 AS value`.execute(connection);
        values.push(result.rows[0]!.value);
        if (values.length === slots) ready.resolve();
        await release.promise;
      }),
    ),
  );
  try {
    await completes(Promise.race([ready.promise, Promise.all(probes)]), '连接池应归还全部连接');
    expect(values).toEqual(Array.from({ length: slots }, () => 1));
  } finally {
    release.resolve();
    await Promise.allSettled(probes);
  }
}

async function blockedSessions(holder: Transaction<DB>, count: number, direct = false) {
  const result = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(holder);
  const holderPid = result.rows[0]!.pid;
  const deadline = performance.now() + DEADLINE_MS;
  do {
    await sql`SELECT pg_stat_clear_snapshot()`.execute(holder);
    const { rows } = await sql<{ pid: number }>`
      SELECT pid FROM pg_stat_activity
      WHERE datname = current_database() AND application_name = ${pool.name}
        AND wait_event_type = 'Lock'
        AND CASE WHEN ${direct} THEN ${holderPid} = ANY(pg_blocking_pids(pid))
                 ELSE cardinality(pg_blocking_pids(pid)) > 0 END
    `.execute(holder);
    if (rows.length === count) return rows.map(({ pid }) => pid);
    await delay(20);
  } while (performance.now() < deadline);
  return expect.fail('对应请求应在 PostgreSQL 中等待行锁');
}

async function lockUsers(trx: Transaction<DB>, users: Fixture[]) {
  await trx
    .selectFrom('users')
    .select('id')
    .where(
      'id',
      'in',
      users.map((f) => f.uid),
    )
    .forNoKeyUpdate()
    .execute();
}

async function requestHeaders(kit: Kit, f: Fixture) {
  const { sid } = await kit.db
    .selectFrom('sessions')
    .select('sid')
    .where('app_id', '=', f.appId)
    .where('user_id', '=', f.uid)
    .where('device_id', '=', f.device.device_id)
    .executeTakeFirstOrThrow();
  const token = await kit.tokens.issueAccess({
    uid: f.uid,
    app_id: f.appId,
    device_id: f.device.device_id,
    sid,
    scp: 'full',
  });
  return {
    authorization: `Bearer ${token}`,
    'x-app-id': f.appId,
    'x-device-id': f.device.device_id,
    'x-platform': 'ios',
    'x-channel': 'appstore',
    'x-app-version': '2.0.0',
  };
}

function saveConsent(kit: Kit, headers: Awaited<ReturnType<typeof requestHeaders>>, version = 1) {
  return kit.app.inject({
    method: 'POST',
    url: '/v1/consents',
    headers: { ...headers, 'content-type': 'application/json' },
    payload: JSON.stringify({
      type: 'personalization',
      version,
      accepted: false,
      channel: 'privacy_center',
      client_at: kit.clock.now().toISOString(),
    }),
  });
}

function expectConsent(kit: Kit, response: Awaited<ReturnType<typeof saveConsent>>) {
  expect(response.statusCode, response.body).toBe(200);
  expect(response.json()).toMatchObject({ code: 0 });
  const operation = kit.document.paths['/v1/consents']!['post']!;
  const schema = operation.responses['200']!.content['application/json']!.schema;
  const validate = kit.compile({ schema, httpPart: 'body' });
  expect(validate(response.json()), JSON.stringify(validate.errors)).toBe(true);
}

function blockedHits(f: Fixture) {
  return observer
    .selectFrom('risk_hits')
    .selectAll()
    .where('app_id', '=', f.appId)
    .where('user_id', '=', f.uid)
    .orderBy('id')
    .execute();
}

function expectBlockedHit(
  kit: Kit,
  f: Fixture,
  hit: Awaited<ReturnType<typeof blockedHits>>[number],
  expected: { dimension: 'alipay' | 'bank_card'; value_hmac: string; rule_id: string },
) {
  expect(hit).toMatchObject({
    ...expected,
    app_id: f.appId,
    user_id: f.uid,
    ref_type: 'blocked_request',
    ref_id: expect.stringMatching(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    ),
    request_type: 'payout_account',
    risk_action: 'block',
    created_at: new Date(NOW),
    related_phone_hmac: kit.crypto.blindIndex('13800138000', 'users.phone'),
    related_phone_masked: '138****8000',
    amount_fen: null,
  });
  expect(Object.values(hit).map(String).join('\n')).not.toContain('13800138000');
}

it('[AC-B1-13p#1] 一条可用连接即可完成支付宝保存', async () => {
  await withPool(1, async (kit, track) => {
    const f = await fixture(kit);
    envelope(kit, await completes(track(f.submit(ALIPAY)), '支付宝保存应在时限内应答'));
    expect((await state(kit, f)).accounts).toMatchObject([
      { payout_method: 'alipay', is_current: true },
    ]);
    await expectPoolAvailable(kit, track, 1);
  });
});

it('[AC-B1-13p#2] 与连接数相同的不同用户同时保存支付宝均得到应答', async () => {
  await withPool(2, async (kit, track) => {
    const first = await fixture(kit);
    const second = await fixture(kit, { appId: first.appId });
    const requests = await observer.transaction().execute(async (trx) => {
      await lockUsers(trx, [first, second]);
      const requests = [
        track(first.submit(ALIPAY)),
        track(second.submit({ ...ALIPAY, alipay_logon_id: 'second@example.com' })),
      ];
      await blockedSessions(trx, 2);
      return requests;
    });
    const responses = await completes(Promise.all(requests), '两笔支付宝保存均应在时限内应答');
    for (const response of responses) {
      envelope(kit, response);
    }
    for (const f of [first, second]) {
      expect((await state(kit, f)).accounts).toMatchObject([
        { payout_method: 'alipay', is_current: true },
      ]);
    }
    await expectPoolAvailable(kit, track, 2);
  });
});

it('[AC-B1-13p#3] 同一用户保存支付宝和更新同意记录均得到应答', async () => {
  await withPool(2, async (kit, track) => {
    const f = await fixture(kit);
    const headers = await requestHeaders(kit, f);
    const requests = await observer.transaction().execute(async (trx) => {
      await lockUsers(trx, [f]);
      const payout = track(f.submit(ALIPAY));
      await blockedSessions(trx, 1, true);
      const consent = track(saveConsent(kit, headers));
      await blockedSessions(trx, 2);
      return [payout, consent] as const;
    });
    const writes = Promise.all(requests);
    const [payout, consent] = await completes(writes, '两项用户写入均应在时限内应答');
    envelope(kit, payout);
    expectConsent(kit, consent);
    await expectPoolAvailable(kit, track, 2);
  });
});

it('[AC-B1-13p#4] 两条连接并发保存支付宝均被名单拒绝，原键原令牌再命中仍新增一条记录', async () => {
  await withPool(2, async (kit, track) => {
    const first = await fixture(kit);
    const second = await fixture(kit, { appId: first.appId });
    const secondBody = { ...ALIPAY, alipay_logon_id: 'second@example.com' };
    await account(kit, first);
    await account(kit, second, 'previous-second@example.com');
    await blockAlipay(kit, first, ALIPAY.alipay_logon_id);
    await blockAlipay(kit, second, secondBody.alipay_logon_id);
    const firstBefore = await state(kit, first);
    const secondBefore = await state(kit, second);
    const key = randomUUID();
    const token = await first.stepUp('payout_account_change', ALIPAY);
    const submit = () => track(first.submit(ALIPAY, key, token));
    const requests = await observer.transaction().execute(async (trx) => {
      await lockUsers(trx, [first, second]);
      const requests = [submit(), track(second.submit(secondBody))];
      await blockedSessions(trx, 2);
      return requests;
    });
    const responses = await completes(Promise.all(requests), '两笔名单拒绝均应在时限内应答');
    for (const response of responses) envelope(kit, response, 44001);
    expect(await state(kit, first)).toEqual(firstBefore);
    expect(await state(kit, second)).toEqual(secondBefore);
    expect(await first.idempotency(key)).toEqual([]);
    const firstHits = await blockedHits(first);
    const secondHits = await blockedHits(second);
    expect(firstHits).toHaveLength(1);
    expect(secondHits).toHaveLength(1);
    const firstExpected = {
      dimension: 'alipay',
      value_hmac: kit.crypto.blindIndex(ALIPAY.alipay_logon_id, ALIPAY_CONTEXT),
      rule_id: 'BLACKLIST_ALIPAY',
    } as const;
    expectBlockedHit(kit, first, firstHits[0]!, firstExpected);
    expectBlockedHit(kit, second, secondHits[0]!, {
      dimension: 'alipay',
      value_hmac: kit.crypto.blindIndex(secondBody.alipay_logon_id, ALIPAY_CONTEXT),
      rule_id: 'BLACKLIST_ALIPAY',
    });

    envelope(kit, await completes(submit(), '原键原令牌再次命中应在时限内应答'), 44001);
    expect(await state(kit, first)).toEqual(firstBefore);
    expect(await first.idempotency(key)).toEqual([]);
    const repeatedHits = await blockedHits(first);
    expect(repeatedHits).toHaveLength(2);
    expect(repeatedHits[0]).toEqual(firstHits[0]);
    expectBlockedHit(kit, first, repeatedHits[1]!, firstExpected);
    expect(repeatedHits[1]!.ref_id).not.toBe(firstHits[0]!.ref_id);
    expect(await blockedHits(second)).toEqual(secondHits);
    expect(await state(kit, second)).toEqual(secondBefore);
    await expectPoolAvailable(kit, track, 2);
  });
});

it('[AC-B1-13p#5] 绑卡繁忙时及时应答，保留查询能力，拒绝后原键原令牌可再用', async () => {
  await withPool(3, async (kit, track) => {
    const reader = await fixture(kit);
    const headers = await requestHeaders(kit, reader);
    const requests: {
      f: Fixture;
      key: string;
      submit: () => ReturnType<Fixture['submit']>;
    }[] = [];
    for (let i = 0; i < 12; i++) {
      const f = await fixture(kit);
      const body = bankBody(card(i + 1));
      const key = randomUUID();
      const token = await f.stepUp('payout_account_change', body);
      requests.push({ f, key, submit: () => track(f.submit(body, key, token)) });
    }

    const release = deferred<'match'>();
    const verifying = deferred<void>();
    const refused = deferred<void>();
    kit.verify.mockImplementation(() => {
      verifying.resolve();
      return release.promise;
    });
    const results = track(
      completes(
        Promise.all(
          requests.map(async (request) => {
            const response = await request.submit();
            if (response.statusCode === 429) refused.resolve();
            return { ...request, response };
          }),
        ),
        '并发绑卡均应在时限内应答',
      ),
    );
    try {
      await completes(Promise.all([verifying.promise, refused.promise]), '核验期间应给出繁忙应答');
      const probe = track(kit.app.inject({ method: 'GET', url: PATH, headers }));
      readEnvelope(kit, await completes(probe, '绑卡核验期间应仍可查询收款账号'));
    } finally {
      release.resolve('match');
    }

    let rejected = 0;
    let accepted = 0;
    for (const { f, key, response, submit } of await results) {
      if (response.statusCode !== 429) {
        accepted++;
        envelope(kit, response);
        expect(await f.attempts()).toMatchObject([{ idempotency_key: key, status: 'matched' }]);
        continue;
      }
      rejected++;
      const operation = kit.document.paths[PATH]!['put']!;
      const schema = operation.responses['429']!.content['application/json']!.schema;
      const validate = kit.compile({ schema, httpPart: 'body' });
      const body = response.json();
      expect(body).toMatchObject({ code: 42901 });
      expect(validate(body), JSON.stringify(validate.errors)).toBe(true);
      const { headers } = response as typeof response & { headers?: Record<string, unknown> };
      expect(String(headers?.['retry-after'])).toMatch(/^[1-9]\d*$/);
      expect(await f.attempts()).toEqual([]);
      expect(await f.idempotency(key)).toEqual([]);
      expect(await state(kit, f)).toEqual({ accounts: [], changes: [] });
      envelope(kit, await completes(submit(), '繁忙应答后原键原令牌应能完成绑卡'));
      expect(await f.attempts()).toMatchObject([{ idempotency_key: key, status: 'matched' }]);
    }
    expect(accepted).toBeGreaterThan(0);
    expect(rejected).toBeGreaterThan(0);
    expect(kit.verify).toHaveBeenCalledTimes(requests.length);
    await expectPoolAvailable(kit, track, 3);
  });
});

it('[AC-B1-13p#6] 核验后保存被拒时保留一致结果，同一用户的其他写入也能完成', async () => {
  await withPool(3, async (kit, track) => {
    const f = await fixture(kit);
    await account(kit, f);
    const before = await state(kit, f);
    const headers = await requestHeaders(kit, f);
    const key = randomUUID();
    const verifying = deferred<void>();
    const answer = deferred<'match'>();
    kit.verify.mockImplementation(() => {
      verifying.resolve();
      return answer.promise;
    });
    const payout = track(f.submit(bankBody(), key));
    try {
      await completes(verifying.promise, '绑卡应进入供应商核验');
      await blockBankCard(kit, f);
      const consents = await observer.transaction().execute(async (trx) => {
        await lockUsers(trx, [f]);
        answer.resolve('match');
        await blockedSessions(trx, 1, true);
        const consents = [track(saveConsent(kit, headers)), track(saveConsent(kit, headers, 2))];
        await blockedSessions(trx, 3);
        return consents;
      });
      const [response, ...others] = await completes(
        Promise.all([payout, ...consents] as const),
        '保存拒绝和同一用户的其他写入均应在时限内应答',
      );
      envelope(kit, response, 44001);
      for (const consent of others) expectConsent(kit, consent);
      expect(await f.attempts()).toMatchObject([
        { idempotency_key: key, status: 'matched', resolved_at: expect.any(Date) },
      ]);
      expect(await state(kit, f)).toEqual(before);
      expect(await f.idempotency(key)).toEqual([]);
      const hits = await blockedHits(f);
      expect(hits).toHaveLength(1);
      expectBlockedHit(kit, f, hits[0]!, {
        dimension: 'bank_card',
        value_hmac: kit.crypto.blindIndex(card(), BANK_CONTEXT),
        rule_id: 'BLACKLIST_BANK_CARD',
      });
      await expectPoolAvailable(kit, track, 3);
    } finally {
      answer.resolve('match');
    }
  });
});

it.each([
  {
    title: '[AC-B1-13p#7] 保存连接断开后保留一致结果并供同键重放',
    answer: 'match',
    status: 'matched',
    code: 0,
  },
  {
    title: '[AC-B1-13p#8] 保存连接断开后保留不一致结果并供同键重放',
    answer: 'mismatch',
    status: 'mismatched',
    code: 30307,
  },
] as const)('$title', async ({ answer, status, code }) => {
  await withPool({ max: 4, useDefault: true }, async (kit, track) => {
    const f = await fixture(kit);
    const key = randomUUID();
    const token = await f.stepUp();
    const verifying = deferred<void>();
    const reply = deferred<typeof answer>();
    kit.verify.mockImplementation(() => {
      verifying.resolve();
      return reply.promise;
    });
    const pending = track(f.submit(bankBody(), key, token));
    try {
      await completes(verifying.promise, '绑卡应进入供应商核验');
      await observer.transaction().execute(async (trx) => {
        await trx
          .selectFrom('payout_account_verify_attempts')
          .select('id')
          .where('app_id', '=', f.appId)
          .where('user_id', '=', f.uid)
          .where('idempotency_key', '=', key)
          .forNoKeyUpdate()
          .executeTakeFirstOrThrow();
        reply.resolve(answer);
        const [pid] = await blockedSessions(trx, 1, true);
        const { rows } = await sql<{ ended: boolean }>`
          SELECT pg_terminate_backend(${pid!}, 2000) AS ended
        `.execute(trx);
        expect(rows[0]?.ended).toBe(true);
      });
      await completes(pending, '核验结果提交中断后，原请求应在时限内应答');
      expect(await f.attempts()).toMatchObject([
        { idempotency_key: key, status, resolved_at: expect.any(Date) },
      ]);
      const retry = track(f.submit(bankBody(), key, token));
      const replay = await completes(retry, '同键重放应使用已有核验结果');
      envelope(kit, replay, code);
      expect(await f.attempts()).toHaveLength(1);
      expect(kit.verify).toHaveBeenCalledTimes(1);
      expect(kit.query).not.toHaveBeenCalled();
      const accounts = (await state(kit, f)).accounts;
      if (code === 0) {
        expect(accounts).toMatchObject([{ payout_method: 'bank_card', is_current: true }]);
      } else {
        expect(accounts).toEqual([]);
      }
    } finally {
      reply.resolve(answer);
    }
  });
});
