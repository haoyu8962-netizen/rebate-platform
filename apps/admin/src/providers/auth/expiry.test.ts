// Package tests for the expiry notice of the login guard (F1-08cs): when it is given and withdrawn,
// which end it names, that only the injected clock decides, and that no path leaves one behind.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  EXPIRY_NOTICE_MS,
  createAuthProvider,
  type AdminAuthProvider,
  type AuthOptions,
  type SessionAuthProvider,
} from './index.ts';

const NOW = Date.parse('2026-10-07T10:00:00+08:00');
const MINUTE = 60_000;
const IDLE = 30 * MINUTE;
const ABSOLUTE_END = NOW + 8 * 60 * MINUTE;
const CREDENTIALS = { step: 'credentials', username: 'ops-yi', password: 'p' } as const;
const TOTP = { step: 'totp', code: '123456' } as const;

function ok(data: unknown): Response {
  return Response.json({ code: 0, msg: '', data, trace_id: 't' });
}

const created: AdminAuthProvider[] = [];
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  for (const auth of created.splice(0)) auth.dispose();
  vi.useRealTimers();
});

function setup(extra: Pick<AuthOptions, 'expiryNoticeMs' | 'manualStart'> = {}) {
  const values = new Map<string, string>();
  let now = NOW;
  const options: AuthOptions = {
    api: {
      baseUrl: 'https://admin.example.test',
      fetch: async (input) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith('/auth/login'))
          return ok({ next: 'totp', login_ticket: 'ticket', ticket_expires_at: 'x' });
        if (path.endsWith('/auth/totp'))
          return ok({
            admin_token: 'example-admin-token',
            expires_at: new Date(ABSOLUTE_END).toISOString(),
            idle_timeout_sec: IDLE / 1000,
          });
        return ok({});
      },
    },
    storage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => void values.set(key, value),
      removeItem: (key) => void values.delete(key),
    },
    clock: { now: () => now },
    ...extra,
  };
  const create = (): SessionAuthProvider => {
    const auth = createAuthProvider(options);
    created.push(auth);
    return auth;
  };
  return {
    create,
    auth: create(),
    /** The clock moves first, then the timers catch up with it. */
    async to(ms: number) {
      const step = NOW + ms - now;
      now = NOW + ms;
      await vi.advanceTimersByTimeAsync(step);
    },
  };
}

async function signIn(auth: AdminAuthProvider): Promise<void> {
  await auth.login(CREDENTIALS);
  await auth.login(TOTP);
  expect(auth.getToken()).toBe('example-admin-token');
}

it('[AC-F1-08cs-UNIT#1] the notice comes EXPIRY_NOTICE_MS before the idle end and extends nothing', async () => {
  const h = setup();
  await signIn(h.auth);
  const heard = vi.fn();
  h.auth.subscribe(heard);
  await h.to(IDLE - EXPIRY_NOTICE_MS - 1);
  expect(h.auth.getExpiryNotice()).toBeNull();
  expect(heard).not.toHaveBeenCalled();
  await h.to(IDLE - EXPIRY_NOTICE_MS);
  expect(h.auth.getExpiryNotice()).toEqual({ kind: 'idle', endsAt: NOW + IDLE });
  expect(h.auth.getExpiryNotice()).toBe(h.auth.getExpiryNotice());
  expect(heard).toHaveBeenCalledTimes(1);
  await h.to(IDLE);
  expect(h.auth.getToken()).toBeNull();
  expect(h.auth.getExpiryNotice()).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
});

it('[AC-F1-08cs-UNIT#2] expiryNoticeMs moves the notice, not the end of the session', async () => {
  const h = setup({ expiryNoticeMs: 5 * MINUTE });
  await signIn(h.auth);
  await h.to(25 * MINUTE - 1);
  expect(h.auth.getExpiryNotice()).toBeNull();
  await h.to(25 * MINUTE);
  expect(h.auth.getExpiryNotice()).toEqual({ kind: 'idle', endsAt: NOW + IDLE });
  await h.to(IDLE - 1);
  expect(h.auth.getToken()).not.toBeNull();
  await h.to(IDLE);
  expect(h.auth.getToken()).toBeNull();
});

it('[AC-F1-08cs-UNIT#3] every successful request withdraws the notice, tells subscribers and plans it afresh', async () => {
  const h = setup();
  await signIn(h.auth);
  await h.to(10 * MINUTE);
  h.auth.recordSuccessfulRequest();
  await h.to(38 * MINUTE - 1);
  expect(h.auth.getExpiryNotice()).toBeNull();
  await h.to(38 * MINUTE);
  expect(h.auth.getExpiryNotice()).toEqual({ kind: 'idle', endsAt: NOW + 40 * MINUTE });

  const heard = vi.fn();
  h.auth.subscribe(heard);
  h.auth.recordSuccessfulRequest();
  expect(h.auth.getExpiryNotice()).toBeNull();
  expect(heard).toHaveBeenCalledTimes(1);
  await h.to(66 * MINUTE - 1);
  expect(h.auth.getExpiryNotice()).toBeNull();
  await h.to(66 * MINUTE);
  expect(h.auth.getExpiryNotice()).toEqual({ kind: 'idle', endsAt: NOW + 68 * MINUTE });
});

it('[AC-F1-08cs-UNIT#4] at the absolute limit the notice says so and no request withdraws it', async () => {
  const h = setup();
  await signIn(h.auth);
  for (let minute = 20; minute < 480; minute += 20) {
    await h.to(minute * MINUTE);
    h.auth.recordSuccessfulRequest();
  }
  await h.to(478 * MINUTE - 1);
  expect(h.auth.getExpiryNotice()).toBeNull();
  await h.to(478 * MINUTE);
  const notice = h.auth.getExpiryNotice();
  expect(notice).toEqual({ kind: 'absolute', endsAt: ABSOLUTE_END });
  h.auth.recordSuccessfulRequest();
  expect(h.auth.getExpiryNotice()).toBe(notice);
  await h.to(480 * MINUTE);
  expect(h.auth.getToken()).toBeNull();
  expect(h.auth.getExpiryNotice()).toBeNull();
});

it('[AC-F1-08cs-UNIT#5] a timer that fires before the injected clock is there gives no notice', async () => {
  const h = setup();
  await signIn(h.auth);
  // The timers run half an hour ahead while the clock stands still.
  await vi.advanceTimersByTimeAsync(IDLE);
  expect(h.auth.getExpiryNotice()).toBeNull();
  expect(h.auth.getToken()).not.toBeNull();
  await h.to(IDLE - EXPIRY_NOTICE_MS);
  expect(h.auth.getExpiryNotice()).toEqual({ kind: 'idle', endsAt: NOW + IDLE });
});

it('[AC-F1-08cs-UNIT#6] 【退出】, expiry and dispose leave neither a notice nor a timer', async () => {
  const h = setup();
  await signIn(h.auth);
  await h.to(IDLE - EXPIRY_NOTICE_MS);
  expect(h.auth.getExpiryNotice()).not.toBeNull();
  expect(h.auth.signedOutByUser()).toBe(false);
  await h.auth.logout();
  expect(h.auth.getExpiryNotice()).toBeNull();
  expect(h.auth.signedOutByUser()).toBe(true);
  expect(vi.getTimerCount()).toBe(0);

  // A new session is nobody's 【退出】 any more; its expiry is not one either.
  await signIn(h.auth);
  expect(h.auth.signedOutByUser()).toBe(false);
  await h.to(2 * IDLE);
  expect(h.auth.getToken()).toBeNull();
  expect(h.auth.signedOutByUser()).toBe(false);

  await signIn(h.auth);
  h.auth.dispose();
  expect(vi.getTimerCount()).toBe(0);
  expect(h.auth.getExpiryNotice()).toBeNull();
});

it('[AC-F1-08cs-UNIT#7] a restored session gets its notice once started, and stopping takes the timer away', async () => {
  const h = setup({ manualStart: true });
  await signIn(h.auth);
  expect(vi.getTimerCount()).toBe(0);
  // The tab was reloaded one minute before the idle end: the notice is due at once.
  await h.to(IDLE - MINUTE);
  const restored = h.create();
  expect(restored.getToken()).not.toBeNull();
  expect(vi.getTimerCount()).toBe(0);
  const stop = restored.start();
  await vi.advanceTimersByTimeAsync(1);
  expect(restored.getExpiryNotice()).toEqual({ kind: 'idle', endsAt: NOW + IDLE });
  stop();
  expect(restored.getExpiryNotice()).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
});
