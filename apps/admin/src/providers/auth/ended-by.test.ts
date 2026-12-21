// F1-08cz: the guard records which end it found when it ends the session itself (its timer, or a
// session found over on start / restore / check), clears that record on any other end (10001,
// logout()) and when a new session starts. Display only: no time limit or judgement moves.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AdminApiError } from '../data/index.ts';
import { createAuthProvider, type AuthOptions, type SessionAuthProvider } from './index.ts';

const NOW = Date.parse('2026-10-07T10:00:00+08:00');
const MINUTE = 60_000;
const IDLE = 30 * MINUTE;
const CREDENTIALS = { step: 'credentials', username: 'example-admin', password: 'p' } as const;
const TOTP = { step: 'totp', code: '123456' } as const;

function ok(data: unknown): Response {
  return Response.json({ code: 0, msg: '', data, trace_id: 'example-trace' });
}

const created: SessionAuthProvider[] = [];
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  for (const auth of created.splice(0)) auth.dispose();
  vi.useRealTimers();
});

/** `absoluteMs`: how long after sign-in the session itself runs out. */
function setup(absoluteMs: number, extra: Pick<AuthOptions, 'manualStart'> = {}) {
  const values = new Map<string, string>();
  let now = NOW;
  const options: AuthOptions = {
    api: {
      baseUrl: 'https://admin.example.test',
      fetch: async (input) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith('/auth/login'))
          return ok({ next: 'totp', login_ticket: 'example-ticket', ticket_expires_at: 'x' });
        if (path.endsWith('/auth/totp'))
          return ok({
            admin_token: 'example-admin-token',
            expires_at: new Date(now + absoluteMs).toISOString(),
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
    /** Only the clock moves (a timer that has not fired yet, a guard not started). */
    setNow(ms: number) {
      now = NOW + ms;
    },
  };
}

async function signIn(auth: SessionAuthProvider): Promise<void> {
  await auth.login(CREDENTIALS);
  await auth.login(TOTP);
  expect(auth.getToken()).toBe('example-admin-token');
}

const notSignedIn = () =>
  new AdminApiError({
    code: 10001,
    msg: 'example not signed in',
    data: undefined,
    httpStatus: 401,
    kind: 'api',
  });

it('[AC-F1-08cz-UNIT#1] the guard records the kind of end it found itself and clears it otherwise', async () => {
  // The idle timer ends the session: idle. A later end with nothing left keeps the answer.
  const idle = setup(8 * 60 * MINUTE);
  expect(idle.auth.endedBy()).toBeNull();
  await signIn(idle.auth);
  expect(idle.auth.endedBy()).toBeNull();
  await idle.to(IDLE - 1);
  expect(idle.auth.getToken()).not.toBeNull();
  expect(idle.auth.endedBy()).toBeNull();
  await idle.to(IDLE);
  expect(idle.auth.getToken()).toBeNull();
  expect(idle.auth.endedBy()).toBe('idle');
  await idle.auth.check();
  expect(idle.auth.endedBy()).toBe('idle');
  // A new session clears it.
  await signIn(idle.auth);
  expect(idle.auth.endedBy()).toBeNull();
  // The server's 10001 ends it otherwise: nothing recorded.
  await idle.auth.onError(notSignedIn());
  expect(idle.auth.getToken()).toBeNull();
  expect(idle.auth.endedBy()).toBeNull();
  // 【退出】 ends it otherwise too.
  await signIn(idle.auth);
  await idle.auth.logout();
  expect(idle.auth.endedBy()).toBeNull();
  expect(idle.auth.signedOutByUser()).toBe(true);

  // The absolute limit comes first: the timer records absolute, at the same moment as before.
  const absolute = setup(10 * MINUTE);
  await signIn(absolute.auth);
  await absolute.to(10 * MINUTE - 1);
  expect(absolute.auth.getToken()).not.toBeNull();
  await absolute.to(10 * MINUTE);
  expect(absolute.auth.getToken()).toBeNull();
  expect(absolute.auth.endedBy()).toBe('absolute');

  // A computer that slept: the clock jumps past both the notice and the end at once.
  const slept = setup(8 * 60 * MINUTE);
  await signIn(slept.auth);
  await slept.to(3 * IDLE);
  expect(slept.auth.endedBy()).toBe('idle');
});

it('[AC-F1-08cz-UNIT#1] start() and a restore that find the session over record its kind; a new session clears it', async () => {
  const h = setup(8 * 60 * MINUTE, { manualStart: true });
  await signIn(h.auth);
  // Built while the session still holds, started after its idle end (no timer ran meanwhile).
  const late = h.create();
  expect(late.getToken()).not.toBeNull();
  expect(late.endedBy()).toBeNull();
  h.setNow(IDLE);
  late.start();
  expect(late.getToken()).toBeNull();
  expect(late.endedBy()).toBe('idle');
  await signIn(late);
  expect(late.endedBy()).toBeNull();
  // A restore of a stored session that is already over ends it while being built.
  h.setNow(2 * IDLE + MINUTE);
  const restored = h.create();
  expect(restored.getToken()).toBeNull();
  expect(restored.endedBy()).toBe('idle');
  // Nothing stored: nothing to have ended.
  expect(h.create().endedBy()).toBeNull();
});
