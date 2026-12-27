// Unit tests of the step-up gate (B1-34h; B1-18l: 08 BR-ID-34 sudo window and strict tokens) over
// a minimal in-memory Redis double that applies the claim script by its effect (claim, binding)
// and an in-memory admin session store. `keepAlive` stands for the admin entry's token check, which
// records every checked request on the session before the guard runs.
import { randomUUID } from 'node:crypto';
import { HttpException } from '@nestjs/common';
import { expect, it, vi } from 'vitest';
import {
  FixedClock,
  RequestRejection,
  type RedisNamespace,
  type RedisScriptOptions,
} from '../../platform/index.ts';
import type { AdminRevocations } from '../infra/admin-revocations.ts';
import type { AdminSessions, SessionRecord } from '../infra/admin-sessions.ts';
import { adminUnauthenticated } from './admin-check.ts';
import {
  createAdminStepUpGate,
  createAdminStepUpTokens,
  type AdminStepUpGateRequest,
} from './permission-guard.ts';

/** The double also records which of its calls ran (get / set / eval), in order. */
function memoryRedis(onClaim?: () => void): RedisNamespace & { readonly calls: string[] } {
  const data = new Map<string, string>();
  const calls: string[] = [];
  return {
    calls,
    get: (key) => {
      calls.push('get');
      return Promise.resolve(data.get(key) ?? null);
    },
    set: (key, value) => {
      calls.push('set');
      data.set(key, value);
      return Promise.resolve();
    },
    eval: (script: string, options: RedisScriptOptions) => {
      calls.push('eval');
      const [first, second, third] = options.keys;
      if (script.includes("'NX'")) {
        onClaim?.();
        if (!data.has(first!)) return Promise.resolve(0);
        const [operationId, bind] = options.args;
        const bound = third === undefined ? undefined : data.get(third);
        if (bound !== undefined && bound !== operationId) return Promise.resolve(-1);
        if (data.has(second!)) return Promise.resolve(0);
        data.set(second!, '1');
        if (bind === '1' && bound === undefined && third !== undefined) {
          data.set(third, operationId!);
        }
        return Promise.resolve(1);
      }
      data.delete(first!);
      return Promise.resolve(1);
    },
  };
}

function memorySessions(): AdminSessions & { readonly records: Map<string, SessionRecord> } {
  const records = new Map<string, SessionRecord>();
  return {
    records,
    create: async (id, record) => {
      records.set(id, record);
    },
    read: async (id) => records.get(id),
    touch: async (id, record) => {
      if (!records.has(id)) return false;
      records.set(id, { ...records.get(id), ...record });
      return true;
    },
    markSecondFactor: async (id, atMs) => {
      const record = records.get(id);
      if (record === undefined) return false;
      if ((record.secondFactorAtMs ?? 0) < atMs) {
        records.set(id, { ...record, secondFactorAtMs: atMs });
      }
      return true;
    },
    revoke: async (id) => {
      records.delete(id);
    },
  };
}

const MINUTE = 60_000;

function setup(voidedAt: () => number | null = () => null, onClaim?: () => void) {
  const clock = new FixedClock('2026-10-09T02:00:00.000Z');
  const redis = memoryRedis(onClaim);
  const sessions = memorySessions();
  const revocations: AdminRevocations = {
    voidBefore: async () => undefined,
    voidedAt: async () => voidedAt(),
  };
  const principal = { appId: 'couli', adminId: randomUUID(), sessionId: randomUUID() };
  const nowMs = clock.now().getTime();
  sessions.records.set(principal.sessionId, {
    adminId: principal.adminId,
    appId: principal.appId,
    expiresAtMs: nowMs + 8 * 60 * MINUTE,
    lastSeenMs: nowMs,
    secondFactorAtMs: nowMs,
  });
  return {
    clock,
    principal,
    /** The session's admin_token issuance (iat × 1000; the record's expiry minus 8 hours). */
    issuedAtMs: nowMs,
    redis,
    revocations,
    sessions,
    tokens: createAdminStepUpTokens({ clock, redis }),
    gate: createAdminStepUpGate({ clock, redis, revocations, sessions }),
  };
}

type Setup = ReturnType<typeof setup>;

/** A request that passed the admin token check now (its lastSeen moves to the Clock). */
function keepAlive(s: Setup): void {
  const record = s.sessions.records.get(s.principal.sessionId)!;
  s.sessions.records.set(s.principal.sessionId, {
    ...record,
    lastSeenMs: s.clock.now().getTime(),
  });
}

const SUCCESS = { statusCode: 200, body: { code: 0 } };

function attempt(
  s: Setup,
  patch: Partial<AdminStepUpGateRequest> & { token?: string } = {},
): AdminStepUpGateRequest {
  const { token, ...rest } = patch;
  return {
    principal: s.principal,
    tier: 'strict',
    operationId: 'adminSaveAdminPermissions',
    headers: token === undefined ? {} : { 'x-step-up-token': token },
    traceId: 't',
    ...rest,
  };
}

async function refusal(promise: Promise<unknown>): Promise<unknown> {
  const error = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(HttpException);
  return (error as HttpException).getResponse();
}

/** The admin entry's own 401 / 10001 for a session it refuses (same constructor, same text). */
async function expectUnauthenticated(promise: Promise<unknown>): Promise<void> {
  const error = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(RequestRejection);
  const entry = adminUnauthenticated();
  expect(error).toMatchObject({ code: 10001, statusCode: 401, message: entry.message });
  expect(entry).toMatchObject({ code: 10001, statusCode: 401 });
}

it('[AC-B1-34h] strict needs a token of the caller whatever its method, consumed on success only', async () => {
  const s = setup();
  const business = vi.fn(async () => SUCCESS);
  expect(await refusal(s.gate.run(attempt(s), business))).toMatchObject({
    code: 10003,
    data: { tier: 'strict' },
  });
  const sms = await s.tokens.issue({ ...s.principal, tier: 'sms' });
  await expect(s.gate.run(attempt(s, { token: sms.step_up_token }), business)).resolves.toBe(
    SUCCESS,
  );
  await refusal(s.gate.run(attempt(s, { token: sms.step_up_token }), business));
  const totp = await s.tokens.issue({ ...s.principal, tier: 'totp' });
  await expect(s.gate.run(attempt(s, { token: totp.step_up_token }), business)).resolves.toBe(
    SUCCESS,
  );
  expect(business).toHaveBeenCalledTimes(2);
});

it('[AC-B1-34h] a step-up token issued before the account voided its credentials is refused', async () => {
  let voided: number | null = null;
  const s = setup(() => voided);
  // No session store: only the token's own issuance is judged (with one, the voided session is
  // refused first, 401 / 10001: [AC-B1-18l-UNIT#21]).
  const gate = createAdminStepUpGate({
    clock: s.clock,
    redis: s.redis,
    revocations: s.revocations,
  });
  const grant = await s.tokens.issue({ ...s.principal, tier: 'totp' });
  voided = s.clock.now().getTime() + 1;
  const business = vi.fn(async () => SUCCESS);
  expect(
    await refusal(gate.run(attempt(s, { token: grant.step_up_token }), business)),
  ).toMatchObject({ code: 10003, data: { tier: 'strict' } });
  expect(business).not.toHaveBeenCalled();
});

it('[AC-B1-18l-UNIT#2] strict binds the token to the first operation that claims it; a definite refusal keeps it for that operation only', async () => {
  const s = setup();
  const grant = await s.tokens.issue({ ...s.principal, tier: 'totp' });
  const token = grant.step_up_token;
  const refused = { statusCode: 409, body: { code: 20902 } };
  expect(await s.gate.run(attempt(s, { token }), async () => refused)).toBe(refused);
  const other = vi.fn(async () => SUCCESS);
  expect(
    await refusal(s.gate.run(attempt(s, { token, operationId: 'adminCreateAdjustment' }), other)),
  ).toMatchObject({ code: 10003, data: { tier: 'strict' } });
  // Outside the sudo window (its start moved back), the bound token does not serve sudo either.
  const record = s.sessions.records.get(s.principal.sessionId)!;
  s.sessions.records.set(s.principal.sessionId, {
    ...record,
    secondFactorAtMs: s.clock.now().getTime() - 181 * MINUTE,
  });
  expect(
    await refusal(
      s.gate.run(attempt(s, { token, tier: 'sudo', operationId: 'adminRevealUserField' }), other),
    ),
  ).toMatchObject({ code: 10003, data: { tier: 'sudo' } });
  expect(other).not.toHaveBeenCalled();
});

it('[AC-B1-18l-UNIT#3] code 0 with outcome rejected releases the token; the next success consumes it', async () => {
  const s = setup();
  const grant = await s.tokens.issue({ ...s.principal, tier: 'totp' });
  const request = attempt(s, { token: grant.step_up_token, operationId: 'adminCreatePayoutBatch' });
  const rejected = { statusCode: 200, body: { code: 0, data: { outcome: 'rejected' } } };
  expect(await s.gate.run(request, async () => rejected)).toBe(rejected);
  const executed = { statusCode: 200, body: { code: 0, data: { outcome: 'executed' } } };
  expect(await s.gate.run(request, async () => executed)).toBe(executed);
  await refusal(s.gate.run(request, async () => SUCCESS));
});

it('[AC-B1-18l-UNIT#4] sudo runs without a token for 180 minutes from the last second factor, then needs one and restarts the window', async () => {
  const s = setup();
  const sudo = { tier: 'sudo', operationId: 'adminRevealUserField' } as const;
  const business = vi.fn(async () => SUCCESS);
  s.clock.advanceMs(180 * MINUTE - 1);
  keepAlive(s);
  expect(await s.gate.run(attempt(s, sudo), business)).toBe(SUCCESS);
  s.clock.advanceMs(1);
  keepAlive(s);
  expect(await refusal(s.gate.run(attempt(s, sudo), business))).toMatchObject({
    code: 10003,
    data: { tier: 'sudo' },
  });
  const grant = await s.tokens.issue({ ...s.principal, tier: 'sms' });
  expect(await s.gate.run(attempt(s, { ...sudo, token: grant.step_up_token }), business)).toBe(
    SUCCESS,
  );
  expect(s.sessions.records.get(s.principal.sessionId)?.secondFactorAtMs).toBe(
    s.clock.now().getTime(),
  );
  expect(await s.gate.run(attempt(s, sudo), business)).toBe(SUCCESS);
  expect(business).toHaveBeenCalledTimes(3);
});

it('[AC-B1-18l-UNIT#5] a session record without the second-factor instant counts from its issuance; no record is refused 401 / 10001, no session store means outside the window', async () => {
  const s = setup();
  const record = s.sessions.records.get(s.principal.sessionId)!;
  const { secondFactorAtMs, ...older } = record;
  void secondFactorAtMs;
  s.sessions.records.set(s.principal.sessionId, older);
  const sudo = { tier: 'sudo', operationId: 'adminRevealUserField' } as const;
  s.clock.advanceMs(179 * MINUTE);
  keepAlive(s);
  expect(await s.gate.run(attempt(s, sudo), async () => SUCCESS)).toBe(SUCCESS);
  s.clock.advanceMs(2 * MINUTE);
  keepAlive(s);
  await refusal(s.gate.run(attempt(s, sudo), async () => SUCCESS));
  const unknown = attempt(s, { ...sudo, principal: { ...s.principal, sessionId: randomUUID() } });
  await expectUnauthenticated(s.gate.run(unknown, async () => SUCCESS));
  const detached = createAdminStepUpGate({ clock: s.clock, redis: memoryRedis() });
  await refusal(detached.run(attempt(s, sudo), async () => SUCCESS));
});

it('[AC-B1-34t-UNIT#1] the former tier words without an operationId still run, as strict and unbound', async () => {
  const s = setup();
  const grant = await s.tokens.issue({ ...s.principal, tier: 'totp' });
  const legacy: AdminStepUpGateRequest = {
    principal: s.principal,
    tier: 'totp',
    headers: { 'x-step-up-token': grant.step_up_token },
    traceId: 't',
  };
  const refused = { statusCode: 409, body: { code: 20902 } };
  expect(await s.gate.run(legacy, async () => refused)).toBe(refused);
  // Not bound: the same token still serves a listed strict operation afterwards.
  expect(await s.gate.run(attempt(s, { token: grant.step_up_token }), async () => SUCCESS)).toBe(
    SUCCESS,
  );
  expect(await refusal(s.gate.run({ ...legacy, headers: {} }, async () => SUCCESS))).toMatchObject({
    code: 10003,
    data: { tier: 'strict' },
  });
});

const SUDO = { tier: 'sudo', operationId: 'adminRevealUserField' } as const;
const STRICT = { tier: 'strict', operationId: 'adminSaveAdminPermissions' } as const;

/** Moves the session to the point its absolute expiry has just passed (kept active till then). */
function pastAbsoluteExpiry(s: Setup): void {
  const record = s.sessions.records.get(s.principal.sessionId)!;
  s.sessions.records.set(s.principal.sessionId, {
    ...record,
    expiresAtMs: s.clock.now().getTime() + MINUTE,
  });
  s.clock.advanceMs(MINUTE);
  keepAlive(s);
}

/** Thirty minutes without a checked request: well inside the 8 hours and the 180-minute window. */
function pastIdlePeriod(s: Setup): void {
  s.clock.advanceMs(30 * MINUTE);
}

it('[AC-B1-18l-UNIT#11] a session past its idle period or its absolute expiry answers 401 / 10001 for sudo and strict though a valid token is sent: no token is read or claimed and the operation does not run', async () => {
  const business = vi.fn(async () => SUCCESS);
  const expiries = { idle: pastIdlePeriod, absolute: pastAbsoluteExpiry } as const;
  for (const [kind, expire] of Object.entries(expiries)) {
    for (const operation of [SUDO, STRICT]) {
      const claims = vi.fn();
      const s = setup(undefined, claims);
      expire(s);
      // Issued after the expiry, so the token itself is valid for its 5 minutes.
      const grant = await s.tokens.issue({ ...s.principal, tier: 'totp' });
      const token = grant.step_up_token;
      s.redis.calls.length = 0;
      await expectUnauthenticated(s.gate.run(attempt(s, { ...operation, token }), business));
      expect(s.redis.calls, `${kind} ${operation.tier}`).toEqual([]);
      expect(claims).not.toHaveBeenCalled();
      expect(business).not.toHaveBeenCalled();
      // The token was not taken: once the session is live again (outside the sudo window) it
      // serves the operation once.
      const record = s.sessions.records.get(s.principal.sessionId)!;
      const nowMs = s.clock.now().getTime();
      s.sessions.records.set(s.principal.sessionId, {
        ...record,
        expiresAtMs: nowMs + 8 * 60 * MINUTE,
        lastSeenMs: nowMs,
        secondFactorAtMs: nowMs - 181 * MINUTE,
      });
      expect(await s.gate.run(attempt(s, { ...operation, token }), business)).toBe(SUCCESS);
      expect(claims).toHaveBeenCalledTimes(1);
      business.mockClear();
    }
  }
});

it('[AC-B1-18l-UNIT#17] up to the expiry the session is judged live (sudo window, strict token); the instant it passes, 401 / 10001', async () => {
  const business = vi.fn(async () => SUCCESS);
  // Idle: one millisecond before thirty minutes without a checked request.
  const idle = setup();
  idle.clock.advanceMs(30 * MINUTE - 1);
  expect(await idle.gate.run(attempt(idle, SUDO), business)).toBe(SUCCESS);
  const idleGrant = await idle.tokens.issue({ ...idle.principal, tier: 'totp' });
  const idleStrict = attempt(idle, { ...STRICT, token: idleGrant.step_up_token });
  expect(await idle.gate.run(idleStrict, business)).toBe(SUCCESS);
  idle.clock.advanceMs(1);
  await expectUnauthenticated(idle.gate.run(attempt(idle, SUDO), business));
  await expectUnauthenticated(idle.gate.run(attempt(idle, STRICT), business));
  // Absolute expiry: kept active, one millisecond before the 8 hours are over.
  const late = setup();
  const record = late.sessions.records.get(late.principal.sessionId)!;
  late.sessions.records.set(late.principal.sessionId, {
    ...record,
    expiresAtMs: late.clock.now().getTime() + MINUTE,
  });
  late.clock.advanceMs(MINUTE - 1);
  keepAlive(late);
  expect(await late.gate.run(attempt(late, SUDO), business)).toBe(SUCCESS);
  late.clock.advanceMs(1);
  keepAlive(late);
  await expectUnauthenticated(late.gate.run(attempt(late, SUDO), business));
  await expectUnauthenticated(late.gate.run(attempt(late, STRICT), business));
  expect(business).toHaveBeenCalledTimes(3);
});

it('[AC-B1-18l-UNIT#18] no session store (a direct use of the gate): sudo and strict take the token path as before, a voided account included', async () => {
  for (const voids of [false, true]) {
    for (const operation of [SUDO, STRICT]) {
      let voided: number | null = null;
      const s = setup(() => voided);
      const gate = createAdminStepUpGate({
        clock: s.clock,
        redis: s.redis,
        revocations: s.revocations,
      });
      const principal = { ...s.principal, issuedAtMs: s.issuedAtMs };
      s.clock.advanceMs(MINUTE);
      // A voiding instant after the session's issuance changes nothing without a session store:
      // only the token's own issuance is judged (the token below is issued at the instant).
      if (voids) voided = s.clock.now().getTime();
      const label = `${voids ? 'voided' : 'not voided'} ${operation.tier}`;
      const business = vi.fn(async () => SUCCESS);
      expect(
        await refusal(gate.run(attempt(s, { ...operation, principal }), business)),
        label,
      ).toMatchObject({ code: 10003, data: { tier: operation.tier } });
      const grant = await s.tokens.issue({ ...s.principal, tier: 'totp' });
      const token = grant.step_up_token;
      expect(await gate.run(attempt(s, { ...operation, principal, token }), business), label).toBe(
        SUCCESS,
      );
      expect(
        await refusal(gate.run(attempt(s, { ...operation, principal, token }), business)),
        `${label} consumed`,
      ).toMatchObject({ code: 10003, data: { tier: operation.tier } });
      expect(business).toHaveBeenCalledTimes(1);
    }
  }
});

/** A sudo request in its window without a token and a strict one with a valid token. */
async function bothTiers(
  s: Setup,
): Promise<readonly [AdminStepUpGateRequest, AdminStepUpGateRequest]> {
  const grant = await s.tokens.issue({ ...s.principal, tier: 'totp' });
  const principal = { ...s.principal, issuedAtMs: s.issuedAtMs };
  return [
    attempt(s, { ...SUDO, principal }),
    attempt(s, { ...STRICT, principal, token: grant.step_up_token }),
  ];
}

/** 401 / 10001 with no read or write of the step-up Redis and without running the operation. */
async function refusedUntouched(
  s: Setup,
  request: AdminStepUpGateRequest,
  label: string,
): Promise<void> {
  const business = vi.fn(async () => SUCCESS);
  s.redis.calls.length = 0;
  await expectUnauthenticated(s.gate.run(request, business));
  expect(s.redis.calls, label).toEqual([]);
  expect(business, label).not.toHaveBeenCalled();
}

it('[AC-B1-18l-UNIT#19] a session record that is gone or of another account or app answers 401 / 10001 for sudo and strict though a valid token is sent: no token is read and the operation does not run', async () => {
  const variants = {
    'no record': (s: Setup) => {
      s.sessions.records.delete(s.principal.sessionId);
    },
    'another account': (s: Setup) => {
      const record = s.sessions.records.get(s.principal.sessionId)!;
      s.sessions.records.set(s.principal.sessionId, { ...record, adminId: randomUUID() });
    },
    'another app': (s: Setup) => {
      const record = s.sessions.records.get(s.principal.sessionId)!;
      s.sessions.records.set(s.principal.sessionId, { ...record, appId: 'another-app' });
    },
  } as const;
  for (const [variant, change] of Object.entries(variants)) {
    const s = setup();
    const requests = await bothTiers(s);
    change(s);
    for (const request of requests)
      await refusedUntouched(s, request, `${variant} ${request.tier}`);
  }
});

it('[AC-B1-18l-UNIT#20] a logout between the admin entry check and the gate (session revoked) answers 401 / 10001 for sudo and strict with a valid token: no token is read and the operation does not run', async () => {
  const s = setup();
  s.clock.advanceMs(10 * MINUTE);
  keepAlive(s);
  const requests = await bothTiers(s);
  // The entry has checked the request; the logout lands before the gate.
  await s.sessions.revoke(s.principal.sessionId);
  for (const request of requests) await refusedUntouched(s, request, request.tier);
});

it('[AC-B1-18l-UNIT#21] a disable between the admin entry check and the gate (voiding instant after the session issuance) answers 401 / 10001: sudo inside its window without a token, strict with a valid token; no token is read and the operation does not run', async () => {
  let voided: number | null = null;
  const s = setup(() => voided);
  // Ten minutes after the login: well inside the 180-minute sudo window.
  s.clock.advanceMs(10 * MINUTE);
  keepAlive(s);
  const [sudo, strict] = await bothTiers(s);
  // The disable records its Clock instant (the strict token, issued at this instant, is not
  // voided itself: only the session is).
  voided = s.clock.now().getTime();
  await refusedUntouched(s, sudo, 'sudo');
  await refusedUntouched(s, strict, 'strict');
  // Within the second of the admin_token's iat (B1-34h: a token of the voiding second counts as
  // issued before it), by the entry's issuance or, without it, by the record's.
  voided = s.issuedAtMs + 1;
  await refusedUntouched(s, sudo, 'sudo, voiding second');
  await refusedUntouched(s, { ...strict, principal: s.principal }, 'strict, record issuance');
  await refusedUntouched(s, { ...sudo, principal: s.principal }, 'sudo, record issuance');
});

it('[AC-B1-18l-UNIT#22] a voiding instant no later than the session issuance (an earlier disable, then a new login) refuses nothing: sudo runs in its window, strict on its token; the session is read once per call', async () => {
  for (const offsetMs of [-60 * MINUTE, 0]) {
    let voided: number | null = null;
    const s = setup(() => voided);
    voided = s.issuedAtMs + offsetMs;
    s.clock.advanceMs(10 * MINUTE);
    keepAlive(s);
    const reads = vi.spyOn(s.sessions, 'read');
    const [sudo, strict] = await bothTiers(s);
    const business = vi.fn(async () => SUCCESS);
    s.redis.calls.length = 0;
    expect(await s.gate.run(sudo, business), `${offsetMs} sudo`).toBe(SUCCESS);
    expect(s.redis.calls, `${offsetMs} sudo`).toEqual([]);
    expect(reads).toHaveBeenCalledTimes(1);
    expect(await s.gate.run(strict, business), `${offsetMs} strict`).toBe(SUCCESS);
    expect(reads).toHaveBeenCalledTimes(2);
    // The token was taken: a replay is refused on the token path.
    expect(await refusal(s.gate.run(strict, business))).toMatchObject({
      code: 10003,
      data: { tier: 'strict' },
    });
    // Without the entry's issuance, the record's (the same instant) refuses nothing either.
    expect(await s.gate.run({ ...sudo, principal: s.principal }, business)).toBe(SUCCESS);
    expect(business).toHaveBeenCalledTimes(3);
  }
});

it('[AC-B1-18l-UNIT#23] the Clock passing the 180-minute cut-off while the voiding instant is read: sudo without a token is refused 10003 and the operation does not run; with the Clock still, it runs in its window', async () => {
  let duringRead: (() => void) | undefined;
  const s = setup(() => {
    duringRead?.();
    return null;
  });
  const business = vi.fn(async () => SUCCESS);
  // One millisecond before the cut-off when the session is read; past it once the read returns.
  s.clock.advanceMs(180 * MINUTE - 1);
  keepAlive(s);
  duringRead = () => s.clock.advanceMs(1);
  expect(await refusal(s.gate.run(attempt(s, SUDO), business))).toMatchObject({
    code: 10003,
    data: { tier: 'sudo' },
  });
  expect(business).not.toHaveBeenCalled();
  // The same request with the Clock still during the read runs in its window.
  duringRead = undefined;
  s.clock.advanceMs(-1);
  expect(await s.gate.run(attempt(s, SUDO), business)).toBe(SUCCESS);
  expect(business).toHaveBeenCalledTimes(1);
});

it('[AC-B1-18l-UNIT#24] the Clock passing the session absolute expiry while the voiding instant is read answers 401 / 10001 and the operation does not run', async () => {
  let crossing = false;
  const s = setup(() => {
    if (crossing) s.clock.advanceMs(1);
    return null;
  });
  const record = s.sessions.records.get(s.principal.sessionId)!;
  s.sessions.records.set(s.principal.sessionId, {
    ...record,
    expiresAtMs: s.clock.now().getTime() + MINUTE,
  });
  // One millisecond before the absolute expiry when the session is read; past it once the read
  // returns.
  s.clock.advanceMs(MINUTE - 1);
  keepAlive(s);
  crossing = true;
  const business = vi.fn(async () => SUCCESS);
  await expectUnauthenticated(s.gate.run(attempt(s, SUDO), business));
  expect(business).not.toHaveBeenCalled();
});

it('[AC-B1-18l-UNIT#25] the voiding instant read failing for a session past its idle period or its absolute expiry answers 401 / 10001 for sudo and strict though a valid token is sent: no token is read and the operation does not run', async () => {
  const failure = new Error('voiding instant read timed out');
  const expiries = { idle: pastIdlePeriod, absolute: pastAbsoluteExpiry } as const;
  for (const [kind, expire] of Object.entries(expiries)) {
    let reads = 0;
    const s = setup(() => {
      reads += 1;
      throw failure;
    });
    expire(s);
    // Issued after the expiry, so the strict token itself is valid for its 5 minutes.
    const requests = await bothTiers(s);
    for (const request of requests) await refusedUntouched(s, request, `${kind} ${request.tier}`);
    expect(reads, kind).toBe(2);
  }
  // The Clock passing the absolute expiry while the failing read is awaited: the expiry is judged
  // on the instant the failure returns.
  let crossing = false;
  let lateReads = 0;
  const late = setup(() => {
    lateReads += 1;
    if (crossing) late.clock.advanceMs(1);
    throw failure;
  });
  const record = late.sessions.records.get(late.principal.sessionId)!;
  late.sessions.records.set(late.principal.sessionId, {
    ...record,
    expiresAtMs: late.clock.now().getTime() + MINUTE,
  });
  late.clock.advanceMs(MINUTE - 1);
  keepAlive(late);
  const [sudo] = await bothTiers(late);
  crossing = true;
  await refusedUntouched(late, sudo, 'crossing sudo');
  expect(lateReads).toBe(1);
});

it('[AC-B1-18l-UNIT#26] the voiding instant read failing for a live session throws that failure itself: sudo inside its window without a token and strict with a valid token; no token is read and the operation does not run', async () => {
  const failure = new Error('voiding instant read timed out');
  // Ten minutes in, and one millisecond before thirty minutes without a checked request.
  for (const elapsedMs of [10 * MINUTE, 30 * MINUTE - 1]) {
    let reads = 0;
    const s = setup(() => {
      reads += 1;
      throw failure;
    });
    s.clock.advanceMs(elapsedMs);
    if (elapsedMs === 10 * MINUTE) keepAlive(s);
    const requests = await bothTiers(s);
    for (const request of requests) {
      const label = `${elapsedMs} ${request.tier}`;
      const business = vi.fn(async () => SUCCESS);
      s.redis.calls.length = 0;
      const thrown = await s.gate.run(request, business).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(thrown, label).toBe(failure);
      expect(s.redis.calls, label).toEqual([]);
      expect(business, label).not.toHaveBeenCalled();
    }
    expect(reads, String(elapsedMs)).toBe(2);
  }
});

it('[AC-B1-18l-UNIT#12] a token whose expiry the Clock passes while it is claimed is refused 10003, the operation never runs and the claim is given back', async () => {
  let onClaim: (() => void) | undefined;
  const s = setup(undefined, () => onClaim?.());
  const grant = await s.tokens.issue({ ...s.principal, tier: 'totp' });
  const token = grant.step_up_token;
  // Still valid when the record is read, expired once the claim is made.
  s.clock.advanceMs(5 * MINUTE - 1);
  onClaim = () => s.clock.advanceMs(1);
  const business = vi.fn(async () => SUCCESS);
  expect(await refusal(s.gate.run(attempt(s, { token }), business))).toMatchObject({
    code: 10003,
    data: { tier: 'strict' },
  });
  expect(business).not.toHaveBeenCalled();
  // The claim was given back: before the expiry again, the same token serves the operation once.
  onClaim = undefined;
  s.clock.advanceMs(-1);
  expect(await s.gate.run(attempt(s, { token }), business)).toBe(SUCCESS);
  expect(business).toHaveBeenCalledTimes(1);
});

it('[AC-B1-34x-UNIT#9] a waived caller runs sudo and strict without a token; one sent along is neither read nor spent', async () => {
  const s = setup();
  s.sessions.records.set(s.principal.sessionId, {
    ...s.sessions.records.get(s.principal.sessionId)!,
    secondFactorAtMs: 0,
  });
  const token = (await s.tokens.issue({ ...s.principal, tier: 'totp' })).step_up_token;
  const before = s.redis.calls.length;
  const waived = { ...s.principal, stepUpWaived: true };
  const business = vi.fn(async () => SUCCESS);
  for (const tier of ['sudo', 'strict'] as const) {
    expect(await s.gate.run(attempt(s, { principal: waived, tier, token }), business)).toBe(
      SUCCESS,
    );
  }
  expect(business).toHaveBeenCalledTimes(2);
  expect(s.redis.calls).toHaveLength(before);
  // Not waived, the same session (no second factor yet) needs a token for both tiers.
  for (const tier of ['sudo', 'strict'] as const) {
    for (const principal of [s.principal, { ...s.principal, stepUpWaived: false }]) {
      expect(await refusal(s.gate.run(attempt(s, { principal, tier }), business))).toMatchObject({
        code: 10003,
        data: { tier },
      });
    }
  }
  expect(business).toHaveBeenCalledTimes(2);
});

it('[AC-B1-34x-UNIT#10] the waiver never passes a missing, expired or voided session', async () => {
  const business = vi.fn(async () => SUCCESS);
  const run = (s: Setup) =>
    s.gate.run(attempt(s, { principal: { ...s.principal, stepUpWaived: true } }), business);
  const gone = setup();
  gone.sessions.records.clear();
  await expectUnauthenticated(run(gone));
  const idle = setup();
  idle.clock.advanceMs(31 * MINUTE);
  await expectUnauthenticated(run(idle));
  let voided: number | null = null;
  const stale = setup(() => voided);
  voided = stale.issuedAtMs + 1;
  await expectUnauthenticated(run(stale));
  expect(business).not.toHaveBeenCalled();
});
