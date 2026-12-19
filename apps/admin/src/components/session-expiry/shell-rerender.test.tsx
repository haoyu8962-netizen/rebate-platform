// What the page shown in the mounted shell notices of the shell (F1-08ct): the 「登录即将到期」 notice
// does not render it, so it reads nothing and the idle period runs out; and when the shell does
// render again, useDataProvider() stays the same function, so an effect that depends on it rests.
import { act, cleanup, render, screen } from '@testing-library/react';
import { useDataProvider } from '@refinedev/core';
import { useEffect } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createAdminShell } from '../../App.tsx';
import { createAuthProvider, type AdminAuthProvider } from '../../providers/auth/index.ts';
import { createDataProvider } from '../../providers/data/index.ts';
import { loginText } from '../../texts/login.ts';

vi.setConfig({ testTimeout: 60_000 });

const NOW = Date.parse('2026-10-07T10:00:00+08:00');
const MINUTE = 60_000;

type GetProvider = ReturnType<typeof useDataProvider>;

const created: AdminAuthProvider[] = [];
beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
  });
  vi.setSystemTime(NOW);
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
  for (const auth of created.splice(0)) auth.dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** As the pages do it: one read per mount, again whenever the provider function changes. */
function ReadProbe({
  onRender,
  onRead,
}: {
  readonly onRender: () => void;
  readonly onRead: (getProvider: GetProvider) => void;
}) {
  const getProvider = useDataProvider();
  onRender();
  useEffect(() => onRead(getProvider), [getProvider, onRead]);
  return <div>page</div>;
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** The shell over the real guard, signed in, with the probe as its page. */
async function mountSignedIn() {
  const values = new Map<string, string>();
  const auth = createAuthProvider({
    api: {
      baseUrl: 'https://admin.example.test',
      fetch: async (input) => {
        const data = new URL(String(input)).pathname.endsWith('/auth/login')
          ? { next: 'totp', login_ticket: 'ticket', ticket_expires_at: 'x' }
          : {
              admin_token: 'example-admin-token',
              expires_at: new Date(NOW + 8 * 60 * MINUTE).toISOString(),
              idle_timeout_sec: 1800,
            };
        return Response.json({ code: 0, msg: '', data, trace_id: 't' });
      },
    },
    storage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => void values.set(key, value),
      removeItem: (key) => void values.delete(key),
    },
    clock: { now: () => Date.now() },
  });
  created.push(auth);
  await auth.login({ step: 'credentials', username: 'ops-yi', password: 'example-password' });
  await auth.login({ step: 'totp', code: '123456' });

  const dataProvider = createDataProvider({
    baseUrl: 'https://admin.example.test',
    fetch: () => Promise.reject(new TypeError('unexpected request')),
    getToken: () => auth.getToken(),
    onError: () => undefined,
  });
  const onRender = vi.fn<() => void>();
  const onRead = vi.fn<(getProvider: GetProvider) => void>();
  const permissionsProvider = async () => ({ isSuper: true, permissions: [] });
  const onLogout = () => undefined;
  const renderPage = () => <ReadProbe onRender={onRender} onRead={onRead} />;
  const shell = (displayName: string) =>
    createAdminShell({
      authProvider: auth,
      dataProvider,
      environment: 'test',
      router: 'memory',
      initialRoute: { menuId: 'ledger' },
      account: { username: 'ops-yi', displayName },
      permissionsProvider,
      onLogout,
      renderPage,
    });
  const { rerender } = render(shell('ops-yi'));
  await advance(0);
  expect(screen.queryByText('page')).not.toBeNull();
  return {
    dataProvider,
    onRender,
    onRead,
    async renderAgain() {
      rerender(shell('ops-yi-renamed'));
      await advance(0);
    },
  };
}

it('[AC-F1-08ct-UNIT#6] the notice does not render the page; nothing is read and the session ends on time', async () => {
  const h = await mountSignedIn();
  const renders = h.onRender.mock.calls.length;
  expect(h.onRead).toHaveBeenCalledTimes(1);
  await advance(28 * MINUTE);
  expect(screen.queryByRole('dialog', { name: /即将到期/ })).not.toBeNull();
  expect(h.onRender).toHaveBeenCalledTimes(renders);
  expect(h.onRead).toHaveBeenCalledTimes(1);

  await advance(2 * MINUTE);
  expect(screen.queryByText('page')).toBeNull();
  expect(screen.queryByText(loginText('signed_out.idle'))).not.toBeNull();
  expect(h.onRead).toHaveBeenCalledTimes(1);
});

it('[AC-F1-08ct-UNIT#8] the shell rendering again leaves useDataProvider() and the effects on it alone', async () => {
  const h = await mountSignedIn();
  const renders = h.onRender.mock.calls.length;
  expect(h.onRead).toHaveBeenCalledTimes(1);
  // Without a name it still gives the provider the shell was built with, not a copy.
  expect(h.onRead.mock.calls[0]![0]()).toBe(h.dataProvider);

  await h.renderAgain();
  expect(h.onRender.mock.calls.length).toBeGreaterThan(renders);
  // The effect depends on the function alone: a new identity would have run it again.
  expect(h.onRead).toHaveBeenCalledTimes(1);
});
