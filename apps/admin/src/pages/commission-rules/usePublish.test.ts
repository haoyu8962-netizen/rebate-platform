// @vitest-environment jsdom
// The result-unknown marker of a publish: kept until the version has been read back (AC-F1-08cl-034
// #4), and what each state read back leads to.
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { readUnknown } from '../../components/unknown-marker/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { COMMISSION_RULES_MENU_ID } from './route.ts';
import { usePublish } from './usePublish.ts';

const getIdentity = () => Promise.resolve({ admin_id: 'admin-1' });
vi.mock('@refinedev/core', () => ({ useActiveAuthProvider: () => ({ getIdentity }) }));
const publish = vi.fn<() => Promise<unknown>>();
const detail = vi.fn<() => Promise<unknown>>();
vi.mock('./api.ts', () => ({ useRulesApi: () => ({ publish, detail }) }));

afterEach(() => window.sessionStorage.clear());

it('[F1-10m-REVIEW-UNIT#8] 发布没有回应：标记留着，查询失败也留着；查到还是草稿就清掉、可以再确认', async () => {
  const clock = { now: () => Date.parse('2026-12-10T04:00:00Z') };
  const scope = { page: COMMISSION_RULES_MENU_ID, account: 'admin-1' };
  const marked = () => readUnknown(scope) !== undefined;
  const onPublished = vi.fn();
  const hook = renderHook(() =>
    usePublish({
      versionId: 'v4',
      trialId: 't1',
      clock,
      onPublished,
      onFailed: vi.fn(),
      onOver: vi.fn(),
    }),
  );
  await act(async () => undefined);
  publish.mockRejectedValueOnce(
    new AdminApiError({ code: -1, msg: '', data: null, httpStatus: 0, kind: 'network' }),
  );
  await act(async () => hook.result.current.submit());
  await waitFor(() => expect(hook.result.current.phase.step).toBe('unknown'));
  expect(marked()).toBe(true);
  detail.mockRejectedValueOnce(
    new AdminApiError({ code: -1, msg: '', data: null, httpStatus: 0, kind: 'network' }),
  );
  await act(async () => hook.result.current.query());
  expect(hook.result.current.phase.step).toBe('unknown');
  expect(marked()).toBe(true);
  detail.mockResolvedValueOnce({ status: 'draft' });
  await act(async () => hook.result.current.query());
  expect(hook.result.current.phase).toEqual({ step: 'confirm', unchanged: true });
  expect(marked()).toBe(false);
  publish.mockResolvedValueOnce({ status: 'published' });
  await act(async () => hook.result.current.submit());
  expect(onPublished).toHaveBeenCalledTimes(1);
  expect(marked()).toBe(false);
});

it.each([
  ['revoked', 'revokedAfter'],
  ['missing', 'gone'],
] as const)(
  '[F1-08cl-UNIT#28] 发布没有回应、查到 %s：清掉标记并交给列表说明，不当成发布成功',
  async (state, told) => {
    const scope = { page: COMMISSION_RULES_MENU_ID, account: 'admin-1' };
    const onOver = vi.fn();
    const onPublished = vi.fn();
    const clock = { now: () => Date.parse('2026-12-10T04:00:00Z') };
    const hook = renderHook(() =>
      usePublish({ versionId: 'v4', trialId: 't1', clock, onPublished, onFailed: vi.fn(), onOver }),
    );
    await act(async () => undefined);
    publish.mockRejectedValueOnce(
      new AdminApiError({ code: -1, msg: '', data: null, httpStatus: 0, kind: 'network' }),
    );
    await act(async () => hook.result.current.submit());
    if (state === 'revoked') detail.mockResolvedValueOnce({ status: 'revoked' });
    else
      detail.mockRejectedValueOnce(
        new AdminApiError({
          code: 20001,
          msg: '',
          data: { fields: ['rule_version_id'] },
          httpStatus: 400,
          kind: 'api',
        }),
      );
    await act(async () => hook.result.current.query());
    expect(onOver).toHaveBeenCalledExactlyOnceWith(told);
    expect(onPublished).not.toHaveBeenCalled();
    expect(readUnknown(scope)).toBeUndefined();
  },
);
