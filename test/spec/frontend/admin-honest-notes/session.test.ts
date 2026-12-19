// @vitest-environment jsdom
import { act } from 'react';
import { screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { NOW, TITLES, TRACE, harness } from '../admin-auth/fixtures.ts';
import { click } from '../admin-auth-qr/helpers.ts';
import {
  MINUTE,
  PERMISSIONS,
  continueSession,
  expectPage,
  expectReminder,
  expire,
  login,
  mount,
  reminder,
  unmount,
} from '../admin-session-continuity/helpers.ts';

async function signedInWithClock() {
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

async function expectLoggedOut(): Promise<void> {
  await waitFor(() => expect(window.location.pathname).toBe('/login'));
  expect(screen.queryByRole('heading', { name: TITLES.credentials })).not.toBeNull();
  expect(screen.queryByText('page:withdrawals')).toBeNull();
  expect(reminder()).toBeNull();
}

function expectReason(reason: string): void {
  const note = screen.queryAllByRole('note').find((entry) => entry.textContent?.includes(reason));
  expect(note, reason).toBeDefined();
  expect(note?.textContent).toContain('重新登录');
  expect(screen.queryAllByRole('alert')).toEqual([]);
  const username = screen.getByLabelText(/^账号/);
  expect(note!.compareDocumentPosition(username) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
}

function expectNoReason(): void {
  expect(document.body.textContent).not.toMatch(/登录已失效|没有操作|最长时限/);
  for (const note of screen.queryAllByRole('note')) {
    expect(note.textContent).not.toContain('重新登录');
  }
}

function permissionReads(h: ReturnType<typeof mount>): number {
  const reads = h.requests.filter(
    (request) => request.method === 'GET' && request.path === PERMISSIONS,
  );
  return reads.length;
}

it(
  '[AC-F1-08ct-LOGIN#1] 服务端判登录失效后的说明使用 note，重新登录后消失',
  { timeout: 120_000 },
  async () => {
    const h = mount();
    await login();
    await expectPage('withdrawals');
    await expire(h.auth);
    expectReason('登录已失效');

    await login();
    await expectPage('withdrawals');
    expect(document.body.textContent).not.toContain('登录已失效');
  },
);

it(
  '[AC-F1-08ct-LOGIN#2] 空闲到期与最长时限退出后显示各自的说明',
  { timeout: 120_000 },
  async () => {
    const idle = await signedInWithClock();
    await idle.advanceTo(28 * MINUTE);
    await idle.advanceTo(30 * MINUTE);
    await expectLoggedOut();
    expectReason('没有操作');
    unmount();
    vi.useRealTimers();

    const absolute = await signedInWithClock();
    for (let minute = 20; minute < 480; minute += 20) {
      await absolute.advanceTo(minute * MINUTE);
      await act(async () => {
        absolute.auth.recordSuccessfulRequest();
      });
    }
    await absolute.advanceTo(478 * MINUTE);
    await absolute.advanceTo(480 * MINUTE);
    await expectLoggedOut();
    expectReason('最长时限');
  },
);

it(
  '[AC-F1-08ct-LOGIN#3] 会话失效有说明，主动退出和首次打开登录页没有原因说明',
  { timeout: 120_000 },
  async () => {
    const h = mount();
    await login();
    await expectPage('withdrawals');
    await expire(h.auth);
    expectReason('登录已失效');

    await login();
    await expectPage('withdrawals');
    await click('退出');
    await expectLoggedOut();
    expectNoReason();

    unmount();
    mount(harness(), '/login');
    await expectLoggedOut();
    expectNoReason();
  },
);

it(
  '[AC-F1-08ct-EXTEND#1] 服务端续期失败的提示不指向网络，提醒保留并照常到期退出',
  { timeout: 120_000 },
  async () => {
    const h = await signedInWithClock();
    await h.advanceTo(28 * MINUTE);
    const reads = permissionReads(h);
    h.queue(PERMISSIONS, () =>
      Response.json(
        { code: 50001, msg: 'example service failure', data: null, trace_id: TRACE },
        { status: 500 },
      ),
    );
    await continueSession();
    await waitFor(() => expect(expectReminder().textContent).toContain('没有续上'));
    expect(expectReminder().textContent).not.toContain('网络');
    expect(permissionReads(h)).toBe(reads + 1);
    await h.advanceTo(30 * MINUTE);
    await expectLoggedOut();
    expect(permissionReads(h)).toBe(reads + 1);
  },
);
