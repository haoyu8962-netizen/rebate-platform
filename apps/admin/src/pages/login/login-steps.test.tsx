import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AdminAuthProvider, LoginError, LoginSnapshot } from '../../providers/auth/index.ts';
import { loginText } from '../../texts/login.ts';
import { LoginPage } from './index.ts';

beforeEach(() => {
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: false,
    media,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The provider's store, moved by hand; `login` answers when the test settles it. */
function mount(first: LoginSnapshot, passwordOnly?: boolean) {
  let snapshot = first;
  const listeners = new Set<() => void>();
  let settle: (success: boolean) => void = () => {};
  const submitted: unknown[] = [];
  const move = (next: LoginSnapshot): void => {
    snapshot = next;
    for (const listener of listeners) listener();
  };
  const auth = {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => snapshot,
    resetLogin: () => {},
    getToken: () => 'example-admin-token',
    login: (params: unknown) => {
      submitted.push(params);
      return new Promise((resolve) => {
        settle = (success) => resolve({ success });
      });
    },
  } as unknown as AdminAuthProvider;
  const onComplete = vi.fn();
  render(
    <LoginPage
      authProvider={auth}
      environment="test"
      passwordOnly={passwordOnly}
      onComplete={onComplete}
    />,
  );
  return {
    onComplete,
    succeed: (next: LoginSnapshot) =>
      act(async () => {
        move(next);
        settle(true);
      }),
    submitted,
    show: (next: LoginSnapshot) => act(async () => move(next)),
    fail: (error: LoginError) =>
      act(async () => {
        move({ ...snapshot, error });
        settle(false);
      }),
  };
}

const steps = () => {
  const bar = screen.queryByRole('group', { name: loginText('steps.label') });
  if (bar === null) return [];
  return Array.from(bar.querySelectorAll('.ant-steps-item'), (item) =>
    item.classList.contains('ant-steps-item-finish')
      ? 'finish'
      : item.classList.contains('ant-steps-item-process')
        ? 'process'
        : 'wait',
  );
};

it('[AC-ADMUI-SH4-UNIT#1] 首次登录要改密码的是三步，不用改的是两步；重新登录后不留三步', async () => {
  const page = mount({ step: 'credentials', username: '' });
  expect(steps()).toEqual(['process', 'wait']);
  await page.show({ step: 'change_password', username: 'ops-yi' });
  expect(steps()).toEqual(['finish', 'process', 'wait']);
  await page.show({ step: 'bind_totp', username: 'ops-yi' });
  expect(steps()).toEqual(['finish', 'finish', 'process']);
  await page.show({ step: 'credentials', username: 'ops-yi' });
  await page.show({ step: 'bind_totp', username: 'ops-yi' });
  expect(steps()).toEqual(['finish', 'process']);
});

it('刚关掉两步验证回到第一页：不预告动态码这一步', () => {
  mount({ step: 'credentials', username: '' }, true);
  expect(steps()).toEqual([]);
});

it('[AC-ADMUI-SH4-UNIT#2] 核对动态码时输入框锁定，没通过后光标回到输入框', async () => {
  const page = mount({ step: 'totp', username: 'ops-yi' });
  const input = screen.getByRole<HTMLInputElement>('textbox', { name: loginText('totp.label') });
  input.focus();
  fireEvent.change(input, { target: { value: '123456' } });
  await act(async () => {
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });
  });
  expect(input.disabled).toBe(true);
  await page.fail({ key: 'error.20002.totp_invalid' });
  expect(input.disabled).toBe(false);
  expect(input.value).toBe('');
  expect(document.activeElement).toBe(input);
});

it('[AC-ADMUI-SH4-UNIT#3] 动态码输错只出一条提示，输入说明让位给它；两种第二步都一样', async () => {
  const page = mount({ step: 'totp', username: 'ops-yi' });
  const input = () => screen.getByRole('textbox', { name: loginText('totp.label') });
  const described = () =>
    (input().getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map((id) => document.getElementById(id)?.textContent ?? '');
  expect(described()).toEqual([loginText('totp.hint')]);
  await page.show({
    step: 'totp',
    username: 'ops-yi',
    error: { key: 'error.20002.totp_invalid' },
  });
  expect(screen.queryByText(loginText('totp.hint'))).toBeNull();
  expect(described()).toEqual([loginText('error.20002.totp_invalid')]);
  const secret = {
    totp_secret: 'JBSWY3DPEHPK3PXP',
    otpauth_uri: 'otpauth://totp/a?secret=JBSWY3DPEHPK3PXP',
  };
  await page.show({ step: 'bind_totp', username: 'ops-yi', secret });
  expect(described()).toEqual([loginText('bind.step3')]);
  expect(document.querySelectorAll('.ant-alert')).toHaveLength(0);
  await page.show({
    step: 'bind_totp',
    username: 'ops-yi',
    secret,
    error: { key: 'error.20002.totp_bind_invalid' },
  });
  expect(document.querySelectorAll('.ant-alert')).toHaveLength(1);
  expect(described()).toEqual([
    loginText('error.20002.totp_bind_invalid'),
    loginText('bind.step3'),
  ]);
});

it('[AC-ADMUI-SH4-UNIT#4] 密钥还没取到时，在动态码框按回车也不提交', async () => {
  const page = mount({ step: 'bind_totp', username: 'ops-yi', secretLoading: true });
  const input = screen.getByRole('textbox', { name: loginText('bind.label') });
  const enter = () =>
    act(async () => {
      fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });
    });
  fireEvent.change(input, { target: { value: '123456' } });
  await enter();
  expect(page.submitted).toEqual([]);
  await page.show({
    step: 'bind_totp',
    username: 'ops-yi',
    secret: { totp_secret: 'JBSWY3DPEHPK3PXP', otpauth_uri: 'otpauth://totp/a?secret=JBSW' },
  });
  await enter();
  expect(page.submitted).toEqual([{ step: 'bind_totp', code: '123456' }]);
});

it('[AC-ADMUI-SH4-UNIT#5] 核对动态码期间没有哪一格还显示光标框', async () => {
  mount({ step: 'totp', username: 'ops-yi' });
  const input = screen.getByRole('textbox', { name: loginText('totp.label') });
  act(() => input.focus());
  expect(document.querySelectorAll('[data-active]')).toHaveLength(1);
  fireEvent.change(input, { target: { value: '123456' } });
  await act(async () => {
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });
  });
  expect(document.querySelectorAll('[data-active]')).toHaveLength(0);
});

it('[AC-ADMUI-SH4-UNIT#6] 新密码框下写明要求，被服务端退回时要求仍在，读屏先读错误再读要求', async () => {
  const page = mount({ step: 'change_password', username: 'ops-yi' });
  const described = (label: string) =>
    (screen.getByLabelText(label, { exact: true }).getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map((id) => document.getElementById(id)?.textContent ?? '');
  const rule = '至少 10 位，不能与初始密码或账号相同';
  expect(screen.getAllByText(rule)).toHaveLength(1);
  expect(described(loginText('password.new'))).toEqual([rule]);
  expect(described(loginText('password.confirm'))).toEqual(['']);
  await page.show({
    step: 'change_password',
    username: 'ops-yi',
    error: { key: 'error.20001', fields: ['new_password'] },
  });
  expect(screen.getAllByText(rule)).toHaveLength(1);
  expect(described(loginText('password.new'))).toEqual([loginText('field.invalid'), rule]);
});

it('只用密码就登录完成的，账号密码步和改密码步都直接进入后台，不出现动态码', async () => {
  const page = mount({ step: 'credentials', username: '' });
  const type = (key: Parameters<typeof loginText>[0], value: string) =>
    fireEvent.change(screen.getByLabelText(loginText(key), { selector: 'input' }), {
      target: { value },
    });
  const next = () =>
    act(async () => {
      fireEvent.click(screen.getByRole('button', { name: loginText('next') }));
    });
  type('credentials.username', 'ops-yi');
  type('credentials.password', 'p');
  await next();
  await page.succeed({ step: 'done', username: 'ops-yi', finishedAt: 'credentials' });
  expect(page.onComplete).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('textbox', { name: loginText('totp.label') })).toBeNull();
  expect(screen.getByLabelText(loginText('credentials.username'))).toBeTruthy();

  await page.show({ step: 'change_password', username: 'ops-yi' });
  expect(page.onComplete).toHaveBeenCalledTimes(1);
  type('password.new', 'n');
  type('password.confirm', 'n');
  await next();
  await page.succeed({ step: 'done', username: 'ops-yi', finishedAt: 'change_password' });
  expect(page.onComplete).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('textbox', { name: loginText('totp.label') })).toBeNull();
});
