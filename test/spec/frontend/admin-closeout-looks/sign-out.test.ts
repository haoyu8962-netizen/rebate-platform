// @vitest-environment jsdom
import { act } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { createAdminShell } from '../../../../apps/admin/src/App.tsx';
import * as adminApi from '../../../../apps/admin/src/providers/admin-api.ts';
import { loginText } from '../../../../apps/admin/src/texts/login.ts';
import { NOW, SESSION, TITLES, harness, signIn } from '../admin-auth/fixtures.ts';
import { click, code, credentials, disabled } from '../admin-auth-qr/helpers.ts';
import {
  MINUTE,
  expectPage,
  login,
  mount,
  reminder,
  track,
  unmount,
} from '../admin-session-continuity/helpers.ts';

const FLOW = { timeout: 120_000 };

function mountWithClock(h = harness()) {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(NOW);
  const view = mount(h);
  let elapsed = 0;
  return {
    ...view,
    async advanceTo(ms: number) {
      await act(async () => {
        view.setNow(NOW + ms);
        await vi.advanceTimersByTimeAsync(ms - elapsed);
      });
      elapsed = ms;
    },
  };
}

async function signedInWithClock() {
  const h = mountWithClock();
  await login();
  await expectPage('withdrawals');
  return h;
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

it(
  '[AC-F1-08cz-SIGNOUT#1] 休眠跨过提醒窗口后由计时器退出，登录页按空闲或最长时限说明原因',
  FLOW,
  async () => {
    const idle = await signedInWithClock();
    await idle.advanceTo(30 * MINUTE);
    await expectLoggedOut();
    expectReason('没有操作');
    expect(document.body.textContent).not.toContain('登录已失效');
    unmount();
    vi.useRealTimers();

    const absolute = await signedInWithClock();
    for (let minute = 20; minute < 480; minute += 20) {
      await absolute.advanceTo(minute * MINUTE);
      await act(async () => {
        absolute.auth.recordSuccessfulRequest();
      });
    }
    await absolute.advanceTo(480 * MINUTE);
    await expectLoggedOut();
    expectReason('最长时限');
    expect(document.body.textContent).not.toContain('登录已失效');
  },
);

it(
  '[AC-F1-08cz-SIGNOUT#2] 绑完动态码停在进入后台时到期，只有原因说明而无请先登录',
  FLOW,
  async () => {
    const h = mountWithClock(harness('bind_totp'));
    await credentials();
    await waitFor(() => expect(h.auth.getSnapshot().secret).toBeDefined());
    await code();
    const submit = loginText('bind.submit');
    expect(disabled(screen.getByRole('button', { name: submit }))).toBe(false);
    await click(submit);
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: loginText('done.enter') })).not.toBeNull(),
    );
    expect(h.auth.getToken()).toBe(SESSION.admin_token);
    await h.advanceTo(28 * MINUTE);
    await h.advanceTo(30 * MINUTE);
    await expectLoggedOut();
    expectReason('没有操作');
    expect(document.body.textContent).not.toContain('请先登录');
  },
);

it(
  '[AC-F1-08cz-SIGNOUT#3] 首次渲染时有效的会话在外壳订阅前到期，登录页仍有退出原因',
  FLOW,
  async () => {
    const h = harness();
    const original = h.create();
    await signIn(original);
    original.dispose();
    // Restore the real guard from the stored session. At the first render it has 50 ms left.
    h.setNow(NOW + 30 * MINUTE - 50);
    vi.stubGlobal('fetch', h.fetch);
    window.history.replaceState(null, '', '/withdrawals');

    const createApi = adminApi.createAdminApi;
    let tokenAtStart: string | null | undefined;
    let tokenAfterStart: string | null | undefined;
    vi.spyOn(adminApi, 'createAdminApi').mockImplementation((options) => {
      const api = createApi({ ...options, storage: h.storage });
      const auth = track(api.auth);
      const start = auth.start;
      vi.spyOn(auth, 'start').mockImplementation(() => {
        tokenAtStart = auth.getToken();
        // The shell calls start in an effect before its sign-out reason subscription.
        // Advance only the guard's own clock, so start ends the real stored session.
        h.setNow(NOW + 30 * MINUTE);
        const stop = start();
        tokenAfterStart = auth.getToken();
        return stop;
      });
      return api;
    });
    await act(async () => {
      render(
        createAdminShell({
          router: 'browser',
          clock: h.options.clock,
          account: { username: 'example-admin', displayName: 'example-admin' },
          permissionsProvider: async () => ({ isSuper: false, permissions: [] }),
          environment: 'test',
          onLogout: vi.fn(),
        }),
      );
    });
    expect(tokenAtStart).toBe(SESSION.admin_token);
    expect(tokenAfterStart).toBeNull();
    expect(h.storage.values.size).toBe(0);
    await expectLoggedOut();
    expectReason('没有操作');
  },
);
