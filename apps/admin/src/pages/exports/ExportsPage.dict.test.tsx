// F1-08czb: the names of an export's status and source come from the console dictionary
// (admin_dict.export_status.*, admin_dict.export_resource.*). A code the dictionary has no name for
// shows the code itself everywhere it is named (状态 column and tabs, 资源 column and 来源页面), never
// the page's own copy.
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
import { exportsTexts as t } from '../../texts/exports.ts';
import type { ExportRow } from './model.ts';

vi.setConfig({ testTimeout: 60_000 });
configure({ asyncUtilTimeout: 10_000 });

const names = vi.hoisted(() => ({
  statuses: {
    pending: 'example-status-pending',
    running: 'example-status-running',
    done: 'example-status-done',
    expired: 'example-status-expired',
    cancelled: 'example-status-cancelled',
    // failed deliberately has no name.
  } as Readonly<Record<string, string>>,
  resources: {
    users: 'example-source-users',
    audit_logs: 'example-source-audit',
    tax_withdrawals: 'example-source-tax',
    orders: 'example-source-orders',
    // ledger deliberately has no name.
  } as Readonly<Record<string, string>>,
}));

// The real dictionary's status names (BR-TEXT-25), kept to check they do not show up here.
const real = vi.hoisted(() => ({ statuses: {} as Record<string, string> }));

vi.mock('../../../../../contracts/texts.admin.default.json', async (importOriginal) => {
  const actual = await importOriginal<{ default: { texts: Record<string, string> } }>();
  const prefix = 'admin_dict.export_status.';
  for (const [key, name] of Object.entries(actual.default.texts))
    if (key.startsWith(prefix)) real.statuses[key.slice(prefix.length)] = name;
  const texts: Record<string, string> = {};
  for (const [code, name] of Object.entries(names.statuses))
    texts[`admin_dict.export_status.${code}`] = name;
  for (const [code, name] of Object.entries(names.resources))
    texts[`admin_dict.export_resource.${code}`] = name;
  return { default: { texts } };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const FAILED_ID = 'exp_Fx3Qw8Rt5Ym1Zx7N';
const DONE_ID = 'exp_Dx3Qw8Rt5Ym1Zx7N';

function task(id: string, patch: Partial<ExportRow>): ExportRow {
  return {
    id,
    resource: 'users',
    filters_summary: `example filters ${id}`,
    masked: true,
    created_by: 'adm_0000000000000001',
    created_by_name: 'example-operator',
    created_at: '2026-10-19T01:20:00Z',
    status: 'done',
    progress: null,
    failure_reason: null,
    file_name: 'example.csv',
    row_count: 12,
    expires_at: '2099-01-01T00:00:00Z',
    ...patch,
  };
}

const ITEMS: readonly ExportRow[] = [
  task(FAILED_ID, {
    resource: 'ledger',
    status: 'failed',
    failure_reason: 'example failure',
    file_name: null,
    row_count: null,
    expires_at: null,
  }),
  task(DONE_ID, { resource: 'users' }),
];

function mount(): void {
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
  const fetch: typeof globalThis.fetch = () =>
    Promise.resolve(
      Response.json({
        code: 0,
        msg: '',
        data: { items: ITEMS, page: 1, page_size: 20, total: ITEMS.length },
        trace_id: 't',
      }),
    );
  render(
    createAdminShell({
      router: 'memory',
      permissionsProvider: async () => ({ isSuper: true, permissions: [] }),
      account: { username: 'ops-yi', displayName: 'ops-yi' },
      environment: 'test',
      onLogout: () => {},
      initialRoute: { menuId: 'exports' },
      dataProvider: createDataProvider({
        baseUrl: 'https://admin.example.test',
        fetch,
        getToken: () => 'admin-token',
        onError: () => {},
      }),
    }),
  );
}

function main(): HTMLElement {
  return screen.getByRole('main');
}

/** The cell of row `id` under the column titled `title`. */
function cellOf(id: string, title: string): HTMLElement {
  const titles = Array.from(main().querySelectorAll('thead th')).map((cell) =>
    (cell.textContent ?? '').trim(),
  );
  const index = titles.indexOf(title);
  expect(index, title).toBeGreaterThanOrEqual(0);
  const row = screen.getByText(id).closest('tr');
  expect(row, id).not.toBeNull();
  const cell = row!.children[index];
  expect(cell, `${id} ${title}`).toBeDefined();
  return cell as HTMLElement;
}

function tabNames(): string[] {
  return within(main())
    .queryAllByRole('tab')
    .map((tab) => (tab.textContent ?? '').trim());
}

function shownOptions(): HTMLElement[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      '.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option',
    ),
  );
}

it('[AC-F1-08czb-UNIT#4] 字典缺状态名或来源名时，状态列、状态筛选、来源筛选与资源列都显示编码本身，不退回页面自带的中文', async () => {
  mount();
  await waitFor(() => expect(screen.getByText(FAILED_ID)).toBeTruthy());

  // 状态 column: the named status shows the dictionary name, the unnamed one its code.
  expect(cellOf(DONE_ID, t.columns.status).textContent).toContain(names.statuses['done']);
  const failedStatus = cellOf(FAILED_ID, t.columns.status).textContent ?? '';
  expect(failedStatus).toContain('failed');
  expect(real.statuses['failed']).toBeTruthy();
  expect(failedStatus).not.toContain(real.statuses['failed']);
  // 资源 column.
  expect(cellOf(DONE_ID, t.columns.resource).textContent?.trim()).toBe(names.resources['users']);
  expect(cellOf(FAILED_ID, t.columns.resource).textContent?.trim()).toBe('ledger');

  // Status tabs: every named status by its name, failed by its code, none by the page's copy.
  const tabs = tabNames();
  for (const name of Object.values(names.statuses)) expect(tabs).toContain(name);
  expect(tabs).toContain('failed');
  for (const copy of Object.values(real.statuses)) expect(tabs).not.toContain(copy);
  const failedTab = within(main())
    .queryAllByRole('tab')
    .find((tab) => (tab.textContent ?? '').trim() === 'failed');
  expect(failedTab).toBeDefined();
  await act(async () => {
    fireEvent.click(failedTab!);
  });
  await waitFor(() => expect(failedTab!.getAttribute('aria-selected')).toBe('true'));

  // 来源页面: ledger is offered and shown by its code once picked.
  const combo = within(main()).getByRole('combobox', { name: t.filters.source });
  await act(async () => {
    fireEvent.mouseDown(combo);
  });
  await waitFor(() => expect(shownOptions().length).toBeGreaterThan(0));
  const options = shownOptions().map((node) => (node.textContent ?? '').trim());
  expect(options).toContain('ledger');
  expect(options).toContain(names.resources['users']);
  expect(options).not.toContain('余额流水');
  const ledger = shownOptions().find((node) => (node.textContent ?? '').trim() === 'ledger');
  await act(async () => {
    fireEvent.click(ledger!);
  });
  await waitFor(() =>
    expect(
      combo
        .closest('.ant-select')
        ?.querySelector('.ant-select-selection-item')
        ?.textContent?.trim(),
    ).toBe('ledger'),
  );
});
