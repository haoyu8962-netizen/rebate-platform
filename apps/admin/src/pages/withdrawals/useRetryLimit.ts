// A retry of an undetermined submission answered 42901: too many requests, judged before the
// idempotent replay, so it says nothing about the earlier send. The page stays unknown, keeps the key
// and the body, and 【重试】 waits for the Retry-After (contracts/error-codes.yaml: 5 s by default).
import { useEffect, useRef, useState } from 'react';
import { AdminApiError } from '../../providers/data/index.ts';

const RATE_LIMITED = 42901;
const DEFAULT_RETRY_AFTER_S = 5;

export function isRateLimited(cause: unknown): cause is AdminApiError {
  return cause instanceof AdminApiError && cause.kind === 'api' && cause.code === RATE_LIMITED;
}

export interface RetryLimit {
  /** 【重试】 is disabled. */
  readonly waiting: boolean;
  /** Starts the wait when `cause` is a 42901; anything else changes nothing. */
  begin(cause: unknown): void;
}

export function useRetryLimit(): RetryLimit {
  const [waiting, setWaiting] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return {
    waiting,
    begin: (cause) => {
      if (!isRateLimited(cause)) return;
      clearTimeout(timer.current);
      setWaiting(true);
      timer.current = setTimeout(
        () => setWaiting(false),
        (cause.retryAfterSeconds ?? DEFAULT_RETRY_AFTER_S) * 1000,
      );
    },
  };
}
