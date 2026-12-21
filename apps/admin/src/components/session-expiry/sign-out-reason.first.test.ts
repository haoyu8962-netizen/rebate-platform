// F1-08cz: the reason over a guard that says which end it found itself (endedBy), and a session that
// was live at the first render but already over when the subscription starts (the guard ended it in
// between, as in its own start()). A page opened without a live session still gets none.
import { act, cleanup, renderHook } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, expect, it } from 'vitest';
import type { ExpiryNotice } from '../../providers/auth/index.ts';
import { signOutReasonOf, useSignOutReason } from './sign-out-reason.ts';

const NOW = Date.parse('2026-10-07T10:00:00+08:00');
const IDLE: ExpiryNotice = { kind: 'idle', endsAt: NOW + 120_000 };

afterEach(() => {
  cleanup();
});

type Ended = ExpiryNotice['kind'] | null;

/** A hand-driven guard; `end()` ends its session the way its timer or start() does. */
function guard(live: boolean, ended: Ended = null) {
  let state = { live, ended, byUser: false, notice: null as ExpiryNotice | null, now: NOW };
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
    endedBy: () => state.ended,
  };
  return {
    auth,
    subscribe,
    listeners,
    /** Ends the session without telling anyone yet (no subscriber may be there). */
    end(kind: Ended) {
      state = { ...state, live: false, ended: kind };
      for (const listener of [...listeners]) listener();
    },
    set(next: Partial<typeof state>) {
      state = { ...state, ...next };
      act(() => {
        for (const listener of [...listeners]) listener();
      });
    },
  };
}

type Guard = ReturnType<typeof guard>;

/**
 * The shell: an effect declared before the hook's own (like `ownAuth.start()` in App.tsx) may end
 * the session; it runs between the first render and the subscription.
 */
function mount(first: Guard, endOnStart: Ended | undefined, strict: boolean) {
  return renderHook(
    ({ g }: { g: Guard }) => {
      useEffect(() => {
        if (endOnStart !== undefined) g.end(endOnStart);
      }, [g]);
      return useSignOutReason(g.auth, g.subscribe);
    },
    { initialProps: { g: first }, reactStrictMode: strict },
  );
}

it('[AC-F1-08cz-UNIT#2] signOutReasonOf: 【退出】 first, then a reached notice, then the guard’s own kind, else invalid', () => {
  const base = { signedOutByUser: () => false, now: () => IDLE.endsAt };
  expect(signOutReasonOf({ ...base, endedBy: () => 'absolute' }, null)).toBe('absolute');
  expect(signOutReasonOf({ ...base, endedBy: () => 'absolute' }, IDLE)).toBe('idle');
  expect(signOutReasonOf({ ...base, endedBy: () => null }, null)).toBe('invalid');
  expect(signOutReasonOf({ ...base, endedBy: () => 'idle' }, { ...IDLE, endsAt: NOW + 1e9 })).toBe(
    'idle',
  );
  expect(
    signOutReasonOf({ ...base, signedOutByUser: () => true, endedBy: () => 'idle' }, IDLE),
  ).toBeUndefined();
  expect(signOutReasonOf({ endedBy: () => 'idle' }, null)).toBe('idle');
});

it('[AC-F1-08cz-UNIT#2] without a live session at the first render (none, or a stored one already over) no reason', () => {
  for (const strict of [false, true]) {
    // Opened at /login with nothing stored.
    const none = guard(false);
    const a = mount(none, undefined, strict);
    expect(a.result.current.reason).toBeUndefined();
    none.set({});
    expect(a.result.current.reason).toBeUndefined();
    cleanup();

    // A stored session found over while the guard was built: it says idle, the page still says
    // nothing, also after start() and later notifications.
    const expired = guard(false, 'idle');
    const b = mount(expired, 'idle', strict);
    expect(b.result.current.reason).toBeUndefined();
    expired.set({});
    expect(b.result.current.reason).toBeUndefined();
    cleanup();
  }
});

it('[AC-F1-08cz-UNIT#2] live at the first render and ended before the subscription: the reason is given once, StrictMode alike', () => {
  for (const strict of [false, true]) {
    for (const kind of ['idle', 'absolute'] as const) {
      const g = guard(true);
      const view = mount(g, kind, strict);
      expect(view.result.current.reason).toBe(kind);
      expect(g.listeners.size).toBe(1);
      // A later notification keeps it; forget() drops it and nothing brings it back.
      g.set({});
      expect(view.result.current.reason).toBe(kind);
      act(() => view.result.current.forget());
      g.set({});
      expect(view.result.current.reason).toBeUndefined();
      // The next session and its end by the server still work as before.
      g.set({ live: true, ended: null });
      expect(view.result.current.reason).toBeUndefined();
      g.set({ live: false, ended: null });
      expect(view.result.current.reason).toBe('invalid');
      cleanup();
    }
  }
});

it('[AC-F1-08cz-UNIT#2] a subscribed guard that ends by its own clock without a notice gives its kind', () => {
  const g = guard(true);
  const view = mount(g, undefined, false);
  expect(view.result.current.reason).toBeUndefined();
  g.set({ live: false, ended: 'absolute' });
  expect(view.result.current.reason).toBe('absolute');
});

it('[AC-F1-08cz-UNIT#2] another guard: judged by its own first render', () => {
  for (const strict of [false, true]) {
    const first = guard(false);
    const view = mount(first, 'idle', strict);
    expect(view.result.current.reason).toBeUndefined();
    // The next guard is live when the shell first renders with it, and ends before subscribing.
    const next = guard(true);
    view.rerender({ g: next });
    expect(view.result.current.reason).toBe('idle');
    expect(first.listeners.size).toBe(0);
    expect(next.listeners.size).toBe(1);
    cleanup();
  }
});

it('[AC-F1-08cz-UNIT#9] another guard: the old guard’s idle notice does not explain the new one’s end', () => {
  for (const strict of [false, true]) {
    const old = guard(true);
    const next = guard(true);
    // Only the new guard ends between its first render and the subscription (its own start()).
    const view = renderHook(
      ({ g }: { g: Guard }) => {
        useEffect(() => {
          if (g === next) g.end('absolute');
        }, [g]);
        return useSignOutReason(g.auth, g.subscribe);
      },
      { initialProps: { g: old }, reactStrictMode: strict },
    );
    old.set({ notice: IDLE });
    expect(view.result.current.reason).toBeUndefined();
    // Past the old notice's end by the new guard's clock: read with that notice, it would say idle.
    next.set({ now: IDLE.endsAt });
    view.rerender({ g: next });
    expect(view.result.current.reason).toBe('absolute');
    expect(old.listeners.size).toBe(0);
    expect(next.listeners.size).toBe(1);
    cleanup();
  }
});

it('[AC-F1-08cz-UNIT#9] another guard: the old guard’s reason is dropped, whether the new one is live or not', () => {
  for (const strict of [false, true]) {
    for (const nextLive of [true, false]) {
      const old = guard(true);
      const view = mount(old, undefined, strict);
      old.set({ live: false, ended: 'idle' });
      expect(view.result.current.reason).toBe('idle');
      const next = guard(nextLive);
      view.rerender({ g: next });
      expect(view.result.current.reason).toBeUndefined();
      // The new guard's own end is told as before.
      next.set({ live: true });
      next.set({ live: false, ended: 'absolute' });
      expect(view.result.current.reason).toBe('absolute');
      cleanup();
    }
  }
});
