// Why the session ended (F1-08ct), over a hand-driven guard: the two ends a notice announces, the
// server's refusal, 【退出】, a login page opened without a session, and guards that cannot tell.
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ExpiryNotice } from '../../providers/auth/index.ts';
import { signOutReasonOf, useSignOutReason } from './sign-out-reason.ts';

const NOW = Date.parse('2026-10-07T10:00:00+08:00');
const LEAD = 120_000;
const IDLE: ExpiryNotice = { kind: 'idle', endsAt: NOW + LEAD };
const ABSOLUTE: ExpiryNotice = { kind: 'absolute', endsAt: NOW + LEAD };

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** The guard, its subscribers and the component that reads the reason; `live` is the session. */
function shell(live: boolean, strict = false) {
  let state = { live, now: NOW, byUser: false, notice: null as ExpiryNotice | null };
  let renders = 0;
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  };
  const auth = {
    getToken: () => (state.live ? 'example-admin-token' : null),
    getExpiryNotice: () => state.notice,
    now: () => state.now,
    signedOutByUser: () => state.byUser,
  };
  const { result, unmount } = renderHook(
    () => {
      renders += 1;
      return useSignOutReason(auth, subscribe);
    },
    { reactStrictMode: strict },
  );
  return {
    reason: () => result.current.reason,
    forget: () => act(() => result.current.forget()),
    renders: () => renders,
    listeners,
    unmount,
    set(next: Partial<typeof state>) {
      state = { ...state, ...next };
      act(() => {
        for (const listener of [...listeners]) listener();
      });
    },
  };
}

it('[AC-F1-08ct-UNIT#1] an announced end that was reached gives its kind, idle or absolute', () => {
  for (const notice of [IDLE, ABSOLUTE]) {
    const h = shell(true);
    h.set({ notice });
    expect(h.reason()).toBeUndefined();
    // The guard withdraws the notice together with the session.
    h.set({ live: false, notice: null, now: notice.endsAt });
    expect(h.reason()).toBe(notice.kind);
    h.set({ live: true });
    expect(h.reason()).toBeUndefined();
    cleanup();
  }
});

it('[AC-F1-08ct-UNIT#2] refused by the server, before the announced end or without one: invalid', () => {
  const h = shell(true);
  h.set({ live: false });
  expect(h.reason()).toBe('invalid');
  h.set({ live: true });
  h.set({ notice: IDLE });
  h.set({ live: false, notice: null, now: IDLE.endsAt - 1 });
  expect(h.reason()).toBe('invalid');
});

it('[AC-F1-08ct-UNIT#3] a notice withdrawn by an extension, or of the session before, is forgotten', () => {
  const h = shell(true);
  h.set({ notice: IDLE });
  h.set({ notice: null });
  h.set({ live: false, now: IDLE.endsAt + LEAD });
  expect(h.reason()).toBe('invalid');

  h.set({ live: true, now: NOW });
  h.set({ notice: ABSOLUTE });
  h.set({ live: false, notice: null, now: ABSOLUTE.endsAt });
  expect(h.reason()).toBe('absolute');
  h.set({ live: true });
  h.set({ live: false });
  expect(h.reason()).toBe('invalid');
});

it('[AC-F1-08ct-UNIT#4] none after 【退出】, nor on a login page opened without a session', () => {
  const left = shell(true);
  left.set({ notice: IDLE });
  left.set({ live: false, notice: null, byUser: true, now: IDLE.endsAt });
  expect(left.reason()).toBeUndefined();
  cleanup();

  const opened = shell(false);
  expect(opened.reason()).toBeUndefined();
  opened.set({});
  expect(opened.reason()).toBeUndefined();
});

it('[AC-F1-08ct-UNIT#5] a guard without the optional methods breaks nothing; without a clock the system time counts', () => {
  expect(signOutReasonOf({}, null)).toBeUndefined();
  expect(signOutReasonOf({ signedOutByUser: () => false }, null)).toBe('invalid');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(IDLE.endsAt);
  expect(signOutReasonOf({ signedOutByUser: () => false }, IDLE)).toBe('idle');

  let live = true;
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  };
  const bare = { getToken: () => (live ? 'example-admin-token' : null) };
  for (const auth of [bare, undefined]) {
    live = true;
    const { result } = renderHook(() => useSignOutReason(auth, subscribe));
    live = false;
    act(() => {
      for (const listener of [...listeners]) listener();
    });
    expect(result.current.reason).toBeUndefined();
    cleanup();
  }
});

it("[AC-F1-08ct-UNIT#13] a notice given, changed or withdrawn renders nothing; only the session's end does", () => {
  const h = shell(true);
  const before = h.renders();
  h.set({ notice: IDLE });
  h.set({ notice: null });
  h.set({ notice: ABSOLUTE });
  h.set({});
  expect(h.renders()).toBe(before);
  h.set({ live: false, notice: null, now: ABSOLUTE.endsAt });
  expect(h.renders()).toBeGreaterThan(before);
  expect(h.reason()).toBe('absolute');
  expect(h.listeners.size).toBe(1);
  h.unmount();
  expect(h.listeners.size).toBe(0);
});

it('[AC-F1-08ct-UNIT#10] a later notification keeps the reason, forget() drops it, effects run twice make none', () => {
  for (const strict of [false, true]) {
    const h = shell(true, strict);
    expect(h.reason()).toBeUndefined();
    h.set({ notice: IDLE });
    h.set({ live: false, notice: null, now: IDLE.endsAt });
    h.set({});
    expect(h.reason()).toBe('idle');
    h.forget();
    h.set({});
    expect(h.reason()).toBeUndefined();
    cleanup();
  }
});
