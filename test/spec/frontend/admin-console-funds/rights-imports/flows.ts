import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, vi } from 'vitest';
import { createAdminShell } from '../../../../../apps/admin/src/App.tsx';
import type { AdminAuthProvider } from '../../../../../apps/admin/src/providers/auth/index.ts';
import { createDataProvider } from '../../../../../apps/admin/src/providers/data/index.ts';
import { harness, signIn } from '../../admin-auth/fixtures.ts';
import { installMediaQuery } from '../../admin-auth-qr/helpers.ts';
import { BASE_URL } from '../../admin-orders/orders-fixtures.ts';
import { settled } from '../../admin-orders/orders-helpers.ts';
import { click, fill, isDisabled, main, settle, textbox } from '../../admin-orders-sync/helpers.ts';
import { chooseFile } from '../../admin-platform-icons-upload/helpers.ts';
import { choose } from '../../admin-settle-bills/helpers.ts';
import { JD_ACCOUNT } from '../../admin-union-pids/fixtures.ts';
import { checkList, sample, type Api } from './fixtures.ts';

export const FLOW = { timeout: 60_000 };
export const ROUTE = '/orders?view=rights-imports';
export const TITLE = '维权/违规导入';
export const FIRST = '新建导入';
export const CONFIRM = '确认导入';
export const NEXT = '下一步';
export const VIEW = /^查\s*看(?:$|\s)/;
export const REFRESH = /^刷\s*新$/;
export const ACCOUNT = /联盟账号/;
const sessions: AdminAuthProvider[] = [];

export function unmount(): void {
  cleanup();
  for (const auth of sessions.splice(0)) auth.dispose();
  window.history.replaceState(null, '', '/');
}

afterEach(() => {
  unmount();
  sessionStorage.clear();
  localStorage.clear();
});

export async function mount(api: Api, route = ROUTE): Promise<void> {
  installMediaQuery();
  vi.stubGlobal('fetch', vi.fn(api.server.fetch));
  const auth = harness().create();
  sessions.push(auth);
  await signIn(auth);
  window.history.replaceState(null, '', route);
  await act(async () => {
    render(
      createAdminShell({
        router: 'browser',
        authProvider: auth,
        permissionsProvider: async () => ({ isSuper: false, permissions: api.permissions }),
        account: { username: 'ops-zhou', displayName: '运营小周' },
        environment: 'test',
        clock: { now: () => Date.parse('2026-12-19T10:00:00+08:00') },
        onLogout: vi.fn(),
        dataProvider: createDataProvider({
          baseUrl: BASE_URL,
          fetch: api.server.fetch,
          getToken: () => 'example-admin-token',
          onError: vi.fn(),
        }),
      }),
    );
  });
  await settle();
  await settled(api.server);
}

export function button(root: HTMLElement, name: string | RegExp): HTMLElement {
  const buttons = within(root).queryAllByRole('button', { name });
  expect(buttons, String(name)).toHaveLength(1);
  return buttons[0]!;
}

export function dialog(name: string): HTMLElement {
  const dialogs = screen.queryAllByRole('dialog', { name });
  expect(dialogs, name).toHaveLength(1);
  return dialogs[0]!;
}

export async function press(root: HTMLElement, name: string | RegExp): Promise<void> {
  const target = button(root, name);
  expect(isDisabled(target)).toBe(false);
  await click(target);
  await settle();
}

export async function enter(api: Api): Promise<void> {
  await mount(api);
  // 缺页时直接在入口断言失败，不等一个尚不存在的接口。
  expect(button(main(), FIRST)).toBeDefined();
  checkList(api);
  expect(api.server.log).toEqual(api.reads());
}

export async function start(api: Api): Promise<HTMLElement> {
  await enter(api);
  await press(main(), FIRST);
  return dialog(FIRST);
}

export async function pick(root: HTMLElement, label: RegExp, option: RegExp): Promise<string[]> {
  const radios = within(root).queryAllByRole('radio', { name: option });
  if (!radios.length) return choose(root, label, option);
  expect(radios).toHaveLength(1);
  const choices = within(root)
    .queryAllByRole('radio')
    .map((node) => node.getAttribute('aria-label') ?? node.closest('label')?.textContent ?? '');
  await click(radios[0]!);
  await settle();
  return choices.map((text) => text.trim());
}

export async function ready(api: Api, kind: '维权单' | '违规单' | '渠道单' = '维权单') {
  const root = await start(api);
  if (kind !== '维权单') await pick(root, /类型/, new RegExp(kind));
  await pick(root, /平台/, /京东/);
  await settled(api.server);
  if (kind === '渠道单') await fill(textbox(root, ACCOUNT), JD_ACCOUNT);
  const file = sample();
  await chooseFile(root, file);
  await settle();
  return { root, file };
}

export async function next(api: Api, priorWrites = 0): Promise<HTMLElement> {
  const since = api.server.log.length;
  await press(dialog(FIRST), NEXT);
  expect(api.server.log.slice(since)).toEqual([]);
  expect(api.writes()).toHaveLength(priorWrites);
  return dialog(CONFIRM);
}

export async function submit(api: Api): Promise<void> {
  await press(dialog(CONFIRM), CONFIRM);
  await settled(api.server);
  await settle();
}

export async function blocked(api: Api, message: string): Promise<void> {
  const root = dialog(FIRST);
  await click(button(root, NEXT));
  await settle();
  expect(dialog(FIRST).textContent).toContain(message);
  expect(screen.queryAllByRole('dialog', { name: CONFIRM })).toEqual([]);
  expect(api.server.log).toEqual(api.reads());
  checkList(api);
}
