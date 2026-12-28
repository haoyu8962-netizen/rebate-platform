import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EFFECT_WAIT_MS, useRereadOnce } from './useRereadOnce.ts';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function harness(pending: boolean) {
  const reread = vi.fn();
  const hook = renderHook(({ on }: { readonly on: boolean }) => useRereadOnce(on, reread), {
    initialProps: { on: pending },
  });
  return { reread, ...hook };
}

it('[AC-B2-03zd-UNIT#13] 刚发布的版本还没到生效的那一秒：过了这一秒重读一次，只读一次', () => {
  const { reread, rerender } = harness(false);
  rerender({ on: true });
  vi.advanceTimersByTime(EFFECT_WAIT_MS - 1);
  expect(reread).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(reread).toHaveBeenCalledTimes(1);
  rerender({ on: false });
  rerender({ on: true });
  vi.advanceTimersByTime(EFFECT_WAIT_MS * 5);
  expect(reread).toHaveBeenCalledTimes(1);
});

it('[AC-B2-03zd-UNIT#14] 已经生效，或先离开了页面：不重读', () => {
  const settled = harness(false);
  vi.advanceTimersByTime(EFFECT_WAIT_MS * 2);
  expect(settled.reread).not.toHaveBeenCalled();
  const left = harness(true);
  left.unmount();
  vi.advanceTimersByTime(EFFECT_WAIT_MS * 2);
  expect(left.reread).not.toHaveBeenCalled();
});
