// Back to the address the login page replaced (F1-08cs): which addresses qualify (returnTargetOf),
// and, in the mounted shell, the address and the list mark as the list pages left them, 【退出】, and a
// first permission load that fails.
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createAdminShell, returnTargetOf } from '../../App.tsx';
import { useListAddress } from '../../layout/list-memory.tsx';
import {
  createAccessControl,
  type PermissionSnapshot,
} from '../../providers/access-control/index.ts';
import { createAuthProvider, type AdminAuthProvider } from '../../providers/auth/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { findMenuItem, selectAdminMenuGroups } from '../../resources/index.ts';
import { loginText } from '../../texts/login.ts';
import { shellTexts } from '../../texts/shell.ts';

vi.setConfig({ testTimeout: 60_000 });
configure({ asyncUtilTimeout: 10_000 });

const NOW = Date.parse('2026-10-07T10:00:00+08:00');
const ID = 'c1000001-0000-4000-8000-000000000001';
const FINANCE: PermissionSnapshot = {
  isSuper: false,
  permissions: ['fund.view', 'withdraw.review', 'union.pid'],
};
const LEDGER_SEARCH = `?user_id=${ID}&date_from=2026-10-01&page=2`;
/** As layout/list-memory marks the entry of a list whose conditions it wrote. */
const MARK = { path: '/ledger', search: LEDGER_SEARCH, scroll: 120 };

function only(...permissions: string[]): PermissionSnapshot {
  return { isSuper: false, permissions };
}

const created: AdminAuthProvider[] = [];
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
  vi.restoreAllMocks();
  for (const auth of created.splice(0)) auth.dispose();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

function back(pathname: string, search = '', account = FINANCE): string | undefined {
  return returnTargetOf(
    { pathname, search },
    selectAdminMenuGroups(account),
    createAccessControl(account),
  );
}

it('[AC-F1-08cs-UNIT#16] a permitted menu, subpage or detail address is gone back to as written', () => {
  expect(back('/ledger', `?user_id=${ID}`)).toBe(`/ledger?user_id=${ID}`);
  expect(back(`/withdrawals/${ID}`)).toBe(`/withdrawals/${ID}`);
  expect(back('/exports', '?status=running')).toBe('/exports?status=running');
  // What stands in the query never matters to where it goes.
  expect(back('/ledger', '?next=//evil.example/')).toBe('/ledger?next=//evil.example/');
});

it('[AC-F1-08cs-UNIT#17] no address, home, login, the OAuth redirect, unknown and unpermitted pages are not', () => {
  const groups = selectAdminMenuGroups(FINANCE);
  expect(returnTargetOf(undefined, groups, createAccessControl(FINANCE))).toBeUndefined();
  for (const pathname of [
    '/',
    '/login',
    '/unions/oauth-callback',
    '/example-missing-page',
    '/users',
    `/orders/${ID}`,
  ])
    expect(back(pathname), pathname).toBeUndefined();
  expect(back('/ledger', '', only())).toBeUndefined();
});

it('[AC-F1-08cs-UNIT#18] nothing that could point elsewhere is repaired into a page', () => {
  for (const pathname of [
    '//ledger',
    '//evil.example/x',
    '/ledger//x',
    '/\\evil.example',
    '\\ledger',
    'ledger',
    '',
    '/https://evil.example/',
    '/javascript:alert(1)',
    '/%2Fledger',
    '/%2f%2fevil.example',
    '/%5Cevil.example',
    '/https%3A%2F%2Fevil.example',
    '/audit-logs/%2F%2Fevil.example',
  ])
    expect(back(pathname), pathname).toBeUndefined();
});

it('[AC-F1-08cs-UNIT#21] a page without its menu is gone back to by an account that reads it, and only then', () => {
  const direct = [
    '/withdrawals',
    `/withdrawals/${ID}`,
    '/settle-bills',
    '/settle-bills/2026-09',
    '/fund-ledger',
    '/adjustments',
  ];
  const viewer = only('fund.view');
  for (const pathname of direct) expect(back(pathname, '', viewer), pathname).toBe(pathname);
  // 邀请奖励发放记录 exports no check of its own: it goes by 配置中心, which fund.view does not show.
  for (const pathname of ['/invite-rewards', '/config', '/users', `/orders/${ID}`, '/claims'])
    expect(back(pathname, '', viewer), pathname).toBeUndefined();

  // user.lookup reads 余额流水 and none of the others: those would only say 「没有权限」.
  const support = only('user.lookup');
  expect(back('/ledger', `?user_id=${ID}`, support)).toBe(`/ledger?user_id=${ID}`);
  expect(back('/users', '', support)).toBe('/users');
  for (const pathname of [...direct, '/recon'])
    expect(back(pathname, '', support), pathname).toBeUndefined();
});

it('[AC-F1-08cs-UNIT#29] a page with its own read check goes by it, even for an account that sees the menu', () => {
  const menuShows = (id: string, account: PermissionSnapshot) =>
    findMenuItem(selectAdminMenuGroups(account), id) !== undefined;

  // payout.execute alone works in the payout tabs of /withdrawals, yet reads no withdrawal.
  const payer = only('dashboard.view', 'payout.execute');
  expect(menuShows('withdrawals', payer)).toBe(true);
  expect(back('/withdrawals', '?tab=queue', payer)).toBe('/withdrawals?tab=queue');
  expect(back(`/withdrawals/${ID}`, '', payer)).toBeUndefined();
  // payout.manual_entry alone shows the menu too, but has no tab there: only 「没有权限」.
  const recorder = only('dashboard.view', 'payout.manual_entry');
  expect(menuShows('withdrawals', recorder)).toBe(true);
  expect(back('/withdrawals', '', recorder)).toBeUndefined();
  expect(back(`/withdrawals/${ID}`, '', recorder)).toBeUndefined();

  const uploader = only('settle.statement_upload');
  expect(menuShows('settle-bills', uploader)).toBe(true);
  for (const pathname of ['/settle-bills', '/settle-bills/2026-09']) {
    expect(back(pathname, '', uploader), pathname).toBeUndefined();
    expect(back(pathname, '', only('settle.bill')), pathname).toBe(pathname);
  }
  const cashier = only('fund.cash_entry');
  expect(menuShows('fund-ledger', cashier)).toBe(true);
  expect(back('/fund-ledger', '', cashier)).toBeUndefined();
  const refunder = only('pay.refund');
  expect(menuShows('pay-orders', refunder)).toBe(true);
  for (const pathname of ['/pay-orders', `/pay-orders/${ID}`]) {
    expect(back(pathname, '', refunder), pathname).toBeUndefined();
    expect(back(pathname, '', only('pay.view')), pathname).toBe(pathname);
  }
});

it('[AC-F1-08cs-UNIT#30] /invite-rewards is gone back to by who sees 配置中心', () => {
  expect(back('/invite-rewards', '', only('config.business'))).toBe('/invite-rewards');
  expect(back('/invite-rewards', '', only('fund.view'))).toBeUndefined();
});

function ok(data: unknown): Response {
  return Response.json({ code: 0, msg: '', data, trace_id: 't' });
}

/** A list page as far as its address goes: shows what it took from it on its first render. */
function ListProbe({ id }: { readonly id: string }) {
  const { initial } = useListAddress({
    keys: ['user_id', 'date_from', 'page'],
    entryKeys: ['user_id'],
  });
  return (
    <>
      <div>{`page:${id}`}</div>
      <div data-testid="conditions">{JSON.stringify(initial)}</div>
    </>
  );
}

function conditions(): unknown {
  return JSON.parse(screen.getByTestId('conditions').textContent ?? '');
}

async function expire(auth: AdminAuthProvider): Promise<void> {
  await act(async () => {
    await auth.onError(
      new AdminApiError({ kind: 'api', code: 10001, msg: '', data: undefined, httpStatus: 401 }),
    );
  });
}

function mount(
  permissionsProvider: () => Promise<PermissionSnapshot>,
  router: 'browser' | 'memory' = 'browser',
): AdminAuthProvider {
  const values = new Map<string, string>();
  const auth = createAuthProvider({
    api: {
      baseUrl: 'https://admin.example.test',
      fetch: async (input) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith('/auth/login'))
          return ok({ next: 'totp', login_ticket: 'ticket', ticket_expires_at: 'x' });
        if (path.endsWith('/auth/totp'))
          return ok({
            admin_token: 'example-admin-token',
            expires_at: new Date(NOW + 8 * 60 * 60_000).toISOString(),
            idle_timeout_sec: 1800,
          });
        return ok({});
      },
    },
    storage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => void values.set(key, value),
      removeItem: (key) => void values.delete(key),
    },
    clock: { now: () => NOW },
  });
  created.push(auth);
  render(
    createAdminShell({
      authProvider: auth,
      environment: 'test',
      router,
      ...(router === 'memory' ? { initialRoute: { menuId: 'ledger' } } : {}),
      account: { username: 'ops-yi', displayName: 'ops-yi' },
      permissionsProvider,
      onLogout: async () => {
        await auth.logout({});
      },
      renderPage: (id) => <ListProbe id={id} />,
    }),
  );
  return auth;
}

async function press(name: string): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
}

async function login(): Promise<void> {
  await screen.findByRole('heading', { name: loginText('credentials.title') });
  fireEvent.change(screen.getByLabelText(/^账号/), { target: { value: 'ops-yi' } });
  fireEvent.change(screen.getByLabelText(/^密码/), { target: { value: 'example-password' } });
  await press(loginText('next'));
  await screen.findByRole('heading', { name: loginText('totp.title') });
  fireEvent.change(screen.getByRole('textbox', { name: loginText('totp.label') }), {
    target: { value: '123456' },
  });
  await press(loginText('totp.submit'));
}

async function expectAt(id: string, address: string): Promise<void> {
  await screen.findByText(`page:${id}`);
  expect(`${window.location.pathname}${window.location.search}`).toBe(address);
}

it('[AC-F1-08cs-UNIT#19] an ended session goes back to the conditions the page wrote; after 【退出】 the usual landing', async () => {
  window.history.replaceState(null, '', '/ledger');
  const auth = mount(async () => FINANCE);
  await login();
  await expectAt('ledger', '/ledger');
  // As layout/list-memory does it: the address changes, the router is not told.
  window.history.replaceState(window.history.state, '', '/ledger?page=2');
  await expire(auth);
  await login();
  await expectAt('ledger', '/ledger?page=2');

  await press(shellTexts.logout);
  await login();
  await expectAt('withdrawals', '/withdrawals');
});

it('[AC-F1-08cs-UNIT#20] a failed first permission load keeps the address until 【重试】 succeeds', async () => {
  const permissions = vi
    .fn<() => Promise<PermissionSnapshot>>()
    .mockRejectedValueOnce(new Error('example offline'))
    .mockResolvedValue(FINANCE);
  window.history.replaceState(null, '', '/ledger?page=2');
  mount(permissions);
  await login();
  await screen.findByText(shellTexts.loadFailedTitle);
  await waitFor(() => expect(window.location.pathname).toBe('/'));
  await press(shellTexts.retry);
  await expectAt('ledger', '/ledger?page=2');
});

it('[AC-F1-08cs-UNIT#22] the mark of the list comes back with its address, before the page first renders', async () => {
  window.history.replaceState({ adminList: MARK }, '', `/ledger${LEDGER_SEARCH}`);
  const auth = mount(async () => FINANCE);
  for (const round of ['opened signed out', 'session ended']) {
    if (round === 'session ended') await expire(auth);
    await login();
    await expectAt('ledger', `/ledger${LEDGER_SEARCH}`);
    expect(window.history.state, round).toHaveProperty('adminList', MARK);
    expect(conditions(), round).toEqual({ user_id: ID, date_from: '2026-10-01', page: '2' });
  }
});

it('[AC-F1-08cs-UNIT#23] an address without the mark gets none: the list takes the entry parameters only', async () => {
  window.history.replaceState(null, '', `/ledger${LEDGER_SEARCH}`);
  mount(async () => FINANCE);
  await login();
  await expectAt('ledger', `/ledger${LEDGER_SEARCH}`);
  expect(window.history.state).not.toHaveProperty('adminList');
  expect(conditions()).toEqual({ user_id: ID });
});

it('[AC-F1-08cs-UNIT#24] an account that cannot read the address gets neither it nor its mark', async () => {
  window.history.replaceState({ adminList: MARK }, '', `/ledger${LEDGER_SEARCH}`);
  mount(async () => only('user.list'));
  await login();
  await expectAt('users', '/users');
  expect(window.history.state).not.toHaveProperty('adminList');
});

it('[AC-F1-08cs-UNIT#25] under the memory router the address comes back and window.history is left alone', async () => {
  window.history.replaceState({ adminList: MARK }, '', '/ledger');
  const write = vi.spyOn(window.history, 'replaceState');
  mount(async () => FINANCE, 'memory');
  await login();
  await screen.findByText('page:ledger');
  expect(write).not.toHaveBeenCalled();
  expect(window.history.state).toEqual({ adminList: MARK });
});

it('[AC-F1-08cs-UNIT#26] fund.view alone goes back to the withdrawal it was reading', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(() => Promise.reject(new Error('example offline')));
  vi.stubGlobal('fetch', fetch);
  window.history.replaceState(null, '', `/withdrawals/${ID}`);
  mount(async () => only('fund.view'));
  await login();
  await waitFor(() =>
    expect(fetch.mock.calls.map(([input]) => new URL(String(input)).pathname)).toContain(
      `/admin/v1/withdrawals/${ID}`,
    ),
  );
  expect(window.location.pathname).toBe(`/withdrawals/${ID}`);
  expect(screen.queryByText('page:ledger')).toBeNull();
});

it('[AC-F1-08cs-UNIT#31] payout.execute without a read key lands on its default page, not on the withdrawal', async () => {
  window.history.replaceState(null, '', `/withdrawals/${ID}`);
  mount(async () => only('dashboard.view', 'payout.execute'));
  await login();
  await expectAt('dashboard', '/dashboard');
});
