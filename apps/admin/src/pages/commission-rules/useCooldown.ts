// 42901：从这次回答到达起，按 Retry-After（缺省 5 秒）置灰对应按钮。
import { useEffect, useState } from 'react';
import { retryAfterOf } from './model.ts';

/** True while the rate limit `cause` reports is still running; any other cause never waits. */
export function useCooldown(cause: unknown): boolean {
  const [cooled, setCooled] = useState<unknown>(undefined);
  const seconds = retryAfterOf(cause);
  useEffect(() => {
    if (seconds === undefined) return undefined;
    const timer = setTimeout(() => setCooled(() => cause), seconds * 1000);
    return () => clearTimeout(timer);
  }, [cause, seconds]);
  return seconds !== undefined && cooled !== cause;
}
