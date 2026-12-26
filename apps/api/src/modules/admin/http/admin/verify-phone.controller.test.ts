// HTTP wiring of the verify-phone routes on the admin entry (B1-34i), without a database or Redis:
// the four routes are mounted with their contract schemas, the admin check answers before the body
// is validated, and the other entries do not mount them. The operations themselves run against PG
// and Redis in test/spec/admin/admins-verify-phone. B1-34u: which handlers run behind the step-up
// gate, on the controller itself with the real gate over an in-memory Redis and a recording service.
import { HttpException } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterEach, expect, it } from 'vitest';
import { createHttpApp } from '../../../../bootstrap.ts';
import {
  FixedClock,
  createRootLogger,
  loadConfig,
  type HttpEntry,
  type RedisNamespace,
} from '../../../platform/index.ts';
import type { AdminVerifyPhoneService } from '../../application/admin-verify-phone.ts';
import {
  createAdminStepUpGate,
  createAdminStepUpTokens,
  type AdminStepUpGate,
  type AdminStepUpGateRequest,
} from '../../application/permission-guard.ts';
import { AdminVerifyPhoneController } from './verify-phone.controller.ts';

const ID = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5b01';
const ROUTES = [
  { method: 'POST', url: '/admin/v1/me/verify-phone/sms-codes', template: null },
  { method: 'PUT', url: '/admin/v1/me/verify-phone', template: null },
  {
    method: 'POST',
    url: `/admin/v1/admins/${ID}/verify-phone/sms-codes`,
    template: '/admin/v1/admins/:admin_id/verify-phone/sms-codes',
  },
  {
    method: 'PUT',
    url: `/admin/v1/admins/${ID}/verify-phone`,
    template: '/admin/v1/admins/:admin_id/verify-phone',
  },
] as const;

let app: NestFastifyApplication | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function build(entry: HttpEntry = 'admin') {
  app = await createHttpApp(entry, {
    config: loadConfig({ APP_ENV: 'test', ADMIN_IP_ALLOWLIST: '127.0.0.1' }),
    clock: new FixedClock('2026-10-24T02:00:00.000Z'),
    logger: createRootLogger({ level: 'silent', entry, appEnv: 'test' }),
  });
  const routes: { method: string; url: string; schema: unknown }[] = [];
  app
    .getHttpAdapter()
    .getInstance()
    .addHook('onRoute', (route) => {
      if (route.url.includes('verify-phone')) {
        routes.push({ method: String(route.method), url: route.url, schema: route.schema });
      }
    });
  await app.init();
  return routes;
}

const send = (method: 'POST' | 'PUT', url: string) =>
  app!.inject({
    method,
    url,
    headers: { 'content-type': 'application/json' },
    payload: '{}',
    remoteAddress: '127.0.0.1',
  });

it('[AC-B1-34i] the admin entry mounts the four verify-phone routes with contract body schemas', async () => {
  const routes = await build();
  for (const route of ROUTES) {
    const mounted = routes.find(
      (item) => item.method === route.method && item.url === (route.template ?? route.url),
    );
    expect(mounted, `${route.method} ${route.url}`).toBeDefined();
    expect(mounted!.schema).toMatchObject({ body: { additionalProperties: false } });
  }
});

it('[AC-B1-34i] without an admin_token every verify-phone route is 10001 before the body is validated', async () => {
  await build();
  for (const route of ROUTES) {
    const response = await send(route.method, route.url);
    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ code: 10001 });
  }
});

it.each(['api', 'stream'] as const)(
  '[AC-B1-34i] the %s entry does not mount the verify-phone routes',
  async (entry) => {
    await build(entry);
    for (const route of ROUTES) expect((await send(route.method, route.url)).statusCode).toBe(404);
  },
);

// ---- step-up of the handlers (B1-34u) -------------------------------------------------------

const PRINCIPAL = {
  adminId: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5b02',
  appId: 'b1_34u_unit',
  sessionId: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5b03',
  isSuper: true,
};
const TRACE = 'trace-b1-34u-unit';
const PHONE = '13900001234';
const CODE = '654321';
const SET_AT = new Date('2026-12-25T02:00:00.000Z');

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
      if (token === undefined) throw new Error('step-up script without a key');
      if (claim === undefined || bound === undefined) return store.delete(token) ? 1 : 0;
      if (!store.has(token)) return 0;
      const operation = store.get(bound);
      if (operation !== undefined && operation !== args[0]) return -1;
      if (store.has(claim)) return 0;
      store.set(claim, '1');
      if (args[1] === '1' && operation === undefined) store.set(bound, String(args[0]));
      return 1;
    },
  };
}

function controllerHarness() {
  const clock = new FixedClock('2026-12-25T02:00:00.000Z');
  const redis = memoryRedis();
  const real = createAdminStepUpGate({ clock, redis });
  const gated: AdminStepUpGateRequest[] = [];
  const gate: AdminStepUpGate = {
    run: (request, business) => {
      gated.push(request);
      return real.run(request, business);
    },
  };
  /** Service calls in order: the method, then its arguments after the caller. */
  const calls: unknown[][] = [];
  const service: AdminVerifyPhoneService = {
    sendMine: async (_caller, phone) => {
      calls.push(['sendMine', phone]);
      return { kind: 'sent', resendAfterSec: 60, expiresInSec: 300 };
    },
    sendFor: async (_caller, adminId, phone) => {
      calls.push(['sendFor', adminId, phone]);
      return { kind: 'sent', resendAfterSec: 60, expiresInSec: 300 };
    },
    changeMine: async (_caller, phone, code) => {
      calls.push(['changeMine', phone, code]);
      return code === CODE
        ? { kind: 'ok', masked: '139****1234', setAt: SET_AT }
        : { kind: 'wrong' };
    },
    changeFor: async (_caller, adminId, body) => {
      calls.push(['changeFor', adminId, body]);
      return { kind: 'gone' };
    },
  };
  const request = (token?: string) => ({
    id: TRACE,
    ip: '127.0.0.1',
    params: { admin_id: ID },
    headers: token === undefined ? {} : { 'x-step-up-token': token },
    adminPrincipal: PRINCIPAL,
  });
  const issue = async (): Promise<string> => {
    const { appId, adminId, sessionId } = PRINCIPAL;
    const tokens = createAdminStepUpTokens({ clock, redis });
    return (await tokens.issue({ appId, adminId, sessionId, tier: 'totp' })).step_up_token;
  };
  const controller = new AdminVerifyPhoneController(service, gate);
  return { controller, gated, calls, request, issue };
}

/** Status and envelope of the HttpException `call` is refused with. */
async function refusalOf(call: Promise<unknown>): Promise<{ status: number; body: unknown }> {
  const error: unknown = await call.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof HttpException)) throw new Error('expected an HttpException');
  return { status: error.getStatus(), body: error.getResponse() };
}

const STRICT_REFUSAL = {
  status: 403,
  body: { code: 10003, data: { tier: 'strict' }, trace_id: TRACE },
};

it('[AC-B1-34u-UNIT#1] the own change without a step-up token, or with an unknown one, is 10003 tier=strict and never reaches the service', async () => {
  const h = controllerHarness();
  for (const token of [undefined, 'not-an-issued-token']) {
    const call = h.controller.changeMine(h.request(token), { phone: PHONE, code: CODE });
    expect(await refusalOf(call)).toMatchObject(STRICT_REFUSAL);
  }
  expect(h.calls).toEqual([]);
});

it('[AC-B1-34u-UNIT#2] the own change with a valid token reaches the service; the gate gets the listed tier and the operationId; the used token is refused', async () => {
  const h = controllerHarness();
  const request = h.request(await h.issue());
  expect(await h.controller.changeMine(request, { phone: PHONE, code: CODE })).toEqual({
    code: 0,
    msg: '',
    data: { verify_phone_masked: '139****1234', verify_phone_set_at: SET_AT.toISOString() },
    trace_id: TRACE,
  });
  expect(h.gated).toEqual([
    {
      principal: PRINCIPAL,
      tier: 'strict',
      operationId: 'adminChangeMyVerifyPhone',
      headers: request.headers,
      traceId: TRACE,
    },
  ]);
  const again = h.controller.changeMine(request, { phone: PHONE, code: CODE });
  expect(await refusalOf(again)).toMatchObject(STRICT_REFUSAL);
  expect(h.calls).toEqual([['changeMine', PHONE, CODE]]);
});

it('[AC-B1-34u-UNIT#3] a wrong new-phone code is refused inside the gate: 20002, and the same token completes the retry', async () => {
  const h = controllerHarness();
  const request = h.request(await h.issue());
  const wrong = h.controller.changeMine(request, { phone: PHONE, code: '000000' });
  expect(await refusalOf(wrong)).toMatchObject({ status: 400, body: { code: 20002 } });
  const retried = await h.controller.changeMine(request, { phone: PHONE, code: CODE });
  expect(retried).toMatchObject({ code: 0 });
  expect(h.calls).toEqual([
    ['changeMine', PHONE, '000000'],
    ['changeMine', PHONE, CODE],
  ]);
});

it('[AC-B1-34u-UNIT#4] both sends and the super admin change reach the service without a token and without the gate', async () => {
  const h = controllerHarness();
  const reply = { header: () => undefined };
  const sent = { code: 0, data: { resend_after_sec: 60, expires_in_sec: 300 } };
  expect(await h.controller.sendMine(h.request(), { phone: PHONE }, reply)).toMatchObject(sent);
  expect(await h.controller.sendFor(h.request(), { phone: PHONE }, reply)).toMatchObject(sent);
  const body = { phone: PHONE, code: CODE, reason: '本人委托代改' };
  const changed = await refusalOf(h.controller.changeFor(h.request(), body));
  expect(changed).toMatchObject({ status: 400, body: { code: 20003 } });
  expect(h.gated).toEqual([]);
  expect(h.calls).toEqual([
    ['sendMine', PHONE],
    ['sendFor', ID, PHONE],
    ['changeFor', ID, body],
  ]);
});
