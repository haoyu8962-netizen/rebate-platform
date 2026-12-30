import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, expect, vi } from 'vitest';
import { createAdminShell } from '../../../../apps/admin/src/App.tsx';
import type { PermissionSnapshot } from '../../../../apps/admin/src/providers/access-control/index.ts';
import { createDataProvider } from '../../../../apps/admin/src/providers/data/index.ts';
import { installMediaQuery } from '../admin-auth-qr/helpers.ts';
import { main, settle, squash, textOf } from '../admin-fund-ledger/helpers.ts';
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

// ---- the water level -----------------------------------------------------------------------

/** What 垫资水位 may say about W and P; exactly one of them for any reading. */
export const CONCLUSIONS = ['未录入', '已过期', '水位低', '正常', '暂无结论'] as const;
export type Conclusion = (typeof CONCLUSIONS)[number];

/** The reminders, word for word those of the payout queue page; the other conclusions have none. */
export const REMINDERS = {
  未录入: '企业支付宝余额未录入，支付宝打款会被拒绝。',
  已过期: '企业支付宝余额已过期，请重新录入后再打款。',
  水位低: '企业支付宝水位低，余额可能不够打款。',
} as const;
/** The reminders said in `text`. */
export function remindersIn(text: string): string[] {
  return Object.values(REMINDERS).filter((one) => squash(text).includes(one));
}

/** Each of `parts` as many times as it is in `text`. */
function occurrences<T extends string>(text: string, parts: readonly T[]): T[] {
  return parts.flatMap((part) => Array.from({ length: text.split(part).length - 1 }, () => part));
}
/**
 * The conclusions given in `text` (a flat textContent), repeats kept. The reminders hold the same
 * words, so every whole reminder is cut out first; working on the text and not on the elements,
 * this does not depend on how a reminder is marked up. The cut leaves a bar, so that the texts on
 * its two sides do not join into a name.
 */
function conclusionsIn(text: string): Conclusion[] {
  const rest = Object.values(REMINDERS).reduce<string>(
    (left, sentence) => left.split(sentence).join('|'),
    squash(text),
  );
  return occurrences(rest, CONCLUSIONS);
}
/** The conclusions whose words are anywhere in `text`, be it inside a reminder. */
function mentionedIn(text: string): Conclusion[] {
  return CONCLUSIONS.filter((one) => squash(text).includes(one));
}

/**
 * Checks that 垫资水位 gives `conclusion` once besides the reminders and no other conclusion, and
 * that its own reminder is there once and no other one (正常 and 暂无结论 have none).
 */
export function expectLevel(conclusion: Conclusion, note = 'the reading'): void {
  const text = squash(card('垫资水位').textContent);
  const found = conclusionsIn(text);
  // 「未录入」 may stand both in the place of W and as the conclusion.
  const given = conclusion === '未录入' ? [...new Set(found)] : found;
  expect(given, `${note}: the conclusion, reminders left out`).toEqual([conclusion]);
  const own = Object.entries(REMINDERS).flatMap(([name, sentence]) =>
    name === conclusion ? [sentence] : [],
  );
  expect(occurrences(text, Object.values(REMINDERS)), `${note}: its reminder`).toEqual(own);
}

/**
 * Checks that nothing of a ledger reading is on the page: no amount, no 「N 人」 and no conclusion
 * about W. 「正常」 is an everyday word, so outside the card it counts only as a text of its own.
 */
export function expectNoLedgerFigures(): void {
  const text = shown();
  expect(text.match(/\d+\.\d{2}(?!\d)/g) ?? [], 'no amount').toEqual([]);
  expect(countOf(text, '人'), 'no number of users').toEqual([]);
  expect(text, 'a failed read says nothing about W').not.toMatch(/未录入|已过期|水位低|暂无结论/);
  expect(titled(main(), '正常'), 'no 「正常」 of an earlier reading').toHaveLength(0);
  const level = hasCard('垫资水位') ? squash(card('垫资水位').textContent) : '';
  expect(conclusionsIn(level), 'no conclusion on the card').toEqual([]);
  expect(mentionedIn(level), 'nor its words in the error or no-access text').toEqual([]);
}
