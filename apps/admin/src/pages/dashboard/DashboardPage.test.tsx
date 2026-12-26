import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { dashboardTexts as t } from '../../texts/dashboard.ts';
import { DashboardPage } from './DashboardPage.tsx';

// 后台体验 A-1 / A-4 / A-8, 后台界面标准 §5: the workbench orders its to-do cards and marks the ones
// with work, puts what stops payouts first, shows no permission codes or field names, and the
// 【刷新】 button shows a read under way.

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

function data(withdrawals: number, status: Record<string, unknown> = {}) {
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
      ...status,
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

/** The router's location, for the test to read. */
function Where() {
  const { pathname, search, state } = useLocation();
  return <output>{JSON.stringify({ to: `${pathname}${search}`, state: state as unknown })}</output>;
}

async function mounted() {
  render(
    <MemoryRouter>
      <DashboardPage access={ACCESS} clock={CLOCK} />
      <Where />
    </MemoryRouter>,
  );
  await screen.findByRole('heading', { name: TODO_HEADING });
}
const cards = () =>
  within(screen.getByRole('heading', { name: TODO_HEADING }).closest('section')!).getAllByRole(
    'link',
  );

it('[AC-ADMUX-A-1-UNIT#2] 有件的卡排前、数字用提醒色，0 件的排后、数字变灰，仍是完整可用的整卡链接', async () => {
  answers.push(reply(0));
  await mounted();
  const links = cards();
  expect(links.map((link) => link.getAttribute('aria-label'))).toEqual([
    '未关闭差错单 3，进入对账与差错',
    '待审找回 35，进入找回审核',
    '待审提现 0，进入提现审核',
    '待确认月结账单 0，进入月结账单',
  ]);
  const colors = links.map(
    (link) => link.querySelector<HTMLElement>('.ant-statistic-content')?.style.color,
  );
  expect(colors.slice(0, 2)).toEqual([
    'var(--color-status-warning-text)',
    'var(--color-status-warning-text)',
  ]);
  expect(new Set(colors.slice(2)).size).toBe(1);
  expect(colors[2]).not.toBe(colors[0]);
  for (const link of links.slice(2)) {
    expect(link.getAttribute('aria-disabled')).toBeNull();
    expect(link.querySelector('.ant-card-hoverable')).not.toBeNull();
    expect(link.querySelector<HTMLElement>('.ant-card')?.style.opacity ?? '').toBe('');
  }
});

it('[AC-ADMUX-A-4-UNIT#1] 页面不显示权限点代码和字段名，也没有自明说明', async () => {
  answers.push(reply(12));
  await mounted();
  const text = document.body.textContent ?? '';
  expect(text).not.toMatch(
    /withdraw\.review|order\.claim|settle\.bill|fund\.(?:recon|view)|settle\.auto|dashboard\.view|link_logs|paid_at|Grafana|权限点/,
  );
  expect(text).not.toMatch(/本页只|怎么用|点卡/);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('[AC-ADMUI-SH3-UNIT#1] 打款相关异常排在待办前，一行一条，按钮带着页签打开打款队列', async () => {
  answers.push(() =>
    Promise.resolve({
      data: data(12, {
        payout_queue_paused: true,
        payout_channel_paused: ['bank_card'],
        balance_w_expired: true,
      }),
    }),
  );
  await mounted();
  const alert = screen.getByRole('alert');
  for (const line of [
    '打款队列已暂停',
    '银行卡通道已暂停',
    '企业支付宝余额已过期，打款前须重新录入',
  ])
    expect(within(alert).getByText(line)).toBeTruthy();
  const todo = screen.getByRole('heading', { name: TODO_HEADING });
  expect(alert.compareDocumentPosition(todo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(within(alert).getByRole('button', { name: t.problems.open }));
  expect(document.querySelector('output')?.textContent).toBe(
    JSON.stringify({ to: '/withdrawals?tab=queue', state: { wholeAddress: true } }),
  );
});

it('[AC-ADMUI-SH3-UNIT#2] 处理页没建好的申诉卡不用提醒色，也不写「进入」；链接名不变', async () => {
  const { todo: items, ...rest } = data(12);
  const appeal = { key: 'appeal_pending', count: 2, route: '/risk/appeals' };
  answers.push(() => Promise.resolve({ data: { ...rest, todo: [...items, appeal] } }));
  await mounted();
  const card = screen.getByRole('link', { name: '待处理申诉 2，进入风控 · 申诉' });
  expect(card.textContent).toContain(todoTexts.unbuilt);
  expect(card.textContent).not.toContain('进入');
  expect(card.querySelector<HTMLElement>('.ant-statistic-content')?.style.color).not.toBe(
    'var(--color-status-warning-text)',
  );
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
