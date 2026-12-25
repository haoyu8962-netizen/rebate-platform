import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AdminsPage } from './index.ts';

const getList = vi.hoisted(() => vi.fn());
vi.mock('@refinedev/core', () => {
  const getProvider = () => ({ getList });
  return { useDataProvider: () => getProvider };
});

const account = (over: Record<string, unknown>) => ({
  admin_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5b01',
  username: 'finance-jia',
  is_super: false,
  status: 'active',
  totp_bound: true,
  verify_phone_masked: '138****5678',
  locked_until: null,
  permissions: ['fund.recon', 'pii.reveal_phone'],
  created_at: '2026-10-05T10:00:00+08:00',
  ...over,
});

beforeEach(() => {
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: false,
    media,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});
afterEach(() => {
  cleanup();
  getList.mockReset();
  vi.unstubAllGlobals();
});

it('[AC-ADMUI-SH6-UNIT#2] 点「N 项」在抽屉里列出该账号的权限点和对应菜单，不再请求；超管和 0 项不可点', async () => {
  getList.mockResolvedValue({
    data: [
      account({}),
      account({ admin_id: '2', username: 'owner', is_super: true, permissions: [] }),
      account({ admin_id: '3', username: 'new-one', permissions: [] }),
    ],
    total: 3,
  });
  render(<AdminsPage />);
  const button = await screen.findByRole('button', { name: '查看 finance-jia 的 2 项权限' });
  expect(button.textContent).toBe('2 项');
  expect(within(screen.getByRole('table')).getAllByRole('button')).toEqual([button]);
  fireEvent.click(button);
  const drawer = await screen.findByRole('dialog', { name: 'finance-jia 的权限点' });
  const rows = within(drawer).getAllByRole('row').slice(1);
  expect(
    rows.map((row) =>
      within(row)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ),
  ).toEqual([
    ['fund.recon', '对账与差错'],
    ['pii.reveal_phone', '—'],
  ]);
  expect(getList).toHaveBeenCalledTimes(1);
});
