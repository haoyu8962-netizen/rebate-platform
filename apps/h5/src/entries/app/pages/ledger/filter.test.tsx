import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../../../shared/api/app-api.ts';
import type { H5ApiClient } from '../../../../shared/api/index.ts';
import { createQueryClient, createQueryProvider } from '../../../../shared/query.ts';
import { ledgerText, ledgerTexts } from '../../../../texts/ledger.ts';
import { LedgerPage } from './ledger-page.tsx';
import { LEDGER_FILTERS, matchesFilter, type LedgerEntry } from './format.ts';

function entry(override: Partial<LedgerEntry> = {}): LedgerEntry {
  return {
    ledger_type: 'REBATE_CREDIT',
    sub_type: null,
    accounting_date: '2026-11-11',
    amount_fen: 500,
    balance_after_fen: 1200,
    masked: false,
    link_type: null,
    link_id: null,
    ...override,
  } as LedgerEntry;
}
afterEach(cleanup);

it('[AC-B4-08-LEDGER-UNIT#1] 不把无来源的扣回算入分享，隐藏账户关闭条目，活动奖励按明确类型归类', () => {
  const reversal = entry({ ledger_type: 'CLAWBACK', amount_fen: -245 });
  expect(matchesFilter(reversal, 'adjustment')).toBe(true);
  expect(matchesFilter(reversal, 'share')).toBe(false);
  expect(matchesFilter(reversal, 'referral')).toBe(false);
  expect(matchesFilter({ ...reversal, masked: true }, 'referral')).toBe(true);
  expect(matchesFilter(entry({ ledger_type: 'REWARD', sub_type: 'invite' }), 'referral')).toBe(
    true,
  );
  expect(matchesFilter(entry({ ledger_type: 'REWARD', sub_type: 'other' }), 'referral')).toBe(
    false,
  );
  const closed = entry({ ledger_type: 'ADMIN_ADJUST', sub_type: 'ACCOUNT_CLOSED' });
  expect(LEDGER_FILTERS.some((filter) => matchesFilter(closed, filter))).toBe(false);
});

it('[AC-B4-08-LEDGER-UNIT#2] 仅筛选已加载的记录，用户主动翻页后仍按原筛选展示，掩码流水无订单跳转', async () => {
  const user = userEvent.setup();
  const client = createQueryClient();
  const request = vi
    .fn()
    .mockResolvedValueOnce({
      items: [entry(), entry({ ledger_type: 'SHARE_CREDIT' })],
      next_cursor: 'more',
    })
    .mockResolvedValueOnce({
      items: [
        entry({
          ledger_type: 'REFERRAL_CREDIT',
          masked: true,
          accounting_date: '2026-10-08',
          link_type: 'order',
          link_id: 'private-id',
        }),
      ],
      next_cursor: null,
    });
  const view = render(
    createQueryProvider(
      <ApiProvider api={{ request } as unknown as H5ApiClient}>
        <LedgerPage />
      </ApiProvider>,
      client,
    ),
  );
  const choose = (name: string) => user.click(screen.getByRole('button', { name }));
  const self = ledgerText('ledger_type.REBATE_CREDIT.name');
  const share = ledgerText('ledger_type.SHARE_CREDIT.name');
  await screen.findByText(self);
  await choose(ledgerTexts.filters.share);
  expect(screen.queryByText(self)).toBeNull();
  expect(screen.getByText(share)).toBeTruthy();
  await choose(ledgerTexts.filters.referral);
  expect(screen.getByText(ledgerTexts.noLoadedMatches)).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(1);
  await choose(ledgerTexts.loadEarlier);
  await screen.findByText(ledgerTexts.referralHint, { exact: false });
  expect(request).toHaveBeenLastCalledWith('GET', '/v1/wallet/ledger', {
    params: { query: { limit: 20, cursor: 'more' } },
  });
  expect(screen.queryByText(share)).toBeNull();
  expect(view.container.textContent).not.toContain('private-id');
  expect(screen.queryByRole('button', { name: new RegExp(ledgerTexts.referralHint) })).toBeNull();
  await choose(ledgerTexts.filters.all);
  expect(screen.getByText(share)).toBeTruthy();
  expect(screen.getByText(self)).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(2);
  view.unmount();
  client.clear();
});
