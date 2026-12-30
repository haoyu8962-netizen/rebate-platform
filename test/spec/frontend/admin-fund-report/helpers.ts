import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, expect, vi } from 'vitest';
import { createAdminShell } from '../../../../apps/admin/src/App.tsx';
import type { PermissionSnapshot } from '../../../../apps/admin/src/providers/access-control/index.ts';
import { createDataProvider } from '../../../../apps/admin/src/providers/data/index.ts';
import { installMediaQuery } from '../admin-auth-qr/helpers.ts';
import { main, settle, textOf } from '../admin-fund-ledger/helpers.ts';
import { BASE_URL, VIEW, createServer, snapshot, type Server } from './fixtures.ts';

// The page is reached only through the real shell (createAdminShell, menu id `reports`): no import
// of a page module, so the missing page is an assertion failure, not an import error. Importing
// admin-fund-ledger/helpers.ts also widens the waits of this directory (asyncUtilTimeout).
export const FLOW_TIMEOUT = 60_000;

export const NOT_CONNECTED = '转链与成交漏斗、Agent 看板尚未接入。';
export const REFRESH = /^刷新$/;
/** The four cards of 资金看板. */
export const CARDS = ['已入账未回款', '负余额', '待打款', '垫资水位'] as const;
export type CardTitle = (typeof CARDS)[number];

const mounted: Server[] = [];
afterEach(() => {
  const stray = mounted.splice(0).flatMap((server) => server.others());
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  expect(
    stray.map((request) => `${request.method} ${request.path}`),
    'only the two reads of the page went out',
  ).toEqual([]);
});

/** Mounts the real admin shell on 数据 / 报表 over the fake server. */
export async function mount(
  server: Server = createServer(),
  account: PermissionSnapshot = snapshot(VIEW),
): Promise<Server> {
  installMediaQuery();
  mounted.push(server);
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof globalThis.fetch>(() => Promise.reject(new Error('unexpected direct fetch'))),
  );
  const dataProvider = createDataProvider({
    baseUrl: BASE_URL,
    fetch: server.fetch,
    getToken: () => 'example-admin-token',
    onError: vi.fn(),
  });
  await act(async () => {
    render(
      createAdminShell({
        router: 'memory',
        initialRoute: { menuId: 'reports' },
        permissionsProvider: async () => account,
        account: { username: 'fin-report', displayName: '财务' },
        environment: 'test',
        onLogout: vi.fn(),
        dataProvider,
      }),
    );
  });
  await settle();
  return server;
}

/** Waits until the page sent each read `times` times and every answer is in. */
export async function answered(server: Server, times: number): Promise<void> {
  await waitFor(() => expect(server.counts(), 'the two reads').toEqual([times, times]));
  await waitFor(() => expect(server.pending).toBe(0));
  await settle();
}

// ---- texts ---------------------------------------------------------------------------------

/** Shown text of `node`: its parts joined with spaces, an amount split over parts made whole. */
export function shown(node: HTMLElement = main()): string {
  return textOf(node)
    .replace(/\s+/g, ' ')
    .replace(/¥ /g, '¥')
    .replace(/- (?=¥)/g, '-')
    .replace(/ (?=[.,]\d)/g, '');
}
/** The amounts of `text` as written (¥, thousands, two decimals, `-` before ¥), no repeats. */
export function amounts(text: string): string[] {
  return [...new Set(text.match(/-?¥[\d,]+\.\d{2}(?!\d)/g) ?? [])].sort();
}
/** The amount that follows `label` in `text`, with no other figure in between. */
export function amountAfter(text: string, label: RegExp): string | undefined {
  const pattern = `(?:${label.source})[^\\d¥-]*(-?¥[\\d,]+\\.\\d{2})(?!\\d)`;
  return new RegExp(pattern).exec(text)?.[1];
}
/** The figures of `text` followed by the unit `unit` (「7 笔」 gives 7). */
export function countOf(text: string, unit: '人' | '笔'): string[] {
  const pattern = new RegExp(`(-?[\\d,.]+) ?${unit}`, 'g');
  return Array.from(text.matchAll(pattern), (found) => found[1]!);
}

// ---- cards ---------------------------------------------------------------------------------

/** Elements of `root` that directly hold `title` as a text of its own. */
function titled(root: Element, title: string): Element[] {
  return [root, ...root.querySelectorAll('*')].filter((node) =>
    Array.from(node.childNodes).some(
      (child) => child.nodeName === '#text' && (child.textContent ?? '').trim() === title,
    ),
  );
}
/** The largest part around the title `title` that holds no other card's title. */
export function card(title: CardTitle): HTMLElement {
  const [start] = titled(main(), title);
  expect(start, `card 「${title}」`).toBeDefined();
  const others = CARDS.filter((one) => one !== title);
  let part = start as HTMLElement;
  let parent = part.parentElement;
  while (parent !== null && parent !== main()) {
    const around = parent;
    if (others.some((one) => titled(around, one).length > 0)) break;
    part = around;
    parent = around.parentElement;
  }
  return part;
}
export function hasCard(title: CardTitle): boolean {
  return titled(main(), title).length > 0;
}
/** Shown text of the card `title`, once it is there. */
export async function cardText(title: CardTitle): Promise<string> {
  await waitFor(() => expect(hasCard(title), `card 「${title}」`).toBe(true));
  return shown(card(title));
}

/** Checks that no figure of a reading is on the page: no amount and no 「N 人」. */
export function expectNoLedgerFigures(): void {
  const text = shown();
  expect(text.match(/\d+\.\d{2}(?!\d)/g) ?? [], 'no amount').toEqual([]);
  expect(countOf(text, '人'), 'no number of users').toEqual([]);
  expect(text, 'a failed read says nothing about W').not.toMatch(/未录入|已过期|水位低/);
}
