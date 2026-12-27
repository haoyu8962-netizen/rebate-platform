import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, vi } from 'vitest';
import { createAdminShell } from '../../../../../apps/admin/src/App.tsx';
import type { AdminAuthProvider } from '../../../../../apps/admin/src/providers/auth/index.ts';
import { createDataProvider } from '../../../../../apps/admin/src/providers/data/index.ts';
import { harness, signIn } from '../../admin-auth/fixtures.ts';
import { installMediaQuery } from '../../admin-auth-qr/helpers.ts';
import { BASE_URL, snapshot } from '../../admin-fund-ledger/fixtures.ts';
import {
  assertNoStepUp,
  assertPaging,
  click,
  fillDay,
  isDisabled,
  main,
  settle,
  settled,
  textbox,
} from '../../admin-fund-ledger/helpers.ts';
import { choose } from '../../admin-settle-bills/helpers.ts';
import { fill } from '../../admin-settle-bills-write/helpers.ts';
import { BODY, ID, LIST, PATH, REASON, TODAY, type Action, type Service } from './fixtures.ts';

export const FLOW = { timeout: 60_000 };
export const ROUTE = '/fund-ledger?tab=receipts';
export const REVERSE = '红冲 回款记录 ' + ID.slice(-8);
export const NOW = '2026-10-06T16:05:00Z';
const sessions: AdminAuthProvider[] = [];

export function unmount(): void {
  cleanup();
  for (const session of sessions.splice(0)) session.dispose();
  window.history.replaceState(null, '', '/');
}

afterEach(() => {
  unmount();
  sessionStorage.clear();
  localStorage.clear();
});

export async function mount({ server }: Service, route = ROUTE, now = NOW): Promise<void> {
  installMediaQuery();
  vi.stubGlobal('fetch', vi.fn(server.fetch));
  const auth = harness().create();
  sessions.push(auth);
  await signIn(auth);
  window.history.replaceState(null, '', route);
  await act(async () => {
    render(
      createAdminShell({
        router: 'browser',
        authProvider: auth,
        clock: { now: () => Date.parse(now) },
        permissionsProvider: async () => snapshot(server.permissions),
        account: { username: 'finance-jia', displayName: '财务甲' },
        environment: 'test',
        onLogout: vi.fn(),
        dataProvider: createDataProvider({
          baseUrl: BASE_URL,
          fetch: server.fetch,
          getToken: () => 'example-admin-token',
          onError: vi.fn(),
        }),
      }),
    );
  });
  await settle();
}

export function tab(name = '联盟回款记录'): HTMLElement {
  const found = within(main()).queryAllByRole('tab', { name });
  expect(found, name).toHaveLength(1);
  return found[0]!;
}

export async function enter(api: Service, now = NOW): Promise<void> {
  await mount(api, ROUTE, now);
  // 先同步断言入口，缺少页签时不等待后续请求。
  expect(tab().getAttribute('aria-selected')).toBe('true');
  await waitFor(() => expect(api.reads().length).toBeGreaterThan(0));
  await settled(api.server);
  expect(api.writes()).toEqual([]);
}

export function button(root: HTMLElement, name: string | RegExp): HTMLElement {
  const found = within(root).queryAllByRole('button', { name });
  expect(found, String(name)).toHaveLength(1);
  return found[0]!;
}

export function dialog(action: Action): HTMLElement {
  const name = action + '联盟回款';
  const found = screen.queryAllByRole('dialog', { name });
  expect(found, name).toHaveLength(1);
  return found[0]!;
}

export async function open(action: Action): Promise<HTMLElement> {
  const entry = button(main(), action === '录入' ? '录入联盟回款' : REVERSE);
  expect(isDisabled(entry)).toBe(false);
  await click(entry);
  await settle();
  return dialog(action);
}

export async function form(root: HTMLElement, amount = '1.13', day = TODAY): Promise<void> {
  await choose(root, /平台/, /京东/);
  await fillDay(textbox(root, /回款日期/), day);
  await fill(textbox(root, /回款金额/), amount);
  await settle();
}

export async function prepare(api: Service, action: Action): Promise<HTMLElement> {
  await enter(api);
  const before = api.reads().length;
  const root = await open(action);
  if (action === '录入') await form(root);
  await settled(api.server);
  expect(api.reads().length).toBeGreaterThan(before);
  if (action === '红冲') await fill(textbox(root, /原因/), REASON);
  expect(api.writes()).toEqual([]);
  return root;
}

export async function submit(root: HTMLElement, action: Action): Promise<void> {
  const confirm = button(root, '确认' + action);
  expect(isDisabled(confirm)).toBe(false);
  await click(confirm);
  await settle();
}

export async function blocked(api: Service, root: HTMLElement, action: Action): Promise<void> {
  const confirm = button(root, '确认' + action);
  expect(isDisabled(confirm)).toBe(true);
  await click(confirm);
  await settle();
  expect(api.writes()).toEqual([]);
}

export function checkWrite(api: Service, action: Action, expected: unknown = BODY[action], n = 1) {
  expect(api.writes()).toHaveLength(n);
  const request = api.writes()[n - 1]!;
  expect(request.method).toBe('POST');
  expect(request.path).toBe(PATH[action]);
  expect(request.query).toEqual({});
  expect(request.body).toEqual(expected);
  expect(request.headers.get('Idempotency-Key')).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
  expect(request.headers.has('X-Step-Up-Token')).toBe(false);
  assertNoStepUp(api.server);
}

export async function send(api: Service, action: Action): Promise<void> {
  await submit(await prepare(api, action), action);
  await settled(api.server);
  checkWrite(api, action);
}

export function checkReads(api: Service, since: number) {
  const requests = api.server.log.slice(since);
  expect(requests.length).toBeGreaterThan(0);
  for (const request of requests) {
    expect(request.method).toBe('GET');
    expect(request.path).toBe(LIST);
  }
  assertPaging(requests, ['platform', 'date_from', 'date_to', 'page', 'page_size']);
  return requests;
}

export async function refreshed(api: Service): Promise<void> {
  await waitFor(() => expect(screen.queryAllByRole('dialog')).toHaveLength(0));
  await settled(api.server);
  const since = api.server.log.indexOf(api.writes().at(-1)!) + 1;
  checkReads(api, since);
}
