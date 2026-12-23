import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../../../shared/api/app-api.ts';
import type { H5ApiClient } from '../../../../shared/api/index.ts';
import { createQueryClient, createQueryProvider } from '../../../../shared/query.ts';
import { ledgerText } from '../../../../texts/ledger.ts';
import { MISSING, toRow, type LedgerEntry } from './format.ts';
import { LedgerPage } from './ledger-page.tsx';

// 金额取不到（design/specs/app-ledger.md「金额取不到」行、BR-TEXT-10「金额缺失」）。契约里这些字段必有，
// 这里故意去掉，看页面怎么兜。
function entry(override: Record<string, unknown> = {}): LedgerEntry {
  return {
    ledger_type: 'REBATE_CREDIT',
    sub_type: null,
    accounting_date: '2026-11-11',
    amount_fen: 500,
    balance_after_fen: 1200,
    masked: false,
    link_type: null,
    link_id: null,
    fee_fen: null,
    tax_fen: null,
    ...override,
  } as unknown as LedgerEntry;
}
const paid = (override: Record<string, unknown> = {}): LedgerEntry =>
  entry({
    ledger_type: 'WITHDRAW_PAID',
    amount_fen: 9876,
    balance_after_fen: null,
    tax_fen: 101,
    fee_fen: 23,
    ...override,
  });
const GONE = { amount_fen: undefined, balance_after_fen: undefined };

const FAILED = ledgerText('state.load_failed.title');
const RETRY = ledgerText('state.retry');
const LOADING = ledgerText('state.loading');
const SELF = ledgerText('ledger_type.REBATE_CREDIT.name');
const SHARE = ledgerText('ledger_type.SHARE_CREDIT.name');

const clients: ReturnType<typeof createQueryClient>[] = [];
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
});

function mount(request: ReturnType<typeof vi.fn>) {
  const client = createQueryClient();
  clients.push(client);
  return render(
    createQueryProvider(
      <ApiProvider api={{ request } as unknown as H5ApiClient}>
        <LedgerPage />
      </ApiProvider>,
      client,
    ),
  );
}
const page = (items: LedgerEntry[], next_cursor: string | null = null) => ({ items, next_cursor });

it('each missing amount is shown on its own as a dash, never as ¥0 or derived', () => {
  const noBalance = toRow(entry({ balance_after_fen: undefined }), '2026');
  expect(noBalance.amount).toBe('+¥5');
  expect(noBalance.balance).toContain(MISSING);
  expect(noBalance.failed).toBe(false);

  const noAmount = toRow(entry({ amount_fen: null }), '2026');
  expect(noAmount.amount).toBe(MISSING);
  expect(noAmount.balance).toContain('¥12');
  expect(noAmount.accent).toBe(false);
  expect(noAmount.failed).toBe(false);

  const noTax = toRow(paid({ amount_fen: undefined, tax_fen: undefined }), '2026');
  expect(noTax.amount).toBe(MISSING);
  expect(noTax.details?.map((item) => item.amount)).toEqual([MISSING, '¥0.23']);
  expect(noTax.failed).toBe(false);
});

it('zero amounts are values, not missing ones', () => {
  const row = toRow(paid({ amount_fen: 0, tax_fen: 0, fee_fen: 0 }), '2026');
  expect(row.amount).toBe('¥0');
  expect(row.details?.map((item) => item.amount)).toEqual(['¥0', '¥0']);
  expect(row.failed).toBe(false);
});

it('a row has failed only when none of its own amounts could be read', () => {
  expect(toRow(entry(GONE), '2026').failed).toBe(true);
  expect(toRow(entry({ amount_fen: 'x', balance_after_fen: 1.5 }), '2026').failed).toBe(true);
  // 提现到账本来就没有变动后余额：不算缺。
  expect(toRow(paid({ amount_fen: undefined, tax_fen: undefined }), '2026').failed).toBe(false);
  const all = { amount_fen: undefined, tax_fen: undefined, fee_fen: undefined };
  expect(toRow(paid(all), '2026').failed).toBe(true);
});

it('提现到账 keeps tax and fee in the row itself, and a dash is read as 暂时取不到', async () => {
  const view = mount(vi.fn().mockResolvedValue(page([paid({ tax_fen: undefined })])));
  const row = (await screen.findByText('¥98.76')).closest('li')!;
  expect(row.textContent).toContain('手续费 ¥0.23');
  expect(view.container.querySelector('dl')).toBeNull();
  expect(within(row).getByText(MISSING).getAttribute('aria-hidden')).toBe('true');
  expect(within(row).getByText(ledgerText('state.value_missing.a11y'))).toBeTruthy();
});

it('a row without any amount keeps its name and date; retry reads only its page with its cursor', async () => {
  const user = userEvent.setup();
  let answer: (value: unknown) => void = () => undefined;
  const request = vi
    .fn()
    .mockResolvedValueOnce(page([entry({ ledger_type: 'SHARE_CREDIT' })], 'second'))
    .mockResolvedValueOnce(page([entry(GONE)]))
    .mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
  // 没有 IntersectionObserver 时由【加载更早的流水】翻页。
  vi.stubGlobal('IntersectionObserver', undefined);
  mount(request);
  await screen.findByText(SHARE);
  await user.click(screen.getByRole('button', { name: '加载更早的流水' }));
  await screen.findByText(FAILED);
  expect(screen.getByText(SELF).closest('li')!.textContent).toContain('11-11');

  await user.click(screen.getByRole('button', { name: RETRY }));
  const waiting = screen.getByRole('button', { name: LOADING }) as HTMLButtonElement;
  expect(waiting.disabled).toBe(true);
  await user.click(waiting);
  expect(request).toHaveBeenCalledTimes(3);
  expect(request).toHaveBeenLastCalledWith('GET', '/v1/wallet/ledger', {
    params: { query: { limit: 20, cursor: 'second' } },
  });

  answer(page([entry({ amount_fen: 601 })]));
  await screen.findByText('+¥6.01');
  expect(screen.queryByText(FAILED)).toBeNull();
  expect(screen.getByText(SHARE)).toBeTruthy();
});

it('a failed retry leaves the row failed and can be tried again', async () => {
  const user = userEvent.setup();
  const request = vi
    .fn()
    .mockResolvedValueOnce(page([entry(GONE)]))
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(page([entry({ amount_fen: 601 })]));
  mount(request);
  await user.click(await screen.findByRole('button', { name: RETRY }));
  await waitFor(() =>
    expect((screen.getByRole('button', { name: RETRY }) as HTMLButtonElement).disabled).toBe(false),
  );
  expect(screen.getByText(FAILED)).toBeTruthy();
  await user.click(screen.getByRole('button', { name: RETRY }));
  await screen.findByText('+¥6.01');
  expect(request).toHaveBeenCalledTimes(3);
});

it('when the retried page ends at another cursor, the later pages are dropped instead of leaving a gap', async () => {
  const user = userEvent.setup();
  vi.stubGlobal('IntersectionObserver', undefined);
  const request = vi
    .fn()
    .mockResolvedValueOnce(page([entry(GONE)], 'old'))
    .mockResolvedValueOnce(page([entry({ ledger_type: 'SHARE_CREDIT' })]))
    .mockResolvedValueOnce(page([entry({ amount_fen: 601 })], 'new'))
    .mockResolvedValueOnce(page([entry({ ledger_type: 'SHARE_CREDIT', amount_fen: 700 })]));
  mount(request);
  await screen.findByText(FAILED);
  await user.click(screen.getByRole('button', { name: '加载更早的流水' }));
  await screen.findByText(SHARE);
  await user.click(screen.getByRole('button', { name: RETRY }));
  await screen.findByText('+¥6.01');
  expect(screen.queryByText(SHARE)).toBeNull();
  await user.click(screen.getByRole('button', { name: '加载更早的流水' }));
  await screen.findByText('+¥7');
  expect(request).toHaveBeenLastCalledWith('GET', '/v1/wallet/ledger', {
    params: { query: { limit: 20, cursor: 'new' } },
  });
});

it('pulling to refresh during a retry waits for it, then refreshes the first page once', async () => {
  const user = userEvent.setup();
  let answer: (value: unknown) => void = () => undefined;
  const request = vi
    .fn()
    .mockResolvedValueOnce(page([entry(GONE)]))
    .mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
    .mockResolvedValueOnce(page([entry({ amount_fen: 700 })]));
  mount(request);
  await user.click(await screen.findByRole('button', { name: RETRY }));
  const main = screen.getByRole('main');
  fireEvent.touchStart(main, { touches: [{ clientY: 0 }] });
  fireEvent.touchMove(main, { touches: [{ clientY: 120 }] });
  fireEvent.touchEnd(main);
  expect(request).toHaveBeenCalledTimes(2);
  answer(page([entry({ amount_fen: 601 })]));
  await screen.findByText('+¥7');
  expect(request).toHaveBeenCalledTimes(3);
});

it('after a successful retry the focus moves to the row instead of getting lost', async () => {
  const user = userEvent.setup();
  const request = vi
    .fn()
    .mockResolvedValueOnce(page([entry(GONE)]))
    .mockResolvedValueOnce(page([entry({ amount_fen: 601 })]));
  mount(request);
  await user.click(await screen.findByRole('button', { name: RETRY }));
  const row = (await screen.findByText('+¥6.01')).closest('li');
  await waitFor(() => expect(document.activeElement).toBe(row));
});

it('the focus goes to the row whose retry was pressed, not to another row of the same page', async () => {
  const user = userEvent.setup();
  const share = entry({ ledger_type: 'SHARE_CREDIT' });
  const request = vi
    .fn()
    .mockResolvedValueOnce(page([share, entry(GONE), share]))
    .mockResolvedValueOnce(page([share, entry({ amount_fen: 601 }), share]));
  const view = mount(request);
  const button = await screen.findByRole('button', { name: RETRY });
  // 取回成功的全过程里不得闪出「加载失败」的播报。
  let announced = false;
  const watch = new MutationObserver(() => {
    announced ||= view.container.querySelector('[role="alert"]') !== null;
  });
  watch.observe(view.container, { attributes: true, childList: true, subtree: true });
  await user.click(button);
  const row = (await screen.findByText('+¥6.01')).closest('li');
  await waitFor(() => expect(document.activeElement).toBe(row));
  watch.disconnect();
  expect(announced).toBe(false);
});

it('while one page is read again, the retry of a row on another page waits', async () => {
  const user = userEvent.setup();
  vi.stubGlobal('IntersectionObserver', undefined);
  let answer: (value: unknown) => void = () => undefined;
  const request = vi
    .fn()
    .mockResolvedValueOnce(page([entry(GONE)], 'second'))
    .mockResolvedValueOnce(page([entry(GONE)]))
    .mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
  mount(request);
  await user.click(await screen.findByRole('button', { name: '加载更早的流水' }));
  await waitFor(() => expect(screen.getAllByRole('button', { name: RETRY })).toHaveLength(2));
  await user.click(screen.getAllByRole('button', { name: RETRY })[1]!);
  const other = screen.getByRole('button', { name: RETRY }) as HTMLButtonElement;
  expect(other.disabled).toBe(true);
  expect(screen.getByRole('button', { name: LOADING })).toBeTruthy();
  answer(page([entry({ amount_fen: 601 })]));
  await screen.findByText('+¥6.01');
  await waitFor(() =>
    expect((screen.getByRole('button', { name: RETRY }) as HTMLButtonElement).disabled).toBe(false),
  );
});

it('a failed row is announced only after its retry did not help', async () => {
  const user = userEvent.setup();
  const request = vi
    .fn()
    .mockResolvedValueOnce(page([entry(GONE), entry(GONE)]))
    .mockRejectedValue(new Error('offline'));
  mount(request);
  await waitFor(() => expect(screen.getAllByText(FAILED)).toHaveLength(2));
  expect(screen.queryByRole('alert')).toBeNull();
  await user.click(screen.getAllByRole('button', { name: RETRY })[0]!);
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain(FAILED);
  expect(request).toHaveBeenCalledTimes(2);

  // 再点同页另一行也失败：只播报这一行，先前那行不重复播报。
  await user.click(screen.getAllByRole('button', { name: RETRY })[1]!);
  await waitFor(() => expect(screen.getAllByRole('button', { name: RETRY })).toHaveLength(2));
  expect(request).toHaveBeenCalledTimes(3);
  expect(screen.getByRole('alert').closest('li')).toBe(screen.getAllByText(SELF)[1]!.closest('li'));
});

it('the retry under a failed next page waits too while a page is read again', async () => {
  const user = userEvent.setup();
  vi.stubGlobal('IntersectionObserver', undefined);
  const request = vi
    .fn()
    .mockResolvedValueOnce(page([entry(GONE)], 'second'))
    .mockRejectedValueOnce(new Error('offline'))
    .mockImplementationOnce(() => new Promise(() => undefined));
  mount(request);
  await user.click(await screen.findByRole('button', { name: '加载更早的流水' }));
  await waitFor(() => expect(screen.getAllByRole('button', { name: RETRY })).toHaveLength(2));
  await user.click(screen.getAllByRole('button', { name: RETRY })[0]!);
  expect(request).toHaveBeenCalledTimes(3);
  expect((screen.getByRole('button', { name: RETRY }) as HTMLButtonElement).disabled).toBe(true);
});

it('[AC-B4-08-LEDGER-UNIT#7] 重取首页插入新流水后，焦点和失败播报都不落到新行', async () => {
  const user = userEvent.setup();
  const original = { link_type: 'order', link_id: 'original' };
  const request = vi
    .fn()
    .mockResolvedValueOnce(page([entry({ ...original, ...GONE })]))
    .mockResolvedValueOnce(
      page([
        entry({ ...GONE, link_type: 'order', link_id: 'new' }),
        entry({ ...original, amount_fen: 601 }),
      ]),
    );
  mount(request);
  await user.click(await screen.findByRole('button', { name: RETRY }));
  const restored = (await screen.findByText('+¥6.01')).closest('li');
  const added = screen.getByText(FAILED).closest('li')!;
  expect(added.contains(document.activeElement)).toBe(false);
  expect(screen.queryByRole('alert')).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(restored));
});

it('[AC-B4-08-LEDGER-UNIT#9] 行内重取期间保留并禁用加载更早的流水按钮', async () => {
  vi.stubGlobal('IntersectionObserver', undefined);
  let answer: (value: unknown) => void = () => undefined;
  const request = vi
    .fn()
    .mockResolvedValueOnce(page([entry(GONE)], 'second'))
    .mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
  mount(request);
  const more = (await screen.findByRole('button', { name: '加载更早的流水' })) as HTMLButtonElement;
  await userEvent.click(screen.getByRole('button', { name: RETRY }));
  expect(screen.getByRole('button', { name: LOADING })).toBeTruthy();
  expect(screen.getByRole('button', { name: '加载更早的流水' })).toBe(more);
  expect(more.disabled).toBe(true);
  answer(page([entry()], 'second'));
  await screen.findByText('+¥5');
  expect(more.disabled).toBe(false);
});

it('[AC-B4-08-LEDGER-UNIT#10] 重取后游标改变，原位置的失败行不接收焦点或播报', async () => {
  vi.stubGlobal('IntersectionObserver', undefined);
  const request = vi
    .fn()
    .mockResolvedValueOnce(page([entry(GONE)], 'old'))
    .mockResolvedValueOnce(page([entry(GONE), entry({ ledger_type: 'SHARE_CREDIT' })], 'new'));
  mount(request);
  await userEvent.click(await screen.findByRole('button', { name: RETRY }));
  await screen.findByText(SHARE);
  expect(document.activeElement).toBe(document.body);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('[AC-B4-08-LEDGER-UNIT#11] 重取后有多条无法区分的流水时不猜测焦点和播报对象', async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(page([entry(GONE)]))
    .mockResolvedValueOnce(page([entry(GONE), entry(GONE)]));
  mount(request);
  await userEvent.click(await screen.findByRole('button', { name: RETRY }));
  await waitFor(() => expect(screen.getAllByText(FAILED)).toHaveLength(2));
  expect(document.activeElement).toBe(document.body);
  expect(screen.queryByRole('alert')).toBeNull();
});
