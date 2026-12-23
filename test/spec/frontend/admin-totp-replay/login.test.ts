// @vitest-environment jsdom
import { cleanup, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import type { AdminAuthProvider } from '../../../../apps/admin/src/providers/auth/index.ts';
import { SESSION, TITLES, harness, rejected, stepData } from '../admin-auth/fixtures.ts';
import {
  credentials,
  installMediaQuery,
  mountLogin,
  secretRequestCount,
} from '../admin-auth-qr/helpers.ts';

const REPLAY = '这个动态码刚刚已经用过，请等验证器换出下一个码后再输入';
const providers: AdminAuthProvider[] = [];

afterEach(() => {
  cleanup();
  for (const auth of providers.splice(0)) auth.dispose();
  vi.unstubAllGlobals();
});

async function replayAndRetry(step: 'totp' | 'bind_totp') {
  installMediaQuery();
  const user = userEvent.setup();
  const path = step === 'totp' ? '/admin/v1/auth/totp' : '/admin/v1/auth/totp/bind';
  const h = harness(step);
  h.queue(path, () => rejected(20003, { reason: 'totp_used' }));
  const { auth, onComplete } = mountLogin(providers, h);
  const requests = (url: string) => h.requests.filter((request) => request.path === url);
  const input = () => screen.getByRole('textbox', { name: '动态码' }) as HTMLInputElement;
  const submit = async (code: string) => {
    await user.type(input(), code);
    await user.click(screen.getByRole('button', { name: step === 'totp' ? '登录' : '验证并绑定' }));
  };

  await credentials();
  await screen.findByRole('heading', { name: TITLES[step] });
  const secrets = secretRequestCount(h);
  if (step === 'bind_totp') expect(secrets).toBe(1);
  await submit('654321');
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain(REPLAY);
  expect(alert.textContent).not.toContain('锁定');
  expect(document.body.textContent).not.toContain('server-message-must-not-replace-dictionary');
  expect(input().value).toBe('');
  await waitFor(() => expect(document.activeElement).toBe(input()));
  expect(screen.getByRole('heading', { name: TITLES[step] })).toBeTruthy();
  expect(screen.queryByRole('heading', { name: TITLES.credentials })).toBeNull();
  expect(screen.queryByText('身份验证器已绑定')).toBeNull();
  expect(auth.getToken()).toBeNull();
  expect(onComplete).not.toHaveBeenCalled();
  expect(requests(path)).toHaveLength(1);
  expect(secretRequestCount(h)).toBe(secrets);
  expect(requests('/admin/v1/auth/step-up/sms-codes')).toHaveLength(0);

  await submit('123456');
  await waitFor(() => expect(auth.getToken()).toBe(SESSION.admin_token));
  const ticket = stepData(step).login_ticket;
  expect(requests(path).map((request) => request.body)).toEqual([
    { login_ticket: ticket, code: '654321' },
    { login_ticket: ticket, code: '123456' },
  ]);
  expect(requests('/admin/v1/auth/login')).toHaveLength(1);
  expect(secretRequestCount(h)).toBe(secrets);
  expect(requests('/admin/v1/auth/step-up/sms-codes')).toHaveLength(0);
  return { user, onComplete };
}

it('[AC-F1-08czh-REPLAY#1] 登录第二步重放动态码：提示已用过、清空、停在第二步，换新码一次成功', async () => {
  const { onComplete } = await replayAndRetry('totp');
  await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1));
});

it('[AC-F1-08czh-REPLAY#2] 首次绑定重放动态码：同样提示、清空、停在绑定页，换新码绑定成功', async () => {
  const { user, onComplete } = await replayAndRetry('bind_totp');
  expect(await screen.findByRole('heading', { name: '身份验证器已绑定' })).toBeTruthy();
  expect(onComplete).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: '进入后台' }));
  await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1));
});
