// The two-factor switch on the admin entry: the four routes are mounted with their contract
// schemas behind the admin check, on no other entry; and, on the controller itself with the real
// step-up gate over an in-memory Redis and a recording service, which handlers ask for a step-up
// and how refusals are answered.
import { HttpException } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterEach, expect, it } from 'vitest';
import { createHttpApp } from '../../../../bootstrap.ts';
import {
  FixedClock,
  contractAuthOf,
  createRootLogger,
  loadConfig,
  type HttpEntry,
  type RedisNamespace,
} from '../../../platform/index.ts';
import type { AdminAccountView } from '../../application/admin-accounts-read.ts';
import type { AdminTwoFactorService } from '../../application/admin-two-factor.ts';
import {
  createAdminStepUpGate,
  createAdminStepUpTokens,
} from '../../application/permission-guard.ts';
import { AdminTwoFactorController } from './two-factor.controller.ts';

const ID = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5b01';
const TRACE = 'trace-admin-2fa';
const PRINCIPAL = {
  adminId: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5b02',
  appId: 'admin_2fa_unit',
  sessionId: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5b03',
  isSuper: true,
};
const ROUTES = [
  ['/admin/v1/me/two-factor/disable', 'admin'],
  ['/admin/v1/me/two-factor/enable', 'admin'],
  ['/admin/v1/admins/:admin_id/two-factor/disable', 'super'],
  ['/admin/v1/admins/:admin_id/two-factor/enable', 'super'],
] as const;

let app: NestFastifyApplication | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function build(entry: HttpEntry): Promise<string[]> {
  app = await createHttpApp(entry, {
    config: loadConfig({ APP_ENV: 'test', ADMIN_IP_ALLOWLIST: '127.0.0.1' }),
    clock: new FixedClock('2026-12-26T02:00:00.000Z'),
    logger: createRootLogger({ level: 'silent', entry, appEnv: 'test' }),
  });
  const mounted: string[] = [];
  app
    .getHttpAdapter()
    .getInstance()
    .addHook('onRoute', (route) => {
      if (route.url.includes('two-factor')) mounted.push(`${String(route.method)} ${route.url}`);
    });
  await app.init();
  return mounted;
}

it('[AC-B1-34x-UNIT#25] the admin entry mounts the four routes behind the admin check', async () => {
  expect((await build('admin')).sort()).toEqual(ROUTES.map(([url]) => `POST ${url}`).sort());
  for (const [template, auth] of ROUTES) {
    expect(contractAuthOf('POST', template)).toBe(auth);
    const response = await app!.inject({
      method: 'POST',
      url: template.replace(':admin_id', ID),
      headers: { 'content-type': 'application/json' },
      payload: '{}',
      remoteAddress: '127.0.0.1',
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ code: 10001 });
  }
});

it.each(['api', 'stream'] as const)(
  '[AC-B1-34x-UNIT#25] the %s entry mounts none of them',
  async (entry) => {
    expect(await build(entry)).toEqual([]);
  },
);

/** The gate's scripts over a Map: claim (3 keys); consume and release (1 key, DEL). */
function memoryRedis(): RedisNamespace {
  const store = new Map<string, string>();
  return {
    get: async (key) => store.get(key) ?? null,
    set: async (key, value) => {
      store.set(key, value);
    },
    eval: async (_script, { keys, args }) => {
      const [token, claim, bound] = keys;
      if (claim === undefined || bound === undefined) return store.delete(token!) ? 1 : 0;
      if (!store.has(token!) || store.has(claim)) return 0;
      const operation = store.get(bound);
      if (operation !== undefined && operation !== args[0]) return -1;
      store.set(claim, '1');
      store.set(bound, String(args[0]));
      return 1;
    },
  };
}

const ON: AdminAccountView = {
  adminId: ID,
  username: 'cs',
  displayName: null,
  isSuper: false,
  status: 'active',
  totpBound: true,
  verifyPhoneMasked: null,
  lockedUntil: null,
  permissions: [],
  createdAt: new Date('2026-10-01T00:00:00.000Z'),
  rowVersion: 4,
};
const OFF: AdminAccountView = { ...ON, twoFactorOff: true };

function harness(patch: Partial<AdminTwoFactorService> = {}) {
  const clock = new FixedClock('2026-12-26T02:00:00.000Z');
  const redis = memoryRedis();
  const calls: unknown[][] = [];
  const service: AdminTwoFactorService = {
    canDisable: true,
    disableMine: async (actor, waiver) => {
      calls.push(['disableMine', actor.adminId, waiver]);
      return { kind: 'ok' };
    },
    enableMine: async (actor) => {
      calls.push(['enableMine', actor.adminId]);
      return { kind: 'ok' };
    },
    disableFor: async (_actor, adminId, reason, waiver) => {
      calls.push(['disableFor', adminId, reason, waiver]);
      return { kind: 'ok', account: OFF };
    },
    enableFor: async (_actor, adminId, reason) => {
      calls.push(['enableFor', adminId, reason]);
      return { kind: 'ok', account: ON };
    },
    ...patch,
  };
  const controller = new AdminTwoFactorController(service, createAdminStepUpGate({ clock, redis }));
  const request = (token?: string, principal: object = PRINCIPAL) =>
    ({
      id: TRACE,
      ip: '127.0.0.1',
      params: { admin_id: ID },
      headers: token === undefined ? {} : { 'x-step-up-token': token },
      adminPrincipal: principal,
    }) as never;
  const issue = async (): Promise<string> =>
    (await createAdminStepUpTokens({ clock, redis }).issue({ ...PRINCIPAL, tier: 'totp' }))
      .step_up_token;
  return { controller, calls, request, issue };
}

const BODY = { reason: '联调' };

async function refusalOf(call: Promise<unknown>): Promise<{ status: number; body: unknown }> {
  const error: unknown = await call.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof HttpException)) throw new Error('expected an HttpException');
  return { status: error.getStatus(), body: error.getResponse() };
}

it('[AC-B1-34x-UNIT#26] both disable routes are 10003 tier=strict without a token and never reach the service', async () => {
  const h = harness();
  for (const token of [undefined, 'not-an-issued-token']) {
    for (const call of [
      h.controller.disableMine(h.request(token)),
      h.controller.disableFor(h.request(token), BODY),
    ]) {
      expect(await refusalOf(call)).toMatchObject({
        status: 403,
        body: { code: 10003, data: { tier: 'strict' } },
      });
    }
  }
  expect(h.calls).toEqual([]);
});

it('[AC-B1-34x-UNIT#27] a valid token or a waived principal runs the disable; the enables need neither', async () => {
  const h = harness();
  const empty = { code: 0, msg: '', data: {}, trace_id: TRACE };
  expect(await h.controller.disableMine(h.request(await h.issue()))).toEqual(empty);
  const off = await h.controller.disableFor(h.request(await h.issue()), BODY);
  expect(off.data).toMatchObject({ admin_id: ID, two_factor_off: true, row_version: 4 });
  const waived = { ...PRINCIPAL, stepUpWaived: true, issuedAtMs: 1_800_000_000_000 };
  expect(await h.controller.disableMine(h.request(undefined, waived))).toEqual(empty);
  await h.controller.disableFor(h.request(undefined, waived), BODY);
  expect(await h.controller.enableMine(h.request())).toEqual(empty);
  const on = await h.controller.enableFor(h.request(), BODY);
  expect(on.data).not.toHaveProperty('two_factor_off');
  expect(h.calls).toEqual([
    ['disableMine', PRINCIPAL.adminId, null],
    ['disableFor', ID, '联调', null],
    ['disableMine', PRINCIPAL.adminId, { issuedAtMs: 1_800_000_000_000 }],
    ['disableFor', ID, '联调', { issuedAtMs: 1_800_000_000_000 }],
    ['enableMine', PRINCIPAL.adminId],
    ['enableFor', ID, '联调'],
  ]);
});

it('[AC-B1-34x-UNIT#28] where switching off is unsupported both disables are 503 / 50301 without data, before any step-up', async () => {
  const h = harness({ canDisable: false });
  for (const call of [
    h.controller.disableMine(h.request()),
    h.controller.disableFor(h.request(), BODY),
  ]) {
    expect(await refusalOf(call)).toEqual({
      status: 503,
      body: { code: 50301, msg: '当前环境暂不支持关闭两步验证', trace_id: TRACE },
    });
  }
  expect(h.calls).toEqual([]);
});

it('[AC-B1-34x-UNIT#29] refusals: own account 10403, unknown account 20001, vanished caller 10001; a refused disable keeps the token', async () => {
  let refuse = true;
  const h = harness({
    disableFor: async () =>
      refuse ? { kind: 'forbidden' } : { kind: 'fields', fields: ['admin_id'] },
    enableMine: async () => ({ kind: 'expired' }),
  });
  const request = h.request(await h.issue());
  expect(await refusalOf(h.controller.disableFor(request, BODY))).toMatchObject({
    status: 403,
    body: { code: 10403, data: { reason: 'admin_permission_denied' } },
  });
  refuse = false;
  expect(await refusalOf(h.controller.disableFor(request, BODY))).toMatchObject({
    status: 400,
    body: { code: 20001, data: { fields: ['admin_id'] } },
  });
  expect(await refusalOf(h.controller.enableMine(h.request()))).toMatchObject({
    status: 401,
    body: { code: 10001 },
  });
});
