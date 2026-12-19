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

/** The guard and the part of the shell that reads it; `live` is the session. */
function shell(live: boolean) {
  let state = { live, now: NOW, byUser: false, notice: null as ExpiryNotice | null };
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  };
  const auth = {
    getExpiryNotice: () => state.notice,
    now: () => state.now,
    signedOutByUser: () => state.byUser,
  };
  const { result, rerender } = renderHook(() =>
    useSignOutReason({
      auth,
      subscribe,
      authenticated: state.live,
      signedIn: state.live,
    }),
  );
  return {
    reason: () => result.current,
    set(next: Partial<typeof state>) {
      state = { ...state, ...next };
      act(() => {
        for (const listener of [...listeners]) listener();
      });
      rerender();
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

  const subscribe = () => () => undefined;
  for (const auth of [{}, undefined]) {
    const { result, rerender } = renderHook(
      (live: boolean) => useSignOutReason({ auth, subscribe, authenticated: live, signedIn: live }),
      { initialProps: true },
    );
    rerender(false);
    expect(result.current).toBeUndefined();
  }
});
