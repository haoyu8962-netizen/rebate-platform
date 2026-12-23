import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../../../shared/api/app-api.ts';
import type { H5ApiClient } from '../../../../shared/api/index.ts';
import { createQueryClient, createQueryProvider } from '../../../../shared/query.ts';
import { ledgerText, ledgerTexts } from '../../../../texts/ledger.ts';
import { LedgerPage } from './ledger-page.tsx';

const { navigate, hasMethod } = vi.hoisted(() => ({
  navigate: vi.fn(),
  hasMethod: vi.fn((method: string) => (method === 'nav.open' ? method : null)),
}));
vi.mock('@couli/bridge-sdk', async (original) => ({
  ...(await original<typeof import('@couli/bridge-sdk')>()),
  has: hasMethod,
  call: navigate,
}));

const client = createQueryClient();
afterEach(() => {
  cleanup();
  client.clear();
  navigate.mockReset();
  hasMethod.mockReset();
});

function mount(items: unknown[]) {
  const request = vi.fn().mockResolvedValue({ items, next_cursor: null });
  render(
    createQueryProvider(
      <ApiProvider api={{ request } as unknown as H5ApiClient}>
        <LedgerPage />
      </ApiProvider>,
      client,
    ),
  );
}

it('[AC-B4-08-LEDGER-UNIT#3] 空态保留两句说明，点击去首页逛逛经桥打开首页，失败后可再点', async () => {
  const user = userEvent.setup();
  navigate.mockResolvedValueOnce({ opened: false }).mockResolvedValueOnce({ opened: true });
  mount([]);
  const home = await screen.findByRole('button', { name: ledgerText('favorites.go_home') });
  expect(screen.getByText(ledgerText('ledger.empty'))).toBeTruthy();
  expect(screen.getByText(ledgerText('ledger.empty.hint'))).toBeTruthy();
  expect(navigate).not.toHaveBeenCalled();
  await user.click(home);
  expect(navigate).toHaveBeenCalledExactlyOnceWith('nav.open', { route: 'Home' });
  expect((await screen.findByRole('alert')).textContent).toBe(ledgerTexts.homeFailed);
  await user.click(home);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(navigate).toHaveBeenCalledTimes(2);
});

it('[AC-B4-08-LEDGER-UNIT#4] 不可点的流水留出和可点行等宽的箭头位，不新增按钮或读屏内容', async () => {
  const item = {
    ledger_type: 'REBATE_CREDIT',
    sub_type: null,
    amount_fen: 100,
    accounting_date: '2026-10-01',
    balance_after_fen: 500,
    masked: false,
    link_type: 'order',
    link_id: 'o1',
  };
  mount([item, { ...item, amount_fen: 200, masked: true }]);
  const linked = await screen.findByRole('button', { name: /\+¥1/ });
  const plain = screen.getByRole('listitem', { name: /\+¥2/ });
  expect(within(plain).queryByRole('button')).toBeNull();
  const spacer = plain.querySelector('[aria-hidden="true"]')!;
  expect(spacer.textContent).toBe('');
  expect(spacer.classList.contains('flex-none')).toBe(true);
  expect(spacer.classList.contains('size-4')).toBe(true);
  expect(linked.querySelector('svg')?.classList.contains('size-4')).toBe(true);
  expect(spacer.parentElement?.classList.contains('gap-couli-2')).toBe(true);
});

it('[AC-B4-08-LEDGER-UNIT#5] 提现明细紧跟名称，日期在明细之后，整行仍能打开对应提现', async () => {
  navigate.mockResolvedValueOnce({ opened: true });
  mount([
    {
      ledger_type: 'WITHDRAW_PAID',
      sub_type: null,
      amount_fen: 9876,
      tax_fen: 101,
      fee_fen: 23,
      accounting_date: '2026-10-01',
      balance_after_fen: null,
      masked: false,
      link_type: 'withdrawal',
      link_id: 'w1',
    },
  ]);
  const title = await screen.findByText(ledgerText('ledger_type.WITHDRAW_PAID.name'));
  const details = title.nextElementSibling;
  expect(details?.textContent).toBe('代扣个税 ¥1.01 · 手续费 ¥0.23');
  expect(details?.nextElementSibling?.textContent).toMatch(/10-01$/);
  await userEvent.click(screen.getByRole('button', { name: /¥98\.76/ }));
  expect(navigate).toHaveBeenCalledExactlyOnceWith('nav.open', {
    route: 'WithdrawRecords',
    params: { withdrawal_id: 'w1' },
  });
});

it('[AC-B4-08-LEDGER-UNIT#8] 桥不支持打开首页时空态只保留两句说明', async () => {
  hasMethod.mockReturnValue(null);
  mount([]);
  expect(await screen.findByText(ledgerText('ledger.empty'))).toBeTruthy();
  expect(screen.getByText(ledgerText('ledger.empty.hint'))).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(navigate).not.toHaveBeenCalled();
});

it('[AC-B4-08-LEDGER-UNIT#12] 打开首页抛错后提示失败，仍可再点', async () => {
  navigate
    .mockImplementationOnce(() => {
      throw new Error('桥不可用');
    })
    .mockResolvedValueOnce({ opened: true });
  mount([]);
  const home = await screen.findByRole('button', { name: ledgerText('favorites.go_home') });
  await userEvent.click(home);
  expect((await screen.findByRole('alert')).textContent).toBe(ledgerTexts.homeFailed);
  await userEvent.click(home);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(navigate).toHaveBeenCalledTimes(2);
});
