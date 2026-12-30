// 资金页签单元测试共用：假服务端（按「方法 路径」排队作答并记录请求）、按权限挂载页面、填表与点按钮。
import { Refine, type AuthProvider } from '@refinedev/core';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';
import { expect, vi } from 'vitest';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { createDataProvider } from '../../providers/data/index.ts';

export interface Logged {
  readonly method: string;
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  readonly key: string | null;
  readonly stepUp: string | null;
  readonly body: string | null;
}
type Answer = (request: Logged) => Response | Promise<Response>;

export function envelope(code: number, data: unknown, status = code === 0 ? 200 : 400): Response {
  return Response.json(
    { code, msg: code === 0 ? '' : 'test refusal', data, trace_id: 'test-trace' },
    { status },
  );
}
export const ok =
  (data: unknown): Answer =>
  () =>
    envelope(0, data);
export const refused =
  (code: number, status: number, data: unknown = null): Answer =>
  () =>
    envelope(code, data, status);
/** The request left, no answer came. */
export const networkDown: Answer = () => Promise.reject(new TypeError('offline'));
export const pageOf = (items: readonly unknown[], total = items.length): unknown => ({
  items,
  page: 1,
  page_size: 20,
  total,
});

/** `reads` answer a GET of a path; `writes` are taken one after another, whatever their path. */
export function createServer(reads: Readonly<Record<string, Answer>>, writes: Answer[] = []) {
  const log: Logged[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const headers = new Headers(init?.headers);
    const request: Logged = {
      method: (init?.method ?? 'GET').toUpperCase(),
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      key: headers.get('Idempotency-Key'),
      stepUp: headers.get('X-Step-Up-Token'),
      body: typeof init?.body === 'string' ? init.body : null,
    };
    log.push(request);
    const answer = request.method === 'GET' ? reads[url.pathname] : writes.shift();
    if (answer === undefined) throw new TypeError(`unexpected ${request.method} ${url.pathname}`);
    return answer(request);
  };
  return {
    fetch,
    reads: (path: string) => log.filter((item) => item.method === 'GET' && item.path === path),
    writes: () => log.filter((item) => item.method !== 'GET'),
  };
}
export type TestServer = ReturnType<typeof createServer>;

export function accessOf(...points: readonly string[]): AccessControl {
  return { isSuper: false, can: (point) => points.includes(point), stepUpTier: () => 'totp' };
}

/** antd reads breakpoints through matchMedia, which jsdom does not provide. */
export function stubMatchMedia(): void {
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
}

/** The signed-in account the result-unknown marker is kept under. */
const SIGNED_IN: AuthProvider = {
  login: () => Promise.resolve({ success: true }),
  logout: () => Promise.resolve({ success: true }),
  check: () => Promise.resolve({ authenticated: true }),
  onError: () => Promise.resolve({}),
  getIdentity: () => Promise.resolve({ admin_id: 'test-admin' }),
};

export async function mount(server: TestServer, page: ReactElement, address = '/'): Promise<void> {
  await act(async () => {
    render(
      <MemoryRouter initialEntries={[address]}>
        <Refine
          dataProvider={createDataProvider({
            baseUrl: 'https://admin.example.test',
            fetch: server.fetch,
            getToken: () => 'test-admin-token',
            onError: () => {},
          })}
          authProvider={SIGNED_IN}
          options={{ disableTelemetry: true }}
        >
          {page}
        </Refine>
      </MemoryRouter>,
    );
  });
}

const squash = (text: string | null | undefined): string => (text ?? '').replace(/\s/g, '');

/** Buttons whose text, or accessible name, is `name`. */
export function buttons(name: string, root: ParentNode = document.body): HTMLButtonElement[] {
  const wanted = squash(name);
  return Array.from(root.querySelectorAll('button')).filter(
    (node) =>
      squash(node.textContent) === wanted || squash(node.getAttribute('aria-label')) === wanted,
  );
}
export function button(name: string, root: ParentNode = document.body): HTMLButtonElement {
  const found = buttons(name, root);
  expect(found, `one button ${name}`).toHaveLength(1);
  return found[0]!;
}
export async function click(node: HTMLElement): Promise<void> {
  await act(async () => {
    fireEvent.click(node);
  });
}
export async function openTab(name: string): Promise<void> {
  const tab = Array.from(document.querySelectorAll<HTMLElement>('[role="tab"]')).find(
    (node) => node.textContent === name,
  );
  expect(tab, `tab ${name}`).toBeDefined();
  await click(tab!);
}

/** The open dialog titled `title`, or undefined. */
export function dialog(title: string): HTMLElement | undefined {
  const heading = Array.from(document.querySelectorAll<HTMLElement>('.ant-modal-title')).find(
    (node) => node.textContent === title,
  );
  return heading?.closest<HTMLElement>('.ant-modal') ?? undefined;
}
export async function dialogOpen(title: string): Promise<HTMLElement> {
  await waitFor(() => expect(dialog(title)).toBeDefined());
  return dialog(title)!;
}
export async function dialogClosed(title: string): Promise<void> {
  await waitFor(() => expect(dialog(title)).toBeUndefined());
}

/** Types into the box labelled `label` (a date box also takes its Enter). */
export async function type(root: HTMLElement, label: string, value: string): Promise<void> {
  const box = within(root).getByLabelText(label);
  await act(async () => {
    fireEvent.mouseDown(box);
    fireEvent.change(box, { target: { value } });
  });
}
/** Picks `option` in the select labelled `label`. */
export async function choose(root: HTMLElement, label: string, option: string): Promise<void> {
  const box = within(root).getByLabelText(label);
  await act(async () => {
    fireEvent.mouseDown(box);
  });
  const found = await waitFor(() => {
    const item = Array.from(document.querySelectorAll<HTMLElement>('.ant-select-item-option')).find(
      (node) => node.textContent === option && node.closest('.ant-select-dropdown-hidden') === null,
    );
    expect(item, `option ${option}`).toBeDefined();
    return item!;
  });
  await click(found);
}
