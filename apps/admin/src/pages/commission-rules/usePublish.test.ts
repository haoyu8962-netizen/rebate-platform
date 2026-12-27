// @vitest-environment jsdom
// The result-unknown marker of a publish whose version still reads as a draft: the first request may
// be under way at the server, so the list keeps saying so until a definite answer.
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

it('[F1-10m-REVIEW-UNIT#8] 发布没有回应、查到还是草稿就离开：标记留着；再确认成功才清掉', async () => {
  const clock = { now: () => Date.parse('2026-12-10T04:00:00Z') };
  const scope = { page: COMMISSION_RULES_MENU_ID, account: 'admin-1' };
  const marked = () => readUnknown(scope) !== undefined;
  const onPublished = vi.fn();
  const hook = renderHook(() =>
    usePublish({ versionId: 'v4', trialId: 't1', clock, onPublished, onFailed: vi.fn() }),
  );
  await act(async () => undefined);
  publish.mockRejectedValueOnce(
    new AdminApiError({ code: -1, msg: '', data: null, httpStatus: 0, kind: 'network' }),
  );
  await act(async () => hook.result.current.submit());
  await waitFor(() => expect(hook.result.current.phase.step).toBe('unknown'));
  expect(marked()).toBe(true);
  detail.mockResolvedValueOnce({ status: 'draft' });
  await act(async () => hook.result.current.query());
  expect(hook.result.current.phase).toEqual({ step: 'confirm', unchanged: true });
  expect(marked()).toBe(true);
  publish.mockResolvedValueOnce({ status: 'published' });
  await act(async () => hook.result.current.submit());
  expect(onPublished).toHaveBeenCalledTimes(1);
  expect(marked()).toBe(false);
});
