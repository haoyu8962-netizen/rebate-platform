// Why the session ended, for the login page (F1-08ct). The guard does not say it: the shell infers
// it from the 「登录即将到期」 notice that stood last and from the guard's clock. Display only.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AdminAuthProvider, ExpiryNotice } from '../../providers/auth/index.ts';

/**
 * `idle` / `absolute`: the end the notice announced was reached; `invalid`: ended otherwise (the
 * server refused the session), or by an end no notice had announced.
 */
export type SignOutReason = ExpiryNotice['kind'] | 'invalid';

type SignOutGuard = Pick<
  AdminAuthProvider,
  'getToken' | 'getExpiryNotice' | 'now' | 'signedOutByUser'
>;

/**
 * The reason the session that just ended is over; `notice` is the last one given for it. Undefined
 * after 【退出】, and for a guard that cannot tell 【退出】 from any other end.
 */
export function signOutReasonOf(
  guard: Omit<SignOutGuard, 'getToken'>,
  notice: ExpiryNotice | null,
): SignOutReason | undefined {
  const byUser = guard.signedOutByUser?.();
  if (byUser === true) return undefined;
  if (notice !== null && (guard.now?.() ?? Date.now()) >= notice.endsAt) return notice.kind;
  return byUser === undefined ? undefined : 'invalid';
}

export interface SignOutReasonState {
  /** Undefined while a session lasts and on a login page opened without a session before it. */
  readonly reason: SignOutReason | undefined;
  /** Drops the reason (【换账号】: it was about the account before). Stable. */
  readonly forget: () => void;
}

/**
 * The reason to show on the login page: set when the guard's session ends, whether or not the shell
 * had taken over from the login page by then, and gone with the next session.
 *
 * The caller holds the shell and every page, so a notice given or withdrawn must not render it: the
 * last notice is kept in a ref, and state is set only when a session starts or ends.
 * `subscribe` is the guard's, stable for one guard.
 */
export function useSignOutReason(
  auth: SignOutGuard | undefined,
  subscribe: (listener: () => void) => () => void,
): SignOutReasonState {
  const [reason, setReason] = useState<SignOutReason | undefined>(undefined);
  const lastNotice = useRef<ExpiryNotice | null>(null);
  useEffect(() => {
    if (auth === undefined) return undefined;
    let live = auth.getToken() !== null;
    // Without a notice while the session goes on, the last one announces nothing any more (the
    // session was extended, or is a new one). The guard also withdraws it with the session's end,
    // in the same notification: then the last one is what tells why.
    const keepNotice = (): void => {
      const notice = auth.getExpiryNotice?.() ?? null;
      if (notice !== null || live) lastNotice.current = notice;
    };
    keepNotice();
    return subscribe(() => {
      const wasLive = live;
      live = auth.getToken() !== null;
      keepNotice();
      if (live === wasLive) return;
      setReason(live ? undefined : signOutReasonOf(auth, lastNotice.current));
    });
  }, [auth, subscribe]);
  const forget = useCallback(() => setReason(undefined), []);
  return { reason, forget };
}
