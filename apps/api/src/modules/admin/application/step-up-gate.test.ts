// Unit tests of the step-up gate (B1-34h; B1-18l: 08 BR-ID-34 sudo window and strict tokens) over
// a minimal in-memory Redis double that applies the claim script by its effect (claim, binding)
// and an in-memory admin session store. `keepAlive` stands for the admin entry's token check, which
// records every checked request on the session before the guard runs.
import { randomUUID } from 'node:crypto';
import { HttpException } from '@nestjs/common';
import { expect, it, vi } from 'vitest';
import { FixedClock, type RedisNamespace, type RedisScriptOptions } from '../../platform/index.ts';
import type { AdminRevocations } from '../infra/admin-revocations.ts';
import type { AdminSessions, SessionRecord } from '../infra/admin-sessions.ts';
import {
  createAdminStepUpGate,
  createAdminStepUpTokens,
  type AdminStepUpGateRequest,
} from './permission-guard.ts';

function memoryRedis(onClaim?: () => void): RedisNamespace {
  const data = new Map<string, string>();
  return {
    get: (key) => Promise.resolve(data.get(key) ?? null),
    set: (key, value) => {
      data.set(key, value);
      return Promise.resolve();
    },
    eval: (script: string, options: RedisScriptOptions) => {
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
  const grant = await s.tokens.issue({ ...s.principal, tier: 'totp' });
  voided = s.clock.now().getTime() + 1;
  const business = vi.fn(async () => SUCCESS);
  expect(
    await refusal(s.gate.run(attempt(s, { token: grant.step_up_token }), business)),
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

it('[AC-B1-18l-UNIT#5] a session record without the second-factor instant counts from its issuance; no record means outside the window', async () => {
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
  await refusal(s.gate.run(unknown, async () => SUCCESS));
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

it('[AC-B1-18l-UNIT#11] a session past its idle period or its absolute expiry has no sudo window, though Redis still holds it', async () => {
  const sudo = { tier: 'sudo', operationId: 'adminRevealUserField' } as const;
  const business = vi.fn(async () => SUCCESS);
  // Idle: well inside 180 minutes of the second factor, but 30 minutes without a checked request.
  const idle = setup();
  idle.clock.advanceMs(30 * MINUTE - 1);
  expect(await idle.gate.run(attempt(idle, sudo), business)).toBe(SUCCESS);
  idle.clock.advanceMs(1);
  expect(await refusal(idle.gate.run(attempt(idle, sudo), business))).toMatchObject({
    code: 10003,
    data: { tier: 'sudo' },
  });
  // Absolute expiry: kept active and verified a minute ago, but the session's 8 hours are over.
  const late = setup();
  const record = late.sessions.records.get(late.principal.sessionId)!;
  const nowMs = late.clock.now().getTime();
  late.sessions.records.set(late.principal.sessionId, {
    ...record,
    expiresAtMs: nowMs + MINUTE,
    secondFactorAtMs: nowMs,
  });
  late.clock.advanceMs(MINUTE - 1);
  keepAlive(late);
  expect(await late.gate.run(attempt(late, sudo), business)).toBe(SUCCESS);
  late.clock.advanceMs(1);
  keepAlive(late);
  expect(await refusal(late.gate.run(attempt(late, sudo), business))).toMatchObject({
    code: 10003,
    data: { tier: 'sudo' },
  });
  expect(business).toHaveBeenCalledTimes(2);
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
