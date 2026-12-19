import { act, createElement } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { createAdminShell } from '../../../../apps/admin/src/App.tsx';
import { permissionsFromMe } from '../../../../apps/admin/src/providers/access-control/index.ts';
import { createAdminDataProvider } from '../../../../apps/admin/src/providers/admin-api.ts';
import type { AdminAuthProvider } from '../../../../apps/admin/src/providers/auth/index.ts';
import { AdminApiError } from '../../../../apps/admin/src/providers/data/index.ts';
import { CREDENTIALS, TITLES, harness } from '../admin-auth/fixtures.ts';
import { click, code, credentials, installMediaQuery } from '../admin-auth-qr/helpers.ts';

export const MINUTE = 60_000;
export const PERMISSIONS = '/admin/v1/me/permissions';

const providers: AdminAuthProvider[] = [];

beforeEach(installMediaQuery);
afterEach(() => {
  unmount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

export function track(auth: AdminAuthProvider): AdminAuthProvider {
  providers.push(auth);
  return auth;
}

export function unmount(): void {
  cleanup();
  for (const auth of providers.splice(0)) auth.dispose();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
}

export function mount(h = harness(), initial = '/') {
  const auth = track(h.create());
  // An absolute same-origin URL allows a pathname beginning with two slashes in jsdom.
  window.history.replaceState(null, '', window.location.origin + initial);
  render(
    createAdminShell({
      authProvider: auth,
      environment: 'test',
      router: 'browser',
      account: { username: 'example-admin', displayName: 'example-admin' },
      permissionsProvider: async () => {
        const me = await auth.getIdentity();
        return me === null ? { isSuper: false, permissions: [] } : permissionsFromMe(me);
      },
      dataProvider: createAdminDataProvider({ ...h.options.api, auth }),
      onLogout: async () => {
        await auth.logout({});
      },
      renderPage: (id) => createElement('div', null, `page:${id}`),
    }),
  );
  return { ...h, auth };
}

export async function login(username: string = CREDENTIALS.username): Promise<void> {
  await waitFor(() =>
    expect(screen.queryByRole('heading', { name: TITLES.credentials })).not.toBeNull(),
  );
  await credentials(username);
  await waitFor(() => expect(screen.queryByRole('heading', { name: TITLES.totp })).not.toBeNull());
  await code();
  await click('登录');
}

export async function expectPage(id: string, search = ''): Promise<void> {
  await waitFor(() => expect(screen.queryByText(`page:${id}`)).not.toBeNull());
  expect(window.location.pathname).toBe(`/${id}`);
  expect(window.location.search).toBe(search);
}

export async function expire(auth: AdminAuthProvider): Promise<void> {
  await act(async () => {
    await auth.onError(
      new AdminApiError({
        code: 10001,
        msg: '请先登录',
        data: undefined,
        httpStatus: 401,
        kind: 'api',
      }),
    );
  });
  await waitFor(() =>
    expect(screen.queryByRole('heading', { name: TITLES.credentials })).not.toBeNull(),
  );
  expect(window.location.pathname).toBe('/login');
}

export function reminder(): HTMLElement | null {
  return screen.queryByRole('dialog', { name: /即将到期/ });
}

export function expectReminder(): HTMLElement {
  const dialog = reminder();
  expect(dialog, '会话即将到期的提醒对话框').not.toBeNull();
  return dialog!;
}

export async function continueSession(): Promise<void> {
  const button = within(expectReminder()).queryByRole('button', { name: '继续使用' });
  expect(button).not.toBeNull();
  await act(async () => {
    fireEvent.click(button!);
  });
}
