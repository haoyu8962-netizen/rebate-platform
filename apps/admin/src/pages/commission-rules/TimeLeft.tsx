// 试算报告的剩余时间，按页面的时钟每秒看一次。只是提示：能不能发布由服务端判断。倒计时不逐秒播报。
import { useEffect, useState, type ReactElement } from 'react';
import type { MarkerClock } from '../../components/unknown-marker/index.ts';
import { hasExpired, timeLeft } from './outcome.ts';

const TICK_MS = 1000;

/** A trial report and when it arrived, by the page's clock. */
interface ReceivedTrial {
  readonly trial: { readonly expires_at: string };
  readonly generatedAt: number;
}

/** `read()` now, looked at again every second; renders only when the value changes. */
function useWatched<T extends string | boolean>(watching: boolean, read: () => T): T {
  const [, setSeen] = useState<T>();
  useEffect(() => {
    if (!watching) return undefined;
    const timer = setInterval(() => setSeen(read()), TICK_MS);
    return () => clearInterval(timer);
  });
  return read();
}

/**
 * True once the report's time has passed; without a report nothing expires. A report that was
 * already over when it arrived means this computer's clock is ahead: the server judges alone.
 */
export function useExpired(record: ReceivedTrial | undefined, clock: MarkerClock): boolean {
  const watched =
    record !== undefined && !hasExpired(record.trial.expires_at, record.generatedAt)
      ? record.trial.expires_at
      : undefined;
  return useWatched(
    watched !== undefined,
    () => watched !== undefined && hasExpired(watched, clock.now()),
  );
}

export function TimeLeft({
  expiresAt,
  clock,
}: {
  readonly expiresAt: string;
  readonly clock: MarkerClock;
}): ReactElement {
  const left = useWatched(true, () => timeLeft(expiresAt, clock.now()));
  return <span style={{ fontVariantNumeric: 'tabular-nums' }}>{left}</span>;
}
