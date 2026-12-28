// The console as the browser opens it: the real shell and its own guard over a fake /admin/v1.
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
import type { Schema } from '../../../../packages/contracts-ts/src/index.ts';
import { installMediaQuery } from '../admin-auth-qr/helpers.ts';

configure({ asyncUtilTimeout: 10_000 });
export const FLOW_TIMEOUT = 60_000;
export const NOW = '2026-11-05T15:30:00+08:00';
export const ADMIN_ID = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5b01';
export const OTHER_ADMIN_ID = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5b02';
export const STEP_UP = 'POST /admin/v1/auth/step-up';
const ME = 'GET /admin/v1/me/permissions';
const TRACE_ID = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5a6b';
/** What the page may say of a write it knows nothing definite about: never that it failed. */
export const SAYS_FAILED = /失败|没有(?:录入|批准|发布|导入|保存)成功|未导入|没有发布：/;

export interface Sent {
  readonly key: string;
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  readonly headers: Headers;
  readonly raw: string | null;
  readonly form: FormData | undefined;
}
export type Reply = (request: Sent) => Response | Promise<Response>;

export const ok =
  (data: unknown): Reply =>
  () =>
    Response.json({ code: 0, msg: '', data, trace_id: TRACE_ID });
export const refused =
  (status: number, code: number, data: unknown = null): Reply =>
  () =>
    Response.json({ code, msg: '请求未完成', data, trace_id: TRACE_ID }, { status });
/** The request left and no answer came back. */
export const lost: Reply = () => Promise.reject(new TypeError('connection reset'));
export const pageOf = (...items: readonly unknown[]): unknown => ({
  items,
  page: 1,
  page_size: 20,
  total: items.length,
});

export interface Account {
  readonly permissions?: readonly string[];
  readonly isSuper?: boolean;
  readonly verifyPhone?: string | null;
}

/**
 * `routes` answers `METHOD /path`; `queue` goes first, one answer per request. Anything else fails
 * the test, unless `fallback` answers it.
 */
export function createServer(
  account: Account,
  routes: Readonly<Record<string, Reply>>,
  fallback?: Reply,
) {
  const log: Sent[] = [];
  const unexpected: string[] = [];
  const queued = new Map<string, Reply[]>();
  let proofs = 0;
  const me = {
    admin_id: ADMIN_ID,
    username: 'ops-yi',
    display_name: '运营小狸',
    is_super: account.isSuper ?? false,
    verify_phone_masked: account.verifyPhone ?? null,
    permissions: (account.permissions ?? []).map((key) => ({
      key,
      step_up_tier: null,
      step_up_operations: [],
    })),
  };
  const known: Record<string, Reply> = {
    [ME]: ok(me),
    [STEP_UP]: (request) => {
      const body = JSON.parse(request.raw ?? '{}') as Schema<'AdminStepUpRequest'>;
      if (body.tier !== 'totp' || body.code !== '123456') return refused(400, 20002)(request);
      proofs += 1;
      return ok({
        step_up_token: `proof-${proofs}`,
        tier: 'totp',
        expire_at: '2099-01-01T00:00:00Z',
      })(request);
    },
    ...routes,
  };
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = (
      init?.method ?? (input instanceof Request ? input.method : 'GET')
    ).toUpperCase();
    const request: Sent = {
      key: `${method} ${decodeURIComponent(url.pathname)}`,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      headers: new Headers(init?.headers),
      raw: typeof init?.body === 'string' ? init.body : null,
      form: init?.body instanceof FormData ? init.body : undefined,
    };
    log.push(request);
    const reply = queued.get(request.key)?.shift() ?? known[request.key] ?? fallback;
    if (reply === undefined) {
      unexpected.push(request.key);
      return refused(500, 50001)(request);
    }
    return reply(request);
  };
  return {
    log,
    unexpected,
    fetch,
    sent: (key: string) => log.filter((request) => request.key === key),
    /** Everything that is not a read, step-up included. */
    writes: () => log.filter(({ key }) => !key.startsWith('GET ')),
    queue(key: string, ...replies: readonly Reply[]) {
      queued.set(key, [...(queued.get(key) ?? []), ...replies]);
    },
  };
}
export type Server = ReturnType<typeof createServer>;

const mounted = new Set<Server>();
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/');
  const unexpected = [...mounted].flatMap((server) => server.unexpected);
  mounted.clear();
  expect(unexpected, 'requests the fake server does not know').toEqual([]);
});

/** Opens `address` signed in, as the browser entry does (its guard reads /me/permissions). */
export async function open(server: Server, address: string, now = NOW): Promise<void> {
  mounted.add(server);
  installMediaQuery();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(now));
  vi.stubGlobal('fetch', server.fetch);
  window.sessionStorage.setItem(
    'couli.admin.session',
    JSON.stringify({
      admin_token: 'example-admin-token',
      expires_at: new Date(Date.parse(now) + 8 * 3_600_000).toISOString(),
      idle_timeout_sec: 1800,
      last_active_at: new Date(now).toISOString(),
    }),
  );
  window.history.replaceState(null, '', address);
  await act(async () => {
    render(
      createAdminShell({
        router: 'browser',
        permissionsProvider: () => Promise.reject(new Error('the guard reads the permissions')),
        account: { username: '', displayName: '' },
        environment: 'test',
        onLogout: () => undefined,
      }),
    );
  });
  await waitFor(() => expect(document.querySelector('main')).not.toBeNull());
}

export const bodyOf = (request: Sent | undefined): unknown => JSON.parse(request?.raw ?? 'null');
export const IDEMPOTENCY_KEY = 'Idempotency-Key';
export const PROOF = 'X-Step-Up-Token';

export function main(): HTMLElement {
  const found = document.querySelector('main');
  expect(found, 'main content').not.toBeNull();
  return found!;
}
export const text = (root: Element = document.body): string => root.textContent ?? '';
export const seen = (value: string | RegExp, root?: Element): Promise<void> =>
  waitFor(() => {
    if (typeof value === 'string') expect(text(root)).toContain(value);
    else expect(text(root)).toMatch(value);
  });

const squash = (value: string | null | undefined): string => (value ?? '').replace(/\s/g, '');
/** Buttons and links by their text or accessible name (jsdom keeps a finished loading icon). */
export function actions(name: string | RegExp, root: ParentNode = document.body): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>('button, a')].filter((node) =>
    [node.textContent, node.getAttribute('aria-label')].some((label) =>
      typeof name === 'string'
        ? squash(label) === squash(name)
        : label !== null && name.test(label.trim()),
    ),
  );
}
export function action(name: string | RegExp, root: ParentNode = document.body): HTMLButtonElement {
  const found = actions(name, root);
  expect(found, `one action ${String(name)}`).toHaveLength(1);
  return found[0] as HTMLButtonElement;
}
export async function click(node: Element): Promise<void> {
  await act(async () => {
    fireEvent.click(node);
  });
}
/** Presses the one action of that name, once it is there and can be used. */
export async function press(
  name: string | RegExp,
  root: ParentNode = document.body,
): Promise<void> {
  await waitFor(() => expect(action(name, root).disabled).not.toBe(true));
  await click(action(name, root));
}
/** Waits until `find` gives exactly one element; one that never comes fails as an assertion. */
export function only<T extends HTMLElement>(find: () => readonly T[], what: string): Promise<T> {
  return waitFor(() => {
    const found = find();
    expect(found, `one ${what}`).toHaveLength(1);
    return found[0]!;
  });
}
/** The one field of that label, as it is now. */
export function field(
  root: HTMLElement,
  label: string | RegExp,
  selector = 'input, textarea',
): HTMLInputElement {
  const found = within(root).queryAllByLabelText<HTMLInputElement>(label, { selector });
  expect(found, `one field ${String(label)}`).toHaveLength(1);
  return found[0]!;
}
export async function type(root: HTMLElement, label: string | RegExp, value: string) {
  const box = await waitFor(() => field(root, label));
  await act(async () => {
    fireEvent.mouseDown(box);
    fireEvent.change(box, { target: { value } });
  });
}
export async function choose(root: HTMLElement, label: string, option: string): Promise<void> {
  const box = await only(
    () => within(root).queryAllByRole('combobox', { name: label }),
    `combobox ${label}`,
  );
  await act(async () => {
    fireEvent.mouseDown(box);
  });
  const item = await waitFor(() => {
    const found = [...document.querySelectorAll<HTMLElement>('.ant-select-item-option')].find(
      (node) => text(node) === option && node.closest('.ant-select-dropdown-hidden') === null,
    );
    expect(found, `option ${option}`).toBeDefined();
    return found!;
  });
  await click(item);
}
export async function tab(name: string): Promise<void> {
  await click(await only(() => within(main()).queryAllByRole('tab', { name }), `tab ${name}`));
}

/** The open dialog or drawer that has this title. */
export function dialogs(title: string): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('.ant-modal-title, .ant-drawer-title')]
    .filter((node) => text(node) === title)
    .map((node) => node.closest<HTMLElement>('.ant-modal, .ant-drawer')!);
}
export async function dialog(title: string): Promise<HTMLElement> {
  await waitFor(() => expect(dialogs(title), `dialog ${title}`).toHaveLength(1));
  return dialogs(title)[0]!;
}
export const closed = (title: string): Promise<void> =>
  waitFor(() => expect(dialogs(title), `dialog ${title}`).toHaveLength(0));

export const STEP_UP_TITLE = '二次验证 · 动态码';
export async function verify(): Promise<void> {
  const modal = await dialog(STEP_UP_TITLE);
  await type(modal, '动态码', '123456');
  await press('验证并继续', modal);
}
/** Lets answers already given, and whatever they start, run out. */
export async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}
