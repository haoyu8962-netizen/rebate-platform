// F1-10q harness (claude-independent): the real admin shell (browser router, signed in) at /messages
// over ./fixtures.ts. The page is reached only through the shell and read by tabs, labels, column
// titles and visible text, so a missing tab is an assertion failure, not an import error.
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, vi } from 'vitest';
import { createAdminShell } from '../../../../apps/admin/src/App.tsx';
import type { AdminAuthProvider } from '../../../../apps/admin/src/providers/auth/index.ts';
import { createDataProvider } from '../../../../apps/admin/src/providers/data/index.ts';
import { harness, signIn } from '../admin-auth/fixtures.ts';
import { installMediaQuery } from '../admin-auth-qr/helpers.ts';
import { BASE_URL, snapshot } from '../admin-messages/fixtures.ts';
import {
  action,
  click,
  main,
  openTab,
  panelOf,
  settle,
  squash,
} from '../admin-messages/helpers.ts';
import { DAY_MS, NOW, type LogItem, type Server } from './fixtures.ts';

/** Per-test timeout of the multi-step flows. */
export const FLOW_TIMEOUT = 60_000;
export const TAB = '发送记录';
export const NOTE = '不含验证码短信；后台关闭推送的模板不产生推送记录。';
export const RANGE_ERROR = '请选择起止时间：开始不晚于结束，跨度不超过 31 天';
export const USER_ERROR = '请输入完整的用户 UID';
export const QUERY = /^查询$/;
export const RESET = /^重置$/;
/** The button of an empty list with conditions applied. */
export const RESET_FILTERS = /^重置条件$/;
export const EMPTY = /暂无|没有符合条件/;
export const LOAD_FAILED = /失败|出错|错误/;

const BEIJING_MS = 8 * 3_600_000;
const sessions: AdminAuthProvider[] = [];

/** Unmounts the shell, signs out and puts the real clock and address back. */
export function unmount(): void {
  cleanup();
  for (const session of sessions.splice(0)) session.dispose();
  vi.useRealTimers();
  window.history.replaceState(null, '', '/');
}
afterEach(unmount);

/** Mounts the shell at `path` with the clock at `now`; the account holds the server's grants. */
export async function mount(server: Server, path = '/messages', now = NOW): Promise<void> {
  installMediaQuery();
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof globalThis.fetch>(() => Promise.reject(new Error('unexpected direct fetch'))),
  );
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(now));
  const auth = harness().create();
  sessions.push(auth);
  await signIn(auth);
  window.history.replaceState(null, '', path);
  await act(async () => {
    render(
      createAdminShell({
        router: 'browser',
        authProvider: auth,
        permissionsProvider: async () => snapshot(server.permissions),
        account: { username: 'ops-yi', displayName: '运营' },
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
  await settled(server);
}

export async function settled(server: Server): Promise<void> {
  await settle();
  await waitFor(() => expect(server.pending).toBe(0));
  await settle();
}

/** Waits until exactly `count` reads of the send log were sent and answered. */
export async function readsDone(server: Server, count: number): Promise<void> {
  await waitFor(() => expect(server.reads).toHaveLength(count));
  await settled(server);
  expect(server.reads).toHaveLength(count);
}

/** Mounts the page, opens 「发送记录」 and waits for its first read. */
export async function openLogs(server: Server, now = NOW): Promise<void> {
  await mount(server, '/messages', now);
  await openTab(TAB);
  await readsDone(server, 1);
}

export const panel = (): HTMLElement => panelOf(TAB);
export const panelText = (): string => squash(panel().textContent);

/** Presses 【查询】 / 【重置】 / … of the tab. */
export async function press(server: Server, name: RegExp): Promise<void> {
  await click(action(panel(), name));
  await settled(server);
}

/** Names of the selected tabs of the page. */
export function selectedTabs(): string[] {
  return Array.from(main().querySelectorAll('[role="tab"][aria-selected="true"]'), (tab) =>
    squash(tab.textContent),
  );
}

// ---- table -------------------------------------------------------------------------------------

export function columnTitles(): string[] {
  return Array.from(panel().querySelectorAll('thead th'))
    .filter((cell) => !cell.classList.contains('ant-table-cell-scrollbar'))
    .map((cell) => squash(cell.textContent));
}

export function dataRows(): HTMLElement[] {
  return Array.from(panel().querySelectorAll<HTMLElement>('tbody > tr')).filter(
    (row) =>
      row.getAttribute('aria-hidden') !== 'true' &&
      !row.classList.contains('ant-table-measure-row') &&
      !row.classList.contains('ant-table-placeholder'),
  );
}

/** The cell of `row` under the column titled `title`. */
export function cell(row: HTMLElement, title: string): HTMLElement {
  const index = columnTitles().indexOf(title);
  expect(index, `column ${title}`).toBeGreaterThanOrEqual(0);
  const found = row.children[index];
  expect(found, `a cell under ${title}`).toBeDefined();
  return found as HTMLElement;
}
export const cellText = (row: HTMLElement, title: string): string =>
  squash(cell(row, title).textContent);

/** The one row whose 创建时间 shows `minute` (「MM-DDHH:mm」, Beijing). */
export function rowAt(minute: string): HTMLElement {
  const found = dataRows().filter((row) => cellText(row, '创建时间').includes(minute));
  expect(found, `one row created at ${minute}`).toHaveLength(1);
  return found[0]!;
}

export async function listed(items: readonly LogItem[]): Promise<void> {
  await waitFor(() => expect(dataRows()).toHaveLength(items.length));
}

const NEXT = '.ant-pagination-next button, .ant-pagination-next a';
export async function nextPage(server: Server): Promise<void> {
  const next = panel().querySelector<HTMLElement>(NEXT);
  expect(next, 'a 「下一页」 control').not.toBeNull();
  await click(next!);
  await settled(server);
}

// ---- filters -----------------------------------------------------------------------------------

/** The inputs of the filter labelled `label` (spaces ignored). */
function inputsOf(label: RegExp): HTMLInputElement[] {
  const labels = Array.from(panel().querySelectorAll('label')).filter((node) =>
    label.test(squash(node.textContent)),
  );
  expect(labels, `one filter labelled ${String(label)}`).toHaveLength(1);
  const field = labels[0]!.closest('.ant-form-item');
  expect(field, `${String(label)} sits in a form item`).not.toBeNull();
  return Array.from(field!.querySelectorAll('input')).filter((input) => input.type !== 'hidden');
}

export const FILTER = {
  range: /^创建时间/,
  user: /^用户UID/i,
  code: /^模板/,
  channel: /^渠道/,
  status: /^状态/,
} as const;

export function filterInput(label: RegExp): HTMLInputElement {
  const found = inputsOf(label);
  expect(found, `one input for ${String(label)}`).toHaveLength(1);
  return found[0]!;
}

export async function enter(input: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value } });
  });
  await act(async () => {
    fireEvent.blur(input);
  });
}

/** Text shown in the start and end boxes of 创建时间. */
export function shownRange(): string[] {
  const boxes = inputsOf(FILTER.range);
  expect(boxes, '创建时间 has a start and an end box').toHaveLength(2);
  return boxes.map((box) => box.value);
}

/** Types one end of 创建时间, to the second. */
async function typeTime(index: 0 | 1, text: string): Promise<void> {
  expect(shownRange()[index], 'the box holds a time to the second').toMatch(
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/,
  );
  const box = inputsOf(FILTER.range)[index]!;
  await act(async () => {
    fireEvent.focus(box);
    fireEvent.mouseDown(box);
    fireEvent.change(box, { target: { value: text } });
  });
  await act(async () => {
    fireEvent.keyDown(box, { key: 'Enter', code: 'Enter', keyCode: 13 });
    fireEvent.blur(box);
  });
  await settle();
  expect(inputsOf(FILTER.range)[index]!.value).toBe(text);
}
export async function typeRange(start: string, end: string): Promise<void> {
  await typeTime(0, start);
  await typeTime(1, end);
}

function options(): HTMLElement[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      '.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option',
    ),
  );
}
function optionOf(names: readonly string[]): HTMLElement | undefined {
  const wanted = names.map(squash);
  const exact = options().find((node) => wanted.includes(squash(node.textContent)));
  if (exact !== undefined) return exact;
  return options().find((node) => wanted.some((name) => squash(node.textContent).includes(name)));
}

/** Opens the select labelled `label` and picks the option showing `name`. */
export async function choose(label: RegExp, name: string): Promise<void> {
  const input = filterInput(label);
  await act(async () => {
    fireEvent.mouseDown(input);
  });
  await waitFor(() => expect(optionOf([name]), `option ${name}`).toBeDefined());
  await click(optionOf([name])!);
  await settle();
}

/** Sets 模板 to `code`: a text box, or a select whose options show the code or its name. */
export async function chooseTemplate(code: string, name: string): Promise<void> {
  const input = filterInput(FILTER.code);
  if (input.getAttribute('role') !== 'combobox') return enter(input, code);
  await act(async () => {
    fireEvent.mouseDown(input);
  });
  await settle();
  for (const text of [code, name]) {
    if (optionOf([code, name]) !== undefined) break;
    // Not among the options drawn first: search for it.
    await act(async () => {
      fireEvent.change(input, { target: { value: text } });
    });
    await settle();
  }
  const option = optionOf([code, name]);
  if (option === undefined) return enter(input, code);
  await click(option);
  await settle();
}

// ---- requests ----------------------------------------------------------------------------------

/** The instant of a time sent in a query: ISO 8601 with Z or an offset. */
function instant(value: string | undefined): number {
  expect(value).toMatch(/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/);
  return Date.parse(value!);
}

/** `from` and `to` of a read are exactly these two instants, however they are written. */
function expectInstants(query: Record<string, string>, from: number, to: number): void {
  const sent = `sent ${query['from']} – ${query['to']}`;
  expect([instant(query['from']), instant(query['to'])], sent).toEqual([from, to]);
}

/** A read covers `from` up to, not including, `to` (Beijing `YYYY-MM-DD HH:mm:ss`). */
export function expectRange(query: Record<string, string>, from: string, to: string): void {
  const beijing = (text: string) => Date.parse(`${text.replace(' ', 'T')}+08:00`);
  expectInstants(query, beijing(from), beijing(to));
}

/**
 * A read covers the seven Beijing days at `now`, today included: from 00:00:00 six days ago up to,
 * not including, 00:00:00 tomorrow. The two ends are checked as a pair; no other window counts.
 */
export function expectLastSevenDays(query: Record<string, string>, now: string): void {
  const today = Math.floor((Date.parse(now) + BEIJING_MS) / DAY_MS) * DAY_MS - BEIJING_MS;
  expectInstants(query, today - 6 * DAY_MS, today + DAY_MS);
}

/** The conditions of a read other than the time range and the paging. */
export function conditionsOf(query: Record<string, string>): Record<string, string> {
  const paging = ['from', 'to', 'page', 'page_size'];
  return Object.fromEntries(Object.entries(query).filter(([key]) => !paging.includes(key)));
}
