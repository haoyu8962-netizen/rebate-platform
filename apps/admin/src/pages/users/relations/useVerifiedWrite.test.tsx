// 档位（BR-ID-34）：none 直接提交、10003 只是一次失败；sudo 先提交、10003 才验证；默认 strict 仍先验证。
import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { StepUpWaiverContext } from '../../../components/step-up/index.ts';
import { AdminApiError } from '../../../providers/data/index.ts';
import { useVerifiedWrite } from './useVerifiedWrite.ts';

const custom = vi.fn();
vi.mock('@refinedev/core', () => ({ useDataProvider: () => () => ({ custom }) }));

afterEach(() => {
  cleanup();
  custom.mockReset();
});

const URL = '/admin/v1/users/u-1/level';
const BODY = { level: 'L2', reason: 'example' };
const SENT = { url: URL, method: 'post', payload: BODY };
const refused = new AdminApiError({
  kind: 'api',
  code: 10003,
  msg: '',
  data: null,
  httpStatus: 403,
});

function mount(stepUp?: 'none' | 'sudo', waived = false) {
  const onSaved = vi.fn();
  const onFailed = vi.fn();
  const { result } = renderHook(
    () =>
      useVerifiedWrite<typeof BODY>({
        url: URL,
        onSaved,
        onFailed,
        ...(stepUp === undefined ? {} : { stepUp }),
      }),
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <StepUpWaiverContext value={waived}>{children}</StepUpWaiverContext>
      ),
    },
  );
  return { result, onSaved, onFailed };
}

it('不需要验证：直接提交一次、不带凭证；在途时再提交不发', async () => {
  let answer!: (value: unknown) => void;
  custom.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  const { result, onSaved } = mount('none');
  act(() => {
    result.current.start(BODY);
    result.current.start(BODY);
  });
  expect(result.current.phase).toBe('sending');
  act(() => result.current.start(BODY));
  expect(custom.mock.calls).toEqual([[SENT]]);
  await act(async () => answer({ data: { user_id: 'u-1' } }));
  expect(onSaved.mock.calls).toEqual([[{ user_id: 'u-1' }]]);
  expect(result.current.phase).toBe('idle');
});

it.each([false, true])(
  '不需要验证（免验证账号 %s）：10003 当普通失败交回，不弹验证、不重发',
  async (waived) => {
    custom.mockRejectedValue(refused);
    const { result, onFailed } = mount('none', waived);
    await act(async () => result.current.start(BODY));
    expect(result.current.phase).toBe('idle');
    expect(onFailed.mock.calls).toEqual([[refused]]);
    expect(custom.mock.calls).toEqual([[SENT]]);
  },
);

it.each([false, true])(
  'sudo（免验证账号 %s）：先不带凭证提交；10003 才验证，通过后原请求体带凭证重发一次',
  async (waived) => {
    custom.mockRejectedValueOnce(refused);
    const { result, onSaved, onFailed } = mount('sudo', waived);
    await act(async () => {
      result.current.start(BODY);
      result.current.start(BODY);
    });
    expect(custom.mock.calls).toEqual([[SENT]]);
    // 还没验证过，不算「上一次验证已失效」。
    expect(result.current).toMatchObject({ phase: 'verify', again: false });

    custom.mockResolvedValue({ data: { user_id: 'u-1' } });
    await act(async () => result.current.onVerified('token'));
    expect(custom.mock.calls).toEqual([[SENT], [{ ...SENT, meta: { stepUpToken: 'token' } }]]);
    expect(onSaved.mock.calls).toEqual([[{ user_id: 'u-1' }]]);
    expect(onFailed).not.toHaveBeenCalled();
  },
);

it('sudo：取消验证后不重发、不算失败；凭证再被拒才说上一次验证已失效', async () => {
  custom.mockRejectedValue(refused);
  const { result, onFailed } = mount('sudo');
  await act(async () => result.current.start(BODY));
  act(() => result.current.cancel());
  expect(result.current.phase).toBe('idle');
  expect(custom).toHaveBeenCalledTimes(1);

  await act(async () => result.current.start(BODY));
  await act(async () => result.current.onVerified('token'));
  expect(result.current).toMatchObject({ phase: 'verify', again: true });
  expect(onFailed).not.toHaveBeenCalled();
});

it('默认：先验证，通过后带凭证发；10003 重新验证，不算失败', async () => {
  custom.mockRejectedValue(refused);
  const { result, onFailed } = mount();
  act(() => result.current.start(BODY));
  expect(result.current.phase).toBe('verify');
  expect(custom).not.toHaveBeenCalled();
  await act(async () => result.current.onVerified('token'));
  expect(custom.mock.calls).toEqual([[{ ...SENT, meta: { stepUpToken: 'token' } }]]);
  expect(result.current).toMatchObject({ phase: 'verify', again: true });
  expect(onFailed).not.toHaveBeenCalled();
});
