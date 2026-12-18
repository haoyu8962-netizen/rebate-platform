// Component tests of 「登录即将到期」 (F1-08cs) over a hand-driven guard: one request per press, the
// failure line, the absolute limit without 【继续使用】 and the line it leaves once put away, the
// countdown that sends nothing, and guards that give no notice.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AdminIdentity, ExpiryNotice } from '../../providers/auth/index.ts';
import { sessionExpiryTexts as t } from '../../texts/shell.ts';
import { SessionExpiry } from './index.ts';

const NOW = Date.parse('2026-10-07T10:00:00+08:00');
const IDLE: ExpiryNotice = { kind: 'idle', endsAt: NOW + 120_000 };
const ABSOLUTE: ExpiryNotice = { kind: 'absolute', endsAt: NOW + 120_000 };
const ME: AdminIdentity = {
  admin_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5b01',
  username: 'ops-yi',
  is_super: false,
  verify_phone_masked: null,
  permissions: [],
};

beforeEach(() => {
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: false,
    media,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  }));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function guard(first: ExpiryNotice | null) {
  let notice = first;
  let now = NOW;
  const listeners = new Set<() => void>();
  const getIdentity = vi.fn<(params?: { refresh?: boolean }) => Promise<AdminIdentity | null>>();
  const auth = {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    getExpiryNotice: () => notice,
    getIdentity,
    now: () => now,
  };
  return {
    auth,
    getIdentity,
    setNow(value: number) {
      now = value;
    },
    give(next: ExpiryNotice | null) {
      act(() => {
        notice = next;
        for (const listener of [...listeners]) listener();
      });
    },
  };
}

function dialog(): HTMLElement | null {
  return screen.queryByRole('dialog', { name: /即将到期/ });
}

function press(name: string): void {
  fireEvent.click(screen.getByRole('button', { name }));
}

it('[AC-F1-08cs-UNIT#11] 【继续使用】 reads once however often it is pressed, and the dialog goes with the notice', async () => {
  const h = guard(null);
  const answer = Promise.withResolvers<AdminIdentity | null>();
  h.getIdentity.mockReturnValue(answer.promise);
  render(<SessionExpiry auth={h.auth} />);
  expect(dialog()).toBeNull();
  h.give(IDLE);
  expect(dialog()?.textContent).toContain(t.idle);
  expect(screen.getByText(t.title)).toBeTruthy();
  expect(h.getIdentity).not.toHaveBeenCalled();

  await act(async () => {
    press(t.stay);
    press(t.stay);
  });
  expect(screen.getByRole('button', { name: t.stay }).getAttribute('aria-busy')).toBe('true');
  press(t.stay);
  expect(h.getIdentity).toHaveBeenCalledTimes(1);
  expect(h.getIdentity).toHaveBeenCalledWith({ refresh: true });

  // The guard withdraws the notice before the read resolves (recordSuccessfulRequest).
  h.give(null);
  await act(async () => {
    answer.resolve(ME);
    await answer.promise;
  });
  expect(dialog()).toBeNull();
  expect(h.getIdentity).toHaveBeenCalledTimes(1);
});

it('[AC-F1-08cs-UNIT#12] a failed read keeps the dialog, says so and can be pressed again', async () => {
  const h = guard(IDLE);
  h.getIdentity.mockRejectedValueOnce(new Error('example offline')).mockResolvedValueOnce(null);
  render(<SessionExpiry auth={h.auth} />);
  expect(dialog()?.textContent).not.toContain(t.failed);
  await act(async () => press(t.stay));
  expect(dialog()?.textContent).toContain(t.failed);
  // The loading icon may still be fading out: the button's name is 【继续使用】 all the same.
  expect(screen.getByRole('button', { name: t.stay }).getAttribute('aria-busy')).toBeNull();
  // An answer without an account (the session was over by then) is not an extension either.
  await act(async () => press(t.stay));
  expect(dialog()?.textContent).toContain(t.failed);
  expect(h.getIdentity).toHaveBeenCalledTimes(2);
});

it('[AC-F1-08cs-UNIT#13] at the absolute limit there is no 【继续使用】; 【知道了】 puts that notice away for good', () => {
  const h = guard(ABSOLUTE);
  render(<SessionExpiry auth={h.auth} />);
  expect(screen.getByText(t.titleAbsolute)).toBeTruthy();
  expect(screen.queryByText(t.title)).toBeNull();
  expect(screen.getByText(t.remaining(2, 0)).closest('.ant-typography-danger')).not.toBeNull();
  const acknowledge = screen.getByRole('button', { name: t.acknowledge });
  expect(acknowledge.className).not.toContain('ant-btn-primary');
  expect(dialog()?.textContent).toContain('重新登录');
  expect(screen.queryByRole('button', { name: t.stay })).toBeNull();
  press(t.acknowledge);
  expect(dialog()).toBeNull();
  // The same end announced once more (a new object) stays put away.
  h.give({ ...ABSOLUTE });
  expect(dialog()).toBeNull();
  expect(h.getIdentity).not.toHaveBeenCalled();
});

it('[AC-F1-08cs-UNIT#14] the countdown follows the guard clock and sends nothing; Escape does not close', () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const h = guard(IDLE);
  render(<SessionExpiry auth={h.auth} />);
  expect(dialog()?.textContent).toContain(t.remaining(2, 0));
  h.setNow(NOW + 61_000);
  act(() => void vi.advanceTimersByTime(1000));
  expect(dialog()?.textContent).toContain(t.remaining(0, 59));
  h.setNow(NOW + 500_000);
  act(() => void vi.advanceTimersByTime(1000));
  expect(dialog()?.textContent).toContain(t.remaining(0, 0));
  fireEvent.keyDown(dialog()!, { key: 'Escape', keyCode: 27 });
  expect(dialog()).not.toBeNull();
  expect(h.getIdentity).not.toHaveBeenCalled();
});

it('[AC-F1-08cs-UNIT#27] once put away, a line that takes no clicks counts down until the session is over', () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const h = guard(ABSOLUTE);
  render(<SessionExpiry auth={h.auth} />);
  expect(screen.queryByRole('timer')).toBeNull();
  h.setNow(NOW + 5_000);
  press(t.acknowledge);
  const line = screen.getByRole('timer');
  expect(line.textContent).toBe(t.remainingAbsolute(1, 55));
  expect(line.parentElement?.style.pointerEvents).toBe('none');
  // At the bottom: the top holds the titles and the close buttons of the drawers.
  expect(line.parentElement?.style.bottom).toMatch(/^\d+px$/);
  expect(line.parentElement?.style.top).toBe('');
  expect(screen.queryByRole('dialog')).toBeNull();
  h.setNow(NOW + 61_000);
  act(() => void vi.advanceTimersByTime(1000));
  expect(screen.getByRole('timer').textContent).toBe(
    '本次登录不能延长，还有 59 秒自动退出，请尽快保存。',
  );
  h.give(null);
  expect(screen.queryByRole('timer')).toBeNull();
  expect(h.getIdentity).not.toHaveBeenCalled();
});

it('[AC-F1-08cs-UNIT#28] a guard that gives no notice shows nothing; one without a clock counts by the system time', () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(NOW + 30_000);
  const { subscribe, getExpiryNotice, getIdentity } = guard(IDLE).auth;
  const { container } = render(<SessionExpiry auth={{ subscribe, getIdentity }} />);
  expect(container.childElementCount).toBe(0);
  expect(dialog()).toBeNull();
  cleanup();
  render(<SessionExpiry auth={{ subscribe, getIdentity, getExpiryNotice }} />);
  expect(dialog()?.textContent).toContain(t.remaining(1, 30));
});
