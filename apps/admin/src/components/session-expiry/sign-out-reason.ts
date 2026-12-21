// Why the session ended, for the login page (F1-08ct). The shell infers it from the 「登录即将到期」
// notice that stood last and from the guard's clock; since F1-08cz a guard that ended the session by
// its own clock also says which end it found (endedBy), for an end no notice had announced (the
// computer slept through the notice window). Display only.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AdminAuthProvider, ExpiryNotice } from '../../providers/auth/index.ts';

/**
 * `idle` / `absolute`: the end the notice announced was reached; `invalid`: ended otherwise (the
 * server refused the session), or by an end no notice had announced.
 */
export type SignOutReason = ExpiryNotice['kind'] | 'invalid';

type SignOutGuard = Pick<
  AdminAuthProvider,
  'getToken' | 'getExpiryNotice' | 'now' | 'signedOutByUser' | 'endedBy'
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
  const ended = guard.endedBy?.() ?? null;
  if (ended !== null) return ended;
  return byUser === undefined ? undefined : 'invalid';
}

export interface SignOutReasonState {
  /** Undefined while a session lasts and on a login page opened without a session before it. */
  readonly reason: SignOutReason | undefined;
  /** Drops the reason (【换账号】: it was about the account before). Stable. */
  readonly forget: () => void;
}

function liveOf(auth: SignOutGuard | undefined): boolean {
  return auth !== undefined && auth.getToken() !== null;
}

/**
 * The reason to show on the login page: set when the guard's session ends, whether or not the shell
 * had taken over from the login page by then, and gone with the next session.
 *
 * F1-08cz: whether the guard's session was live is noted at the first render with that guard. A
 * session live then and already over when the subscription below starts (the guard ended it in
 * between, e.g. in its own start()) still gets its reason; a page opened without a live session
 * (none stored, or a stored one already over) gets none.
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
  // The guard lastNotice (and the reason shown) came from. Another guard starts afresh: the old
  // one's notice must not explain the new one's end, nor its reason stay on the login page.
  const noticeGuard = useRef(auth);
  // Noted once per guard, during the render that first sees it (state, so a discarded render or a
  // StrictMode re-run keeps the same record).
  const [first, setFirst] = useState(() => ({ auth, live: liveOf(auth) }));
  if (first.auth !== auth) setFirst({ auth, live: liveOf(auth) });
  const firstLive = first.auth === auth && first.live;
  // The record whose end before the subscription was already reported (effects may run again).
  const reportedFirst = useRef<typeof first | null>(null);
  useEffect(() => {
    // Only when the guard changed: an effect run again for the same guard (StrictMode, `first`
    // settling) keeps both.
    if (noticeGuard.current !== auth) {
      noticeGuard.current = auth;
      lastNotice.current = null;
      setReason(undefined);
    }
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
    if (!live && firstLive && reportedFirst.current !== first) {
      reportedFirst.current = first;
      setReason(signOutReasonOf(auth, lastNotice.current));
    }
    return subscribe(() => {
      const wasLive = live;
      live = auth.getToken() !== null;
      keepNotice();
      if (live === wasLive) return;
      setReason(live ? undefined : signOutReasonOf(auth, lastNotice.current));
    });
  }, [auth, subscribe, first, firstLive]);
  const forget = useCallback(() => setReason(undefined), []);
  return { reason, forget };
}
