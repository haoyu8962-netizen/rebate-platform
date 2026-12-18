// F1-08cr：「调账单」页签的 `resetSeq`（新建调账结果未知后【去列表核对】）——已挂载时筛选与页码回到第一页全量、
// 只读一次；在那之后才挂载时直接从第一页全量起步，不先按地址里的残留条件读。读取经 data provider 的 custom
// （换成桩，立即回答空页），路由用浏览器路由（地址读写 window.location）。
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { BrowserRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { adjustmentsTexts } from '../../texts/adjustments.ts';
import { AdjustmentsTab } from './AdjustmentsTab.tsx';
import { PAGE_SIZE, adjustmentsStart, clearedStart } from './model.ts';

// One provider getter for every render, as refine's useDataProvider gives: useRead reads again when
// it changes, so a new function per render would read again on every render.
const provider = vi.hoisted(() => {
  const custom = vi.fn();
  return { custom, get: () => ({ custom }) };
});
const custom = provider.custom;
vi.mock('@refinedev/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@refinedev/core')>()),
  useDataProvider: () => provider.get,
}));

vi.setConfig({ testTimeout: 20_000 });

beforeEach(() => {
  // antd reads breakpoints through matchMedia, which jsdom does not provide.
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
  custom.mockImplementation(() => Promise.resolve({ data: { items: [], total: 0 } }));
});
afterEach(() => {
  cleanup();
  custom.mockReset();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

const USER = 'c1000001-0000-4000-8000-0000000000f1';
const LEFTOVER = `/adjustments?status=PENDING&reason_code=OTHER&user_id=${USER}&page=2`;
const FULL = { page: 1, page_size: PAGE_SIZE };

function tab(version: number, resetSeq: number, onListRead = vi.fn()): ReactElement {
  return (
    <BrowserRouter>
      <AdjustmentsTab
        canAdjust={false}
        planned={false}
        version={version}
        resetSeq={resetSeq}
        clock={{ now: () => 0 }}
        onNotice={() => {}}
        onListRead={onListRead}
      />
    </BrowserRouter>
  );
}

/** The query of every list read so far. */
const queries = (): unknown[] =>
  custom.mock.calls.map((call: unknown[]) => (call[0] as { query?: unknown }).query);
const address = (): URLSearchParams => new URLSearchParams(window.location.search);

function expectClearedAddress(): void {
  for (const key of ['status', 'reason_code', 'user_id', 'page'])
    expect(address().has(key), key).toBe(false);
}

it('[AC-F1-08cr-UNIT#4] 已挂载、按地址的筛选与第 2 页读过：resetSeq 变了（连同 version）只发一次无筛选第 1 页的读，筛选区与地址都清空', async () => {
  window.history.replaceState(null, '', LEFTOVER);
  const onListRead = vi.fn();
  const view = render(tab(0, 0, onListRead));
  await waitFor(() => expect(onListRead).toHaveBeenCalledWith(0, true));
  expect(queries()).toEqual([
    { page: 2, page_size: PAGE_SIZE, status: 'PENDING', reason_code: 'OTHER', user_id: USER },
  ]);
  expect(address().get('page')).toBe('2');

  custom.mockClear();
  onListRead.mockClear();
  view.rerender(tab(1, 1, onListRead));
  await waitFor(() => expect(onListRead).toHaveBeenCalledWith(1, true));
  expect(queries()).toEqual([FULL]);
  await waitFor(expectClearedAddress);
  // Both selects show their placeholder 「全部」, the user id is empty.
  expect(screen.getAllByText(adjustmentsTexts.all)).toHaveLength(2);
  expect(screen.getByLabelText(adjustmentsTexts.adjustments.filter.user)).toHaveProperty(
    'value',
    '',
  );

  // The same resetSeq again (another render, e.g. a later write) changes nothing more.
  custom.mockClear();
  onListRead.mockClear();
  view.rerender(tab(2, 1, onListRead));
  await waitFor(() => expect(onListRead).toHaveBeenCalledWith(2, true));
  expect(queries()).toEqual([FULL]);
});

it('[AC-F1-08cr-UNIT#5] 在 resetSeq 之后才挂载（从坏账核销页签核对）：首次就读无筛选第 1 页，不读地址里的残留条件，地址里的条件与页码清掉', async () => {
  window.history.replaceState(null, '', `${LEFTOVER}&tab=writeoffs`);
  const onListRead = vi.fn();
  render(tab(1, 1, onListRead));
  await waitFor(() => expect(onListRead).toHaveBeenCalledWith(1, true));
  expect(queries()).toEqual([FULL]);
  await waitFor(expectClearedAddress);
  // Not the tab's parameter: left to the page.
  expect(address().get('tab')).toBe('writeoffs');
});

it('[AC-F1-08cr-UNIT#6] clearedStart：去掉草稿、筛选与页码，保留地址里打开的详情', () => {
  const at = adjustmentsStart({ status: 'PENDING', user_id: USER, page: '3', detail: 'ADJ-1' });
  expect(at.page).toBe(3);
  expect(clearedStart(at)).toEqual({
    draft: { status: undefined, reasonCode: undefined, userId: '' },
    filters: {},
    page: 1,
    detail: 'ADJ-1',
  });
  expect(clearedStart(adjustmentsStart({ page: '2' }))).toEqual({
    draft: { status: undefined, reasonCode: undefined, userId: '' },
    filters: {},
    page: 1,
  });
});
