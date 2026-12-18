// @vitest-environment jsdom
import { act } from 'react';
import { screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { NOW, TITLES, rejected } from '../admin-auth/fixtures.ts';
import {
  MINUTE,
  PERMISSIONS,
  continueSession,
  expectPage,
  expectReminder,
  login,
  mount,
  reminder,
  unmount,
} from './helpers.ts';

async function signedIn() {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(NOW);
  const h = mount();
  await login();
  await expectPage('withdrawals');
  let elapsed = 0;
  return {
    ...h,
    async advanceTo(ms: number) {
      await act(async () => {
        h.setNow(NOW + ms);
        await vi.advanceTimersByTimeAsync(ms - elapsed);
      });
      elapsed = ms;
    },
  };
}

function permissionReads(h: ReturnType<typeof mount>): number {
  return h.requests.filter((r) => r.method === 'GET' && r.path === PERMISSIONS).length;
}

async function expectLoggedOut(): Promise<void> {
  await waitFor(() => expect(window.location.pathname).toBe('/login'));
  expect(screen.queryByRole('heading', { name: TITLES.credentials })).not.toBeNull();
  expect(screen.queryByText('page:withdrawals')).toBeNull();
  expect(reminder()).toBeNull();
}

it(
  '[AC-F1-08cs-EXPIRY#1] 空闲到期前两分钟提醒，倒计时与鼠标键盘活动不发请求、不续期',
  { timeout: 120_000 },
  async () => {
    const h = await signedIn();
    const requests = h.requests.length;
    await h.advanceTo(28 * MINUTE - 1000);
    const early = reminder();
    await h.advanceTo(28 * MINUTE);
    expect(within(expectReminder()).queryByRole('button', { name: '继续使用' })).not.toBeNull();
    expect(early).toBeNull();
    expect(h.requests).toHaveLength(requests);

    await act(async () => {
      document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    });
    await h.advanceTo(30 * MINUTE);
    await expectLoggedOut();
    expect(h.requests).toHaveLength(requests);
  },
);

it(
  '[AC-F1-08cs-EXPIRY#2] 继续使用只读一次本人权限，成功后从此次成功重新计算空闲到期',
  { timeout: 120_000 },
  async () => {
    const h = await signedIn();
    const reads = permissionReads(h);
    const requests = h.requests.length;
    await h.advanceTo(28 * MINUTE);
    await continueSession();
    await waitFor(() => expect(reminder()).toBeNull());
    expect(permissionReads(h)).toBe(reads + 1);
    expect(h.requests).toHaveLength(requests + 1);

    await h.advanceTo(30 * MINUTE);
    await expectPage('withdrawals');
    expect(reminder()).toBeNull();
    await h.advanceTo(56 * MINUTE - 1000);
    expect(reminder()).toBeNull();
    await h.advanceTo(56 * MINUTE);
    expectReminder();
    await h.advanceTo(58 * MINUTE);
    await expectLoggedOut();
    expect(h.requests).toHaveLength(requests + 1);
  },
);

it(
  '[AC-F1-08cs-EXPIRY#3] 续期网络失败保留提醒且原时刻退出，10001 则立即结束会话',
  { timeout: 120_000 },
  async () => {
    const h = await signedIn();
    await h.advanceTo(28 * MINUTE);
    const reads = permissionReads(h);
    h.queue(PERMISSIONS, () => Promise.reject(new Error('example offline')));
    await continueSession();
    await waitFor(() => expect(expectReminder().textContent).toContain('没有续上'));
    expect(permissionReads(h)).toBe(reads + 1);
    await h.advanceTo(30 * MINUTE);
    await expectLoggedOut();
    expect(permissionReads(h)).toBe(reads + 1);
    unmount();
    vi.useRealTimers();

    const second = await signedIn();
    await second.advanceTo(28 * MINUTE);
    const before = permissionReads(second);
    second.queue(PERMISSIONS, () => rejected(10001));
    await continueSession();
    await expectLoggedOut();
    expect(permissionReads(second)).toBe(before + 1);
  },
);

it(
  '[AC-F1-08cs-EXPIRY#4] 持续成功请求也不能延长绝对有效期，最后两分钟仅提示重新登录',
  { timeout: 120_000 },
  async () => {
    const h = await signedIn();
    for (let minute = 20; minute < 480; minute += 20) {
      await h.advanceTo(minute * MINUTE);
      expect(reminder()).toBeNull();
      await act(async () => {
        h.auth.recordSuccessfulRequest();
      });
    }
    await h.advanceTo(478 * MINUTE);
    const dialog = expectReminder();
    expect(dialog.textContent).toContain('重新登录');
    expect(within(dialog).queryByRole('button', { name: '继续使用' })).toBeNull();
    await h.advanceTo(480 * MINUTE);
    await expectLoggedOut();
  },
);

it(
  '[AC-F1-08cs-EXPIRY#5] 普通成功请求推迟空闲提醒与到期时刻，续期后仍会提前两分钟提醒',
  { timeout: 120_000 },
  async () => {
    const h = await signedIn();
    await h.advanceTo(20 * MINUTE);
    await act(async () => {
      h.auth.recordSuccessfulRequest();
    });
    await h.advanceTo(28 * MINUTE);
    expect(reminder()).toBeNull();
    await h.advanceTo(30 * MINUTE);
    await expectPage('withdrawals');
    expect(reminder()).toBeNull();
    await h.advanceTo(48 * MINUTE - 1000);
    expect(reminder()).toBeNull();
    await h.advanceTo(48 * MINUTE);
    expect(within(expectReminder()).queryByRole('button', { name: '继续使用' })).not.toBeNull();
    await h.advanceTo(50 * MINUTE);
    await expectLoggedOut();
  },
);
