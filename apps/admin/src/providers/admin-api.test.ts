// Package tests for createAdminApi (F1-06zb): only HTTP 200 with code 0 extends the idle period
// (BR-ID-34), the data provider carries the guard's token, 20001 on the password step keeps the
// server's fields, and loadPermissions refuses without a session.
import { afterEach, expect, it, vi } from 'vitest';
import {
  BACKGROUND_EXTENDS_IDLE,
  createAdminApi,
  createAdminDataProvider,
  type AdminApi,
} from './admin-api.ts';
import { BACKGROUND_REQUEST } from './data/index.ts';

const BASE_URL = 'https://admin.example.test';
const NOW = Date.parse('2026-10-07T10:00:00+08:00');
const IDLE_SEC = 1800;
const SESSION = {
  admin_token: 'example-admin-token',
  expires_at: '2026-10-07T18:00:00+08:00',
  idle_timeout_sec: IDLE_SEC,
};
const ME = {
  admin_id: 'a',
  username: 'ops-yi',
  display_name: '运营乙',
  is_super: false,
  verify_phone_masked: '138****5678',
  permissions: [],
};

function ok(data: unknown): Response {
  return Response.json({ code: 0, msg: '', data, trace_id: 't' });
}

function rejected(status: number, code: number, data?: unknown): Response {
  return Response.json(
    { code, msg: 'server', ...(data === undefined ? {} : { data }), trace_id: 't' },
    { status },
  );
}

const apis: AdminApi[] = [];
afterEach(() => {
  for (const api of apis.splice(0)) api.auth.dispose();
});

function setup(
  options: {
    next?: 'totp' | 'change_password';
    list?: () => Response | Promise<Response>;
    me?: Record<string, unknown> | (() => object);
  } = {},
) {
  const calls: { path: string; authorization: string | null }[] = [];
  const values = new Map<string, string>();
  let now = NOW;
  let sessions = 0;
  const fetch = vi.fn<typeof globalThis.fetch>((input, init) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname;
    calls.push({ path, authorization: request.headers.get('Authorization') });
    switch (path) {
      case '/admin/v1/auth/login':
        return Promise.resolve(
          ok({
            next: options.next ?? 'totp',
            login_ticket: 'ticket-1',
            ticket_expires_at: SESSION.expires_at,
          }),
        );
      case '/admin/v1/auth/password':
        return Promise.resolve(rejected(400, 20001, { fields: ['new_password'] }));
      case '/admin/v1/auth/totp':
        sessions += 1;
        return Promise.resolve(
          ok(
            sessions === 1
              ? SESSION
              : { ...SESSION, admin_token: `${SESSION.admin_token}-${sessions}` },
          ),
        );
      case '/admin/v1/me/permissions':
        return Promise.resolve(
          ok({ ...ME, ...(typeof options.me === 'function' ? options.me() : options.me) }),
        );
      case '/admin/v1/admins':
        return Promise.resolve(options.list?.() ?? ok({ items: [], total: 0 }));
      default:
        return Promise.resolve(ok({}));
    }
  });
  const api = createAdminApi({
    baseUrl: BASE_URL,
    fetch,
    storage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => void values.set(key, value),
      removeItem: (key) => void values.delete(key),
    },
    clock: { now: () => now },
    manualStart: true,
  });
  apis.push(api);
  return {
    api,
    calls,
    advance(ms: number) {
      now += ms;
    },
  };
}

async function signIn(api: AdminApi): Promise<void> {
  await api.auth.login({ step: 'credentials', username: 'ops-yi', password: 'pw' });
  await api.auth.login({ step: 'totp', code: '123456' });
  expect(api.auth.getToken()).toContain(SESSION.admin_token);
}

const LIST = { resource: 'admins', pagination: { currentPage: 1, pageSize: 20 } } as const;

it('a successful data request (HTTP 200, code 0) extends the idle period', async () => {
  const { api, calls, advance } = setup();
  await signIn(api);
  advance((IDLE_SEC - 100) * 1000);
  await expect(api.data.getList(LIST)).resolves.toEqual({ data: [], total: 0 });
  expect(calls.at(-1)).toEqual({
    path: '/admin/v1/admins',
    authorization: `Bearer ${SESSION.admin_token}`,
  });
  advance(200 * 1000);
  expect(api.auth.getToken()).toContain(SESSION.admin_token);
});

it('a refused data request (10403) does not extend the idle period and keeps the session', async () => {
  const { api, advance } = setup({
    list: () => rejected(403, 10403, { reason: 'admin_permission_denied' }),
  });
  await signIn(api);
  advance((IDLE_SEC - 100) * 1000);
  await expect(api.data.getList(LIST)).rejects.toMatchObject({ code: 10403, httpStatus: 403 });
  expect(api.auth.getToken()).toBe(SESSION.admin_token);
  advance(200 * 1000);
  expect(api.auth.getToken()).toBeNull();
});

it('HTTP 200 with a non-zero code does not extend the idle period', async () => {
  const { api, advance } = setup({
    list: () => Response.json({ code: 20001, msg: 'x', data: { fields: ['page'] } }),
  });
  await signIn(api);
  advance((IDLE_SEC - 100) * 1000);
  await expect(api.data.getList(LIST)).rejects.toMatchObject({ code: 20001 });
  advance(200 * 1000);
  expect(api.auth.getToken()).toBeNull();
});

it('10001 on a data request ends the session through the guard', async () => {
  const { api } = setup({ list: () => rejected(401, 10001) });
  await signIn(api);
  await expect(api.data.getList(LIST)).rejects.toMatchObject({ code: 10001 });
  expect(api.auth.getToken()).toBeNull();
  await expect(api.loadPermissions()).rejects.toBeInstanceOf(Error);
});

it('20001 on the password step keeps the fields the server named and stays on that step', async () => {
  const { api } = setup({ next: 'change_password' });
  await api.auth.login({ step: 'credentials', username: 'ops-yi', password: 'pw' });
  expect(api.auth.getSnapshot().step).toBe('change_password');
  expect(await api.auth.login({ step: 'change_password', newPassword: 'short' })).toMatchObject({
    success: false,
  });
  expect(api.auth.getSnapshot()).toMatchObject({
    step: 'change_password',
    error: { key: 'error.20001', fields: ['new_password'] },
  });
});

it('loadPermissions reads /me/permissions every time and returns the account and display names', async () => {
  const { api, calls } = setup();
  await expect(api.loadPermissions()).rejects.toBeInstanceOf(Error);
  await signIn(api);
  await expect(api.loadPermissions()).resolves.toEqual({
    username: 'ops-yi',
    snapshot: { isSuper: false, permissions: [], stepUp: {} },
    displayName: '运营乙',
    adminId: 'a',
    verifyPhoneMasked: '138****5678',
  });
  await api.loadPermissions();
  expect(calls.filter((call) => call.path === '/admin/v1/me/permissions')).toHaveLength(2);
});

it('loadPermissions says totpUnbound only when the server sends it', async () => {
  const { api } = setup({ me: { totp_unbound: true } });
  await signIn(api);
  await expect(api.loadPermissions()).resolves.toMatchObject({ totpUnbound: true });
});

const EXPORTS = { url: '/admin/v1/exports', method: 'get', query: { page: 1 } } as const;

/** The data provider over a fetch that keeps each call's exact arguments. */
function recording(backgroundExtendsIdle?: boolean) {
  const { api } = setup();
  const record = vi.spyOn(api.auth, 'recordSuccessfulRequest');
  const sent: { input: unknown; init: RequestInit | undefined }[] = [];
  const data = createAdminDataProvider({
    baseUrl: BASE_URL,
    fetch: (input, init) => {
      sent.push({ input, init });
      return Promise.resolve(ok({ items: [], total: 0 }));
    },
    auth: api.auth,
    ...(backgroundExtendsIdle === undefined ? {} : { backgroundExtendsIdle }),
  });
  return { data, record, sent };
}

it('[AC-F1-08cs-UNIT#8] a background request that succeeds does not extend the idle period, any other does', async () => {
  const { data, record } = recording();
  expect(BACKGROUND_EXTENDS_IDLE).toBe(false);
  await data.custom({ ...EXPORTS, meta: BACKGROUND_REQUEST });
  expect(record).not.toHaveBeenCalled();
  await data.custom(EXPORTS);
  expect(record).toHaveBeenCalledTimes(1);
  await data.custom({ ...EXPORTS, meta: { unattended: false } });
  expect(record).toHaveBeenCalledTimes(2);
});

it('[AC-F1-08cs-UNIT#9] with backgroundExtendsIdle a background request extends it as any other', async () => {
  const { data, record } = recording(true);
  await data.custom({ ...EXPORTS, meta: BACKGROUND_REQUEST });
  expect(record).toHaveBeenCalledTimes(1);
});

it('[AC-F1-08cs-UNIT#10] the marker changes nothing in what is sent', async () => {
  const { data, sent } = recording();
  await data.custom(EXPORTS);
  await data.custom({ ...EXPORTS, meta: BACKGROUND_REQUEST });
  const [plain, marked] = sent.map(({ input, init }) => ({
    input,
    init: { ...init, headers: [...new Headers(init?.headers)] },
  }));
  expect(plain?.input).toBe(`${BASE_URL}/admin/v1/exports?page=1`);
  expect(Object.keys(marked?.init ?? {})).toEqual(Object.keys(plain?.init ?? {}));
  expect(marked).toEqual(plain);
});

it('two_factor_off and step_up_waived come only from /me/permissions; both are off without them', async () => {
  let me: object = { two_factor_off: true, step_up_waived: true };
  const { api } = setup({ me: () => me });
  const heard = vi.fn();
  api.stepUpWaiver.subscribe(heard);
  await signIn(api);
  expect(api.stepUpWaiver.get()).toBe(false);
  await expect(api.loadPermissions()).resolves.toMatchObject({ twoFactorOff: true });
  expect(api.stepUpWaiver.get()).toBe(true);
  expect(heard).toHaveBeenCalledTimes(1);
  me = {};
  await expect(api.loadPermissions()).resolves.not.toHaveProperty('twoFactorOff');
  expect(api.stepUpWaiver.get()).toBe(false);
});

it('the waiver ends when the server asks for a code, not on a missing verify phone', async () => {
  let answer = rejected(403, 10003, { reason: 'verify_phone_missing' });
  const { api } = setup({ me: () => ({ step_up_waived: true }), list: () => answer });
  await signIn(api);
  await api.loadPermissions();
  await expect(api.data.getList(LIST)).rejects.toMatchObject({ code: 10003 });
  expect(api.stepUpWaiver.get()).toBe(true);
  answer = rejected(403, 10003, { tier: 'strict' });
  // Asked before the refusal: that answer does not bring the waiver back.
  const stale = api.loadPermissions();
  await expect(api.data.getList(LIST)).rejects.toMatchObject({ code: 10003 });
  await stale;
  expect(api.stepUpWaiver.get()).toBe(false);
});

it('a late 10003 of an earlier session leaves the waiver of the account signed in now', async () => {
  let answer: (response: Response) => void = () => {};
  const late = new Promise<Response>((resolve) => {
    answer = resolve;
  });
  const { api } = setup({ me: () => ({ step_up_waived: true }), list: () => late });
  await signIn(api);
  const pending = api.data.getList(LIST);
  await api.auth.logout({});
  await signIn(api);
  await api.loadPermissions();
  answer(rejected(403, 10003, { tier: 'strict' }));
  await expect(pending).rejects.toMatchObject({ code: 10003 });
  expect(api.stepUpWaiver.get()).toBe(true);
});

it('the waiver ends with the session', async () => {
  const { api } = setup({ me: () => ({ step_up_waived: true }) });
  await signIn(api);
  await api.loadPermissions();
  expect(api.stepUpWaiver.get()).toBe(true);
  await api.auth.logout();
  expect(api.stepUpWaiver.get()).toBe(false);
});
