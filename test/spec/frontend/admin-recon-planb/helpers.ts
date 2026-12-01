import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, expect, vi } from 'vitest';
import { createAdminShell } from '../../../../apps/admin/src/App.tsx';
import type { PermissionSnapshot } from '../../../../apps/admin/src/providers/access-control/index.ts';
import {
  createAuthProvider,
  type AdminAuthProvider,
} from '../../../../apps/admin/src/providers/auth/index.ts';
import { createDataProvider } from '../../../../apps/admin/src/providers/data/index.ts';
import { BASE, NOW, TOKEN, detailPath, ok, type Diff, type Server } from './fixtures.ts';

configure({ asyncUtilTimeout: 5000 });
export const FLOW_TIMEOUT = 60_000;
export const CLOSE = '已关闭（不处理）';
export const RESTORE = '确认恢复';
export const ORDER = '去订单详情';
export const SYNC = '按单号手动同步';
export const UNKNOWN = /上次提交结果未知/;
const WATCHED = new Set([
  CLOSE,
  '核销',
  '确认扣回',
  RESTORE,
  ORDER,
  SYNC,
  '去调账',
  '追回',
  '重算余额缓存',
]);
const sessions: AdminAuthProvider[] = [];
const mounted: Server[] = [];

afterEach(() => {
  cleanup();
  for (const auth of sessions.splice(0)) auth.dispose();
  window.history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
  for (const server of mounted.splice(0)) {
    expect(server.unexpected.map(({ method, path }) => method + ' ' + path)).toEqual([]);
  }
});

export async function mount(
  server: Server,
  snapshot: PermissionSnapshot = { isSuper: true, permissions: [] },
  browser = false,
): Promise<void> {
  mounted.push(server);
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: media === '(prefers-reduced-motion: reduce)',
    media,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  }));
  vi.stubGlobal('fetch', () => Promise.reject(new Error('Unexpected direct fetch')));
  const dataProvider = createDataProvider({
    baseUrl: BASE,
    fetch: server.fetch,
    getToken: () => TOKEN,
    onError: vi.fn(),
  });

  let authProvider: AdminAuthProvider | undefined;
  if (browser) {
    window.history.replaceState(null, '', '/recon');
    authProvider = createAuthProvider({
      api: {
        baseUrl: BASE,
        fetch: async (input, init) => {
          const path = new URL(new Request(input, init).url).pathname;
          if (path === '/admin/v1/auth/login') {
            return ok({
              next: 'totp',
              login_ticket: 'example-ticket',
              ticket_expires_at: '2026-11-27T10:05:00+08:00',
            });
          }
          expect(path).toBe('/admin/v1/auth/totp');
          return ok({
            admin_token: TOKEN,
            expires_at: '2026-11-27T18:00:00+08:00',
            idle_timeout_sec: 1800,
          });
        },
      },
      clock: { now: () => Date.parse(NOW) },
      storage: { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() },
    });
    sessions.push(authProvider);
    await authProvider.login({
      step: 'credentials',
      username: 'fixture-admin',
      password: 'example-password',
    });
    await authProvider.login({ step: 'totp', code: '123456' });
    expect(authProvider.getToken()).toBe(TOKEN);
  }

  await act(async () => {
    render(
      createAdminShell({
        router: browser ? 'browser' : 'memory',
        initialRoute: { menuId: 'recon' },
        ...(authProvider === undefined ? {} : { authProvider }),
        permissionsProvider: async () => snapshot,
        account: { username: 'fixture-admin', displayName: '财务' },
        environment: 'test',
        onLogout: vi.fn(),
        dataProvider,
      }),
    );
  });
}

export function compact(text: string | null): string {
  return (text ?? '').replace(/\s+/g, '');
}

export async function click(node: HTMLElement, twice = false): Promise<void> {
  await act(async () => {
    fireEvent.click(node);
    if (twice) fireEvent.click(node);
  });
}

export async function fill(node: HTMLElement, value: string): Promise<void> {
  await act(async () => {
    fireEvent.change(node, { target: { value } });
  });
}

function actions(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>('button, a, [role="button"], [role="link"]')];
}

function label(node: HTMLElement): string {
  const text = compact(node.getAttribute('aria-label') ?? node.textContent);
  if (text !== '') return text;
  return compact(node.querySelector('[aria-label]')?.getAttribute('aria-label') ?? null);
}

export function matching(root: HTMLElement, name: string | RegExp): HTMLElement[] {
  return actions(root).filter((node) =>
    typeof name === 'string' ? label(node) === name : name.test(label(node)),
  );
}

export function action(root: HTMLElement, name: string | RegExp): HTMLElement {
  const found = matching(root, name);
  expect(found, '操作入口 ' + String(name)).toHaveLength(1);
  return found[0]!;
}

export function disabled(node: HTMLElement): boolean {
  return node.matches(':disabled, [aria-disabled="true"], [readonly], .ant-btn-loading');
}

export function expectEntries(
  root: HTMLElement,
  expected: readonly string[],
  context?: string,
): void {
  const found = actions(root)
    .map(label)
    .filter((name) => WATCHED.has(name));
  expect.soft(found.sort(), context).toEqual([...expected].sort());
}

export function row(item: Diff): HTMLElement {
  const candidates = document.querySelectorAll<HTMLTableRowElement>('main tbody tr');
  const rows = Array.from(candidates).filter((node) =>
    Array.from(node.cells).some((cell) => compact(cell.textContent) === item.recon_diff_id),
  );
  expect(rows, '列表行 ' + item.ref_id).toHaveLength(1);
  return rows[0]!;
}

export function drawer(item: Diff): HTMLElement {
  const drawers = dialogs().filter(
    (node) =>
      compact(node.textContent).includes(item.recon_diff_id) &&
      node.querySelector('textarea, input') === null,
  );
  expect(drawers, '差错单详情 ' + item.ref_id).toHaveLength(1);
  return drawers[0]!;
}

export async function openDetail(server: Server, item: Diff): Promise<HTMLElement> {
  await waitFor(() => row(item));
  const count = server.reads(detailPath(item)).length;
  await click(action(row(item), /^(?:详情|处理|查看)$/));
  await waitFor(() => expect(server.reads(detailPath(item)).length).toBeGreaterThan(count));
  return waitFor(() => drawer(item));
}

export async function dismissDrawer(item: Diff): Promise<void> {
  await click(action(drawer(item), /^(?:close|关闭)$/i));
  await waitFor(() => expect(dialogs()).toHaveLength(0));
}

export function dialogs(): HTMLElement[] {
  const candidates = within(document.body).queryAllByRole('dialog');
  const hidden = '.ant-drawer:not(.ant-drawer-open), .ant-modal-hidden';
  return candidates.filter((node) => node.closest(hidden) === null);
}

export const SUBMIT = /^(?:确认恢复|确认|确定|提交|恢复)$/;
export const RETRY = /^(?:重试|原样重试)$/;
export const CHECK = /核对/;

export function note(modal: HTMLElement): HTMLInputElement | HTMLTextAreaElement {
  const scope = within(modal);
  const labelled = scope.queryAllByLabelText(/备注/);
  const placeholders = scope.queryAllByPlaceholderText(/备注/);
  const fields = [...new Set([...labelled, ...placeholders])].filter(
    (node) => node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement,
  );
  expect(fields, '备注输入框').toHaveLength(1);
  return fields[0]!;
}

export async function openRestore(server: Server, item: Diff): Promise<HTMLElement> {
  const detail = await openDetail(server, item);
  await click(action(detail, RESTORE));
  return waitFor(() => {
    const confirmations = dialogs().filter((node) => node.querySelector('input,textarea'));
    expect(confirmations, '确认恢复对话框').toHaveLength(1);
    expect(note(confirmations[0]!)).toBeDefined();
    return confirmations[0]!;
  });
}

export function noteError(field: HTMLElement): string {
  const ids = [field.getAttribute('aria-errormessage') ?? ''];
  if (field.getAttribute('aria-invalid') === 'true') {
    ids.push(field.getAttribute('aria-describedby') ?? '');
  }
  const referenced = ids
    .join(' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '');
  const help = field.closest('.ant-form-item')?.querySelector('.ant-form-item-explain-error');
  const nearby = help?.textContent ?? '';
  return compact([...referenced, nearby].join(' '));
}

const NOTICES =
  '[role="alert"], [role="status"], .ant-alert-message, .ant-message-notice, .ant-notification-notice';

export function notices(): string[] {
  const elements = document.body.querySelectorAll(NOTICES);
  return [...new Set(Array.from(elements, (node) => compact(node.textContent)).filter(Boolean))];
}

export function freshNotice(before: readonly string[]): string {
  return notices()
    .filter((text) => !before.includes(text))
    .join('\n');
}

export function expectNoStepUp(): void {
  for (const dialog of dialogs()) {
    expect(compact(dialog.textContent)).not.toMatch(/二次验证|动态码|短信验证码/);
  }
}
