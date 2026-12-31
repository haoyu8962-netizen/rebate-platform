import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { shownOf, useRead } from './useRead.ts';

afterEach(cleanup);

interface Props {
  readonly id: string;
  readonly keep: string;
}

/** Reads whose answers the test gives by key, in any order. */
function harness(first: Props) {
  const answers = new Map<string, PromiseWithResolvers<string>>();
  const { result, rerender } = renderHook(
    ({ id, keep }: Props) =>
      useRead({
        key: id,
        keep,
        read: () => {
          const answer = Promise.withResolvers<string>();
          answers.set(id, answer);
          return answer.promise;
        },
      }),
    { initialProps: first },
  );
  return {
    result,
    rerender,
    answer: (id: string, text: string) => act(async () => answers.get(id)?.resolve(text)),
    fail: (id: string) => act(async () => answers.get(id)?.reject(new Error(id))),
  };
}

it('[AC-F1-08cj-UNIT#20] 晚到的旧回答不盖掉新的', async () => {
  const h = harness({ id: 'old', keep: 'k' });
  h.rerender({ id: 'new', keep: 'k' });
  await h.answer('new', 'fresh');
  await h.answer('old', 'stale');
  expect(h.result.current).toEqual({ status: 'ready', data: 'fresh' });
});

it('[AC-F1-08cj-UNIT#21] 换页时先留着旧结果，写成功后的重读与读取失败都不留', async () => {
  const h = harness({ id: 'p1', keep: 'round 0' });
  expect(shownOf(h.result.current)).toBeUndefined();
  await h.answer('p1', 'page 1');
  h.rerender({ id: 'p2', keep: 'round 0' });
  expect(h.result.current.status).toBe('loading');
  expect(shownOf(h.result.current)).toBe('page 1');
  h.rerender({ id: 'p2 again', keep: 'round 1' });
  expect(shownOf(h.result.current)).toBeUndefined();
  await h.fail('p2 again');
  expect(h.result.current.status).toBe('failed');
  expect(shownOf(h.result.current)).toBeUndefined();
});
