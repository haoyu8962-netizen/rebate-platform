// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { AdminAuthProvider } from '../../../../apps/admin/src/providers/auth/index.ts';
import { SECRET, harness, ok, rejected, stepData } from '../admin-auth/fixtures.ts';
import {
  click,
  code,
  credentials,
  installMediaQuery,
  mountLogin,
} from '../admin-auth-qr/helpers.ts';

const providers: AdminAuthProvider[] = [];
afterEach(() => {
  cleanup();
  for (const auth of providers.splice(0)) auth.dispose();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function enter() {
  await code('123456');
  const input = screen.getByRole('textbox', { name: '动态码' });
  expect(input).toHaveProperty('value', '123456');
  await act(async () => {
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });
  });
}

it.each(['读取失败', '重新读取中'])(
  '[AC-F1-08czl#5] 密钥%s时回车不绑定，拿到密钥后回车只绑定一次',
  async (state) => {
    installMediaQuery();
    const server = harness('bind_totp');
    const secret = '/admin/v1/auth/totp/secret';
    server.queue(secret, () => rejected(50001));
    const pending = Promise.withResolvers<Response>();
    server.queue(secret, () => pending.promise);
    const { auth, requests } = mountLogin(providers, server);
    const binds = () => requests.filter((request) => request.path === '/admin/v1/auth/totp/bind');
    await credentials();
    await waitFor(() => expect(auth.getSnapshot().error).toBeDefined());
    const submit = vi.spyOn(auth, 'login');
    // 重新获取时登录表单已经空闲，避免提交中的防连点逻辑掩盖回车绕过。
    if (state === '重新读取中') {
      await click('重新获取密钥');
      expect(auth.getSnapshot().secretLoading).toBe(true);
    }
    expect(auth.getSnapshot().secret).toBeUndefined();
    await enter();
    expect(binds()).toHaveLength(0);
    expect(submit).not.toHaveBeenCalled();
    expect(auth.getSnapshot().step).toBe('bind_totp');

    if (state === '读取失败') await click('重新获取密钥');
    await act(async () => {
      pending.resolve(ok(SECRET));
    });
    await waitFor(() => expect(auth.getSnapshot().secret).toEqual(SECRET));
    await enter();
    await waitFor(() => expect(auth.getSnapshot().step).toBe('done'));
    expect(submit).toHaveBeenCalledExactlyOnceWith({ step: 'bind_totp', code: '123456' });
    expect(binds()).toHaveLength(1);
    expect(binds()[0]).toMatchObject({
      method: 'POST',
      body: { login_ticket: stepData('bind_totp').login_ticket, code: '123456' },
    });
  },
  30_000,
);
