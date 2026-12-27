import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, vi } from 'vitest';
import { createAdminShell } from '../../../../../apps/admin/src/App.tsx';
import type { AdminAuthProvider } from '../../../../../apps/admin/src/providers/auth/index.ts';
import { createDataProvider } from '../../../../../apps/admin/src/providers/data/index.ts';
import { harness, signIn } from '../../admin-auth/fixtures.ts';
import { installMediaQuery } from '../../admin-auth-qr/helpers.ts';
import { fillDay } from '../../admin-fund-ledger/helpers.ts';
import { BASE_URL, snapshot } from '../../admin-settle-bills/fixtures.ts';
import {
  choose,
  click,
  isDisabled,
  main,
  settle,
  settled,
  stepUpOpen,
  textbox,
} from '../../admin-settle-bills/helpers.ts';
import { fill } from '../../admin-settle-bills-write/helpers.ts';
import { BATCH, PATH, REASON, RUN, TODAY, type Action, type Service } from './fixtures.ts';

export const FLOW = { timeout: 60_000 };
export const ROUTE = '/settle-bills?tab=adjust';
export const SUFFIX = BATCH.slice(-8);
const sessions: AdminAuthProvider[] = [];

export function resetShell(): void {
  cleanup();
  for (const session of sessions.splice(0)) session.dispose();
  window.history.replaceState(null, '', '/');
}

afterEach(resetShell);

export async function mount({ server }: Service, route = ROUTE): Promise<void> {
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
        clock: { now: () => Date.parse('2026-10-06T16:05:00Z') },
        permissionsProvider: async () => snapshot(server.permissions),
        account: { username: 'fin-yi', displayName: '财务' },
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

export function tab(name = '结算补差'): HTMLElement {
  const found = within(main()).queryAllByRole('tab', { name });
  expect(found, `月结账单页签「${name}」`).toHaveLength(1);
  return found[0]!;
}

export async function enter(api: Service): Promise<void> {
  await mount(api);
  // 缺入口时直接断言，不等待一个尚未实现的页面。
  expect(tab().getAttribute('aria-selected')).toBe('true');
  await waitFor(() => expect(api.reads().length).toBeGreaterThan(0));
  await settled(api.server);
}

export function button(root: HTMLElement, name: string | RegExp): HTMLElement {
  const buttons = within(root).queryAllByRole('button', { name });
  expect(buttons, String(name)).toHaveLength(1);
  return buttons[0]!;
}

export function entries(action: '批准' | '驳回'): HTMLElement[] {
  return within(main()).queryAllByRole('button', { name: `${action} 补差批次 ${SUFFIX}` });
}

export function dialog(action: Action): HTMLElement {
  const name = action === '生成' ? '生成补差候选' : `${action}补差批次`;
  const found = screen.queryAllByRole('dialog', { name });
  expect(found, name).toHaveLength(1);
  return found[0]!;
}

export async function open(action: Action): Promise<HTMLElement> {
  const buttons = action === '生成' ? [button(main(), '生成补差候选')] : entries(action);
  expect(buttons.length, `${action}入口`).toBeGreaterThan(0);
  await click(buttons[0]!);
  await settle();
  return dialog(action);
}

export async function generateForm(root: HTMLElement, day = TODAY): Promise<void> {
  await choose(root, /平台/, /京东/);
  await fillDay(textbox(root, /月结账单日/), day);
}

export async function prepare(api: Service, action: Action, reason = REASON): Promise<HTMLElement> {
  await enter(api);
  const root = await open(action);
  await settled(api.server);
  if (action === '生成') await generateForm(root);
  if (action === '驳回') await fill(textbox(root, /原因/), reason);
  expect(api.writes()).toEqual([]);
  return root;
}

export async function submit(root: HTMLElement, action: Action): Promise<void> {
  const confirm = button(root, `确认${action}`);
  expect(isDisabled(confirm)).toBe(false);
  await click(confirm);
  await settle();
}

export function checkWrite(api: Service, action: Action, count = 1, reason = REASON): void {
  expect(api.writes()).toHaveLength(count);
  const request = api.writes()[count - 1]!;
  expect(request.method).toBe('POST');
  expect(request.path).toBe(PATH[action]);
  expect(request.query).toEqual({});
  expect(request.body).toEqual({ 批准: {}, 驳回: { reason }, 生成: RUN }[action]);
  expect(request.headers.get('Idempotency-Key')).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
  expect(request.headers.has('X-Step-Up-Token')).toBe(false);
  expect(stepUpOpen()).toBe(false);
}

export async function send(api: Service, action: Action): Promise<void> {
  await submit(await prepare(api, action), action);
  await settled(api.server);
  checkWrite(api, action);
}
