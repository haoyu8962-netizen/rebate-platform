// Why the session ended, for the login page (F1-08ct). The guard does not say it: the shell infers
// it from the 「登录即将到期」 notice that stood last and from the guard's clock. Display only.
import { useState, useSyncExternalStore } from 'react';
import type { AdminAuthProvider, ExpiryNotice } from '../../providers/auth/index.ts';

/**
 * `idle` / `absolute`: the end the notice announced was reached; `invalid`: ended otherwise (the
 * server refused the session), or by an end no notice had announced.
 */
export type SignOutReason = ExpiryNotice['kind'] | 'invalid';

type SignOutGuard = Pick<AdminAuthProvider, 'getExpiryNotice' | 'now' | 'signedOutByUser'>;

/**
 * The reason the session that just ended is over; `notice` is the last one given for it. Undefined
 * after 【退出】, and for a guard that cannot tell 【退出】 from any other end.
 */
export function signOutReasonOf(
  guard: SignOutGuard,
  notice: ExpiryNotice | null,
): SignOutReason | undefined {
  const byUser = guard.signedOutByUser?.();
  if (byUser === true) return undefined;
  if (notice !== null && (guard.now?.() ?? Date.now()) >= notice.endsAt) return notice.kind;
  return byUser === undefined ? undefined : 'invalid';
}

export interface SessionState {
  readonly auth: SignOutGuard | undefined;
  /** Stable for one guard. */
  readonly subscribe: (listener: () => void) => () => void;
  /** The guard holds a live session (its login page may still show the binding-done step). */
  readonly authenticated: boolean;
  /** The shell shows. */
  readonly signedIn: boolean;
}

/**
 * The reason to show on the login page: set when the shell gives way to it, gone with the next
 * session. Undefined while signed in and for a login page opened without a session before it.
 */
export function useSignOutReason({
  auth,
  subscribe,
  authenticated,
  signedIn,
}: SessionState): SignOutReason | undefined {
  const notice = useSyncExternalStore(
    subscribe,
    () => auth?.getExpiryNotice?.() ?? null,
    () => null,
  );
  // The guard withdraws the notice with the session's end, so the last one is kept here. One
  // withdrawn while the session goes on (it was extended) announces nothing any more.
  const [lastNotice, setLastNotice] = useState<ExpiryNotice | null>(null);
  const [wasSignedIn, setWasSignedIn] = useState(signedIn);
  const [reason, setReason] = useState<SignOutReason | undefined>(undefined);
  if (notice !== lastNotice && (notice !== null || authenticated)) setLastNotice(notice);
  if (wasSignedIn !== signedIn) {
    setWasSignedIn(signedIn);
    if (!signedIn && auth !== undefined) setReason(signOutReasonOf(auth, notice ?? lastNotice));
  }
  if (authenticated && reason !== undefined) setReason(undefined);
  return reason;
}
