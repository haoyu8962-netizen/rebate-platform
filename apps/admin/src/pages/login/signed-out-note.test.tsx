// The line on why the session ended (F1-08ct), in the mounted shell: also for a session that ended
// on the binding-done step, before the shell took over; kept through a failed attempt of the same
// account and gone with 【换账号】.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createAdminShell } from '../../App.tsx';
import { createAuthProvider, type AdminAuthProvider } from '../../providers/auth/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { loginText, type LoginTextKey } from '../../texts/login.ts';

vi.setConfig({ testTimeout: 60_000 });

const NOW = Date.parse('2026-10-07T10:00:00+08:00');
const MINUTE = 60_000;
const REFUSED = 'wrong-password';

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

function guard(next: 'totp' | 'bind_totp'): AdminAuthProvider {
  const values = new Map<string, string>();
  const auth = createAuthProvider({
    api: {
      baseUrl: 'https://admin.example.test',
      fetch: async (input, init) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith('/auth/login') && String(init?.body).includes(REFUSED))
          return Response.json(
            { code: 50001, msg: '', data: null, trace_id: 't' },
            { status: 500 },
          );
        let data: unknown = {
          admin_token: 'example-admin-token',
          expires_at: new Date(NOW + 8 * 60 * MINUTE).toISOString(),
          idle_timeout_sec: 1800,
        };
        if (path.endsWith('/auth/login'))
          data = { next, login_ticket: 'ticket', ticket_expires_at: 'x' };
        if (path.endsWith('/auth/totp/secret'))
          data = {
            totp_secret: 'ABCDEFGHIJKLMNOP',
            otpauth_uri: 'otpauth://totp/Example:ops-yi?secret=ABCDEFGHIJKLMNOP',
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
  return auth;
}

async function mount(auth: AdminAuthProvider): Promise<void> {
  render(
    createAdminShell({
      authProvider: auth,
      environment: 'test',
      router: 'memory',
      initialRoute: { menuId: 'ledger' },
      account: { username: 'ops-yi', displayName: 'ops-yi' },
      permissionsProvider: async () => ({ isSuper: true, permissions: [] }),
      onLogout: () => undefined,
      renderPage: () => <div>page</div>,
    }),
  );
  await advance(0);
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function submit(
  auth: AdminAuthProvider,
  input: Parameters<AdminAuthProvider['login']>[0],
): Promise<void> {
  await act(async () => {
    await auth.login(input);
  });
}

function credentials(password = 'example-password') {
  return { step: 'credentials', username: 'ops-yi', password } as const;
}

function expectStep(title: LoginTextKey): void {
  expect(screen.queryByRole('heading', { name: loginText(title) }), title).not.toBeNull();
}

function noteOf(key: LoginTextKey): HTMLElement | undefined {
  return screen.queryAllByRole('note').find((note) => note.textContent === loginText(key));
}

it('[AC-F1-08ct-UNIT#11] a session left on the binding-done step until it ends says why, as a warning', async () => {
  const auth = guard('bind_totp');
  await mount(auth);
  await submit(auth, credentials());
  await submit(auth, { step: 'bind_totp', code: '123456' });
  expectStep('done.title');
  await advance(28 * MINUTE);
  await advance(2 * MINUTE);
  expectStep('credentials.title');
  expect(noteOf('signed_out.idle')?.classList.contains('ant-alert-warning')).toBe(true);
  // The standing note below the form keeps its own look.
  expect(noteOf('credentials.note')?.classList.contains('ant-alert-info')).toBe(true);
});

it('[AC-F1-08ct-UNIT#12] 【换账号】 drops the line; a refused attempt and 【返回】 keep it', async () => {
  const auth = guard('totp');
  await submit(auth, credentials());
  await submit(auth, { step: 'totp', code: '123456' });
  await mount(auth);
  expect(screen.queryByText('page')).not.toBeNull();
  await act(async () => {
    await auth.onError(
      new AdminApiError({ kind: 'api', code: 10001, msg: '', data: undefined, httpStatus: 401 }),
    );
  });
  expectStep('credentials.title');
  expect(noteOf('signed_out.invalid')).toBeDefined();

  await submit(auth, credentials(REFUSED));
  expectStep('credentials.title');
  expect(noteOf('signed_out.invalid')).toBeDefined();

  for (const [button, kept] of [
    ['back', true],
    ['switch_account', false],
  ] as const) {
    await submit(auth, credentials());
    expectStep('totp.title');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: loginText(button) }));
    });
    expectStep('credentials.title');
    expect(noteOf('signed_out.invalid') !== undefined, button).toBe(kept);
  }
});
