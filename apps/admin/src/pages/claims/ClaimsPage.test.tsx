import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createAdminShell } from '../../App.tsx';
import { createDataProvider } from '../../providers/data/index.ts';
import { claimsTexts as t } from '../../texts/claims.ts';
import { STATUSES, type ClaimRow } from './model.ts';

vi.setConfig({ testTimeout: 60_000 });
// The first mount loads antd and the shell; a cold start takes longer than the 1 s default.
configure({ asyncUtilTimeout: 10_000 });

const LIST = '/admin/v1/claims';
const PAGE_SIZE = 20;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function claimId(index: number): string {
  return `0199a3b4-5c6d-7e8f-9a0b-${String(index + 100).padStart(12, '0')}`;
}

/** 3 auto-matched claims, then 40 in manual review. */
const ROWS: ClaimRow[] = Array.from({ length: 43 }, (_, index) => ({
  claim_id: claimId(index),
  order_no: `231005-${String(9000000000 + index)}`,
  platform: 'taobao',
  user: { user_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5c01', phone_masked: '135****6021' },
  paid_date: '2026-10-05',
  submitted_at: '2026-10-12T01:15:00Z',
  evidence_level: index < 3 ? 'strong' : 'weak',
  status: index < 3 ? 'auto_matched' : 'manual_review',
}));

interface Held {
  readonly query: Readonly<Record<string, string>>;
  readonly release: () => void;
}

function answer(query: Readonly<Record<string, string>>): Response {
  const page = Number(query['page']);
  const items = ROWS.filter((row) => !query['status'] || row.status === query['status']);
  const counts = Object.fromEntries(
    STATUSES.map((status) => [status, ROWS.filter((row) => row.status === status).length]),
  );
  return Response.json({
    code: 0,
    msg: '',
    trace_id: 't',
    data: {
      items: items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE),
      page,
      page_size: PAGE_SIZE,
      total: items.length,
      counts,
    },
  });
}

/** Mounts the shell on 找回审核; with `hold`, list reads after the first wait for release(). */
function mount(hold = false): {
  readonly queries: Record<string, string>[];
  readonly held: Held[];
} {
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
  const queries: Record<string, string>[] = [];
  const held: Held[] = [];
  const fetch: typeof globalThis.fetch = (input) => {
    const url = new URL(String(input));
    if (url.pathname !== LIST) return Promise.resolve(Response.json({ code: 0, data: null }));
    const query = Object.fromEntries(url.searchParams);
    queries.push(query);
    if (!hold || queries.length === 1) return Promise.resolve(answer(query));
    return new Promise((resolve) => held.push({ query, release: () => resolve(answer(query)) }));
  };
  render(
    createAdminShell({
      router: 'memory',
      permissionsProvider: async () => ({ isSuper: true, permissions: [] }),
      account: { username: 'ops-yi', displayName: 'ops-yi' },
      environment: 'test',
      onLogout: () => {},
      initialRoute: { menuId: 'claims' },
      dataProvider: createDataProvider({
        baseUrl: 'https://admin.example.test',
        fetch,
        getToken: () => 'admin-token',
        onError: () => {},
      }),
    }),
  );
  return { queries, held };
}

function main(): HTMLElement {
  return screen.getByRole('main');
}

function tab(name: RegExp): HTMLElement {
  return within(main()).getByRole('tab', { name });
}

it('[AC-ADMUX-A-5-UNIT#1] 人工审核中页签里提示还有自动匹配待确认，一键切过去只多读一次', async () => {
  const { queries } = mount();
  await waitFor(() => expect(within(main()).getByText(ROWS[0]!.claim_id)).toBeTruthy());
  fireEvent.click(tab(/人工审核中/));
  await waitFor(() => expect(queries.at(-1)?.['status']).toBe('manual_review'));
  const go = await within(main()).findByRole('button', { name: t.autoMatchedGo(3) });
  expect(within(main()).getByText(t.autoMatchedWaiting(3))).toBeTruthy();
  const before = queries.length;
  fireEvent.click(go);
  await waitFor(() => expect(queries).toHaveLength(before + 1));
  expect(queries.at(-1)).toMatchObject({ status: 'auto_matched', page: '1' });
  await waitFor(() => expect(tab(/自动匹配待确认/).getAttribute('aria-selected')).toBe('true'));
  // On the auto-matched tab itself the usual note shows, not the reminder.
  await waitFor(() => expect(within(main()).getByText(t.autoMatchedNote)).toBeTruthy());
  expect(within(main()).queryByText(t.autoMatchedWaiting(3))).toBeNull();
});

it('[AC-ADMUX-B-8-UNIT#1] 翻页在途时旧行和翻页器都留着，并有读屏加载提示；答复后换成新页', async () => {
  const { queries, held } = mount(true);
  await waitFor(() => expect(within(main()).getByText(ROWS[0]!.claim_id)).toBeTruthy());
  const pager = main().querySelector('.ant-pagination');
  expect(pager).not.toBeNull();
  fireEvent.click(within(pager as HTMLElement).getByTitle('2'));
  await waitFor(() => expect(held).toHaveLength(1));
  expect(queries.at(-1)).toMatchObject({ page: '2' });
  // Still the first page's rows, the pager, and a status line for screen readers.
  expect(within(main()).getByText(ROWS[0]!.claim_id)).toBeTruthy();
  expect(main().querySelector('.ant-pagination')).not.toBeNull();
  expect(
    within(main())
      .getAllByRole('status')
      .map((node) => node.textContent),
  ).toContain(t.loading);
  await act(async () => {
    held[0]!.release();
    await Promise.resolve();
  });
  await waitFor(() => expect(within(main()).getByText(ROWS[PAGE_SIZE]!.claim_id)).toBeTruthy());
  expect(within(main()).queryByText(ROWS[0]!.claim_id)).toBeNull();
  expect(
    within(main())
      .queryAllByRole('status')
      .map((node) => node.textContent),
  ).not.toContain(t.loading);
});

it('[AC-ADMUX-X-3-UNIT#1] 证据等级只显示中文，编码放在悬停提示里', async () => {
  mount();
  await waitFor(() => expect(within(main()).getByText(ROWS[0]!.claim_id)).toBeTruthy());
  const row = within(main()).getByText(ROWS[0]!.claim_id).closest('tr') as HTMLElement;
  const tag = within(row).getByText(t.evidence['strong']!);
  expect(tag.getAttribute('title')).toBe('strong');
  expect(row.textContent).not.toContain('strong');
});
