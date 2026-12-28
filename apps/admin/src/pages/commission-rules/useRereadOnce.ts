import { useEffect, useState } from 'react';

/**
 * A version published 「发布后立即生效」 takes effect at the first whole second after the server's
 * publishing moment, up to a second after its answer.
 */
export const EFFECT_WAIT_MS = 1_100;

/**
 * Reads again once, when that second has passed: a list read right after the publication still
 * calls the version before it the one in effect. `pending` is what the server answered; the clock
 * of this computer is not asked.
 */
export function useRereadOnce(pending: boolean, reread: () => void): void {
  const [done, setDone] = useState(false);
  const waiting = pending && !done;
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => {
      setDone(true);
      reread();
    }, EFFECT_WAIT_MS);
    return () => clearTimeout(timer);
  }, [waiting, reread]);
}
