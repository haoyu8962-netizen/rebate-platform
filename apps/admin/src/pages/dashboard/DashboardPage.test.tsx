import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { dashboardTexts as t } from '../../texts/dashboard.ts';
import { DashboardPage } from './DashboardPage.tsx';

// 后台体验 A-1 / A-4 / A-8: the workbench orders its to-do cards and marks the ones with work,
// shows no permission codes or field names, and the 【刷新】 button shows a read under way.

vi.setConfig({ testTimeout: 30_000 });

const answers: (() => Promise<unknown>)[] = [];
const custom = vi.fn(() => {
  const next = answers.shift();
  if (next === undefined) throw new Error('unexpected request');
  return next();
});
// The same getter on every render, as Refine's useDataProvider (a useCallback) gives.
const provider = vi.hoisted(() => ({ custom: undefined as unknown }));
vi.mock('@refinedev/core', () => {
  const getProvider = () => provider;
  return { useDataProvider: () => getProvider };
});
provider.custom = custom;

const ACCESS = {} as AccessControl;
const { todo: todoTexts } = t;
const TODO_HEADING = todoTexts.heading;
const CLOCK = { now: () => Date.parse('2026-10-12T01:00:00Z') };

function data(withdrawals: number) {
  return {
    todo: [
      { key: 'withdraw_review_pending', count: withdrawals, route: '/withdrawals?status=pending' },
      { key: 'claim_review_pending', count: 35, route: '/orders/claims?status=pending' },
      { key: 'settle_bill_pending', count: 0, route: '/settle-bills?status=pending' },
      { key: 'recon_diff_open', count: 3, route: '/recon?status=open' },
    ],
    yesterday: {
      date: '2026-10-11',
      links: 1780,
      orders: 268,
      est_rebate_fen: 123640,
      new_users: 96,
      as_of: '2026-10-11T22:00:00Z',
    },
    status: {
      payout_queue_paused: false,
      payout_channel_paused: [],
      settle_auto_enabled: true,
      balance_w_expired: null,
    },
  };
}
const reply = (withdrawals: number) => () => Promise.resolve({ data: data(withdrawals) });

beforeEach(() => {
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
});
afterEach(() => {
  cleanup();
  answers.length = 0;
  custom.mockClear();
  vi.unstubAllGlobals();
});

async function mounted() {
  render(
    <MemoryRouter>
      <DashboardPage access={ACCESS} clock={CLOCK} />
    </MemoryRouter>,
  );
  await screen.findByRole('heading', { name: TODO_HEADING });
}
const cards = () =>
  within(screen.getByRole('heading', { name: TODO_HEADING }).closest('section')!).getAllByRole(
    'link',
  );

it('[AC-ADMUX-A-1-UNIT#2] 有件的卡排前并带标记，0 件的排后、数字变灰，仍是完整可用的整卡链接', async () => {
  answers.push(reply(0));
  await mounted();
  const links = cards();
  expect(links.map((link) => link.getAttribute('aria-label'))).toEqual([
    '未关闭差错单 3，进入对账与差错',
    '待审找回 35，进入找回审核',
    '待审提现 0，进入提现审核',
    '待确认月结账单 0，进入月结账单',
  ]);
  const due = links.map((link) => link.querySelector('.dashboard-card-due') !== null);
  expect(due).toEqual([true, true, false, false]);
  for (const link of links.slice(2)) {
    expect(link.getAttribute('aria-disabled')).toBeNull();
    expect(link.querySelector('.ant-card-hoverable')).not.toBeNull();
    const value = link.querySelector<HTMLElement>('.ant-statistic-content');
    expect(value?.style.color).toBe('var(--color-text-secondary)');
    expect(link.querySelector<HTMLElement>('.ant-card')?.style.opacity ?? '').toBe('');
  }
  expect(links[0]!.querySelector<HTMLElement>('.ant-statistic-content')?.style.color).toBe(
    'var(--color-status-warning-text)',
  );
});

it('[AC-ADMUX-A-4-UNIT#1] 页面不显示权限点代码和字段名，页底说明仍在且是大白话', async () => {
  answers.push(reply(12));
  await mounted();
  const text = document.body.textContent ?? '';
  expect(text).not.toMatch(
    /withdraw\.review|order\.claim|settle\.bill|fund\.(?:recon|view)|settle\.auto|dashboard\.view|link_logs|paid_at|Grafana|权限点/,
  );
  const notice = screen.getByRole('alert');
  expect(notice.textContent).toContain(t.notice.title);
  expect(notice.textContent).toContain('本页只看不改');
});

it('[AC-ADMUX-A-8-UNIT#1] 点【刷新】后到返回前按钮转圈并标 aria-busy，名称仍是「刷新」；首次加载不转圈', async () => {
  answers.push(reply(12));
  await mounted();
  const button = screen.getByRole('button', { name: t.refresh });
  expect(button.getAttribute('aria-busy')).toBe('false');
  let answer: () => void = () => {};
  answers.push(
    () =>
      new Promise((resolve) => {
        answer = () => resolve({ data: data(20) });
      }),
  );
  fireEvent.click(button);
  expect(button.getAttribute('aria-busy')).toBe('true');
  expect(button.querySelector('.anticon-spin')).not.toBeNull();
  expect(screen.getByRole('button', { name: t.refresh })).toBe(button);
  // A second click while the read is under way sends nothing more.
  fireEvent.click(button);
  expect(custom).toHaveBeenCalledTimes(2);
  await act(async () => {
    answer();
    await Promise.resolve();
  });
  await screen.findByRole('link', { name: '待审提现 20，进入提现审核' });
  expect(button.getAttribute('aria-busy')).toBe('false');
  expect(button.querySelector('.anticon-spin')).toBeNull();
});

it('[AC-ADMUX-A-8-UNIT#2] 刷新失败也结束转圈（失败页照旧显示重试）', async () => {
  answers.push(reply(12));
  await mounted();
  const button = screen.getByRole('button', { name: t.refresh });
  answers.push(() => Promise.reject(new Error('network')));
  fireEvent.click(button);
  await screen.findByRole('button', { name: t.retry });
  expect(button.getAttribute('aria-busy')).toBe('false');
});
