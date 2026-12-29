import { Refine } from '@refinedev/core';
import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDataProvider } from '../../providers/data/index.ts';
import { ordersTexts } from '../../texts/orders.ts';
import { OrderDrawer } from './OrderDrawer.tsx';

configure({ asyncUtilTimeout: 10_000 });

const OID = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f6a01';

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
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// The read fails (no server here): the drawer shows its failure line, 【打开整页】 stays offered.
const offline: typeof globalThis.fetch = () => Promise.reject(new Error('offline'));

function mount(onOpenFull?: (orderId: string) => void, fetch = offline): void {
  render(
    <Refine
      dataProvider={createDataProvider({
        baseUrl: 'https://admin.example.test',
        fetch,
        getToken: () => 'admin-token',
        onError: () => {},
      })}
      options={{ disableTelemetry: true }}
    >
      <OrderDrawer orderId={OID} onClose={() => {}} onOpenFull={onOpenFull} />
    </Refine>,
  );
}

it('[AC-ADMUX-B-6-UNIT#1] 抽屉里的【打开整页】打开这笔订单的整页详情', async () => {
  const openFull = vi.fn<(orderId: string) => void>();
  mount(openFull);
  const dialog = await screen.findByRole('dialog');
  await waitFor(() => expect(dialog.textContent).toContain(ordersTexts.detail.loadFailedTitle));
  fireEvent.click(within(dialog).getByRole('button', { name: ordersTexts.drawer.fullPage }));
  expect(openFull).toHaveBeenCalledExactlyOnceWith(OID);
});

it('[AC-ADMUX-B-6-UNIT#2] 没给去整页的入口时抽屉不显示【打开整页】', async () => {
  mount();
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).queryByRole('button', { name: ordersTexts.drawer.fullPage })).toBeNull();
});

it('B1-08zzp: 没有店铺名时显示店铺 ID；没有原因的无返利订单写出用户侧显示', async () => {
  const order = {
    order_id: OID,
    sub_order_id: 'SUB-1',
    parent_order_id: null,
    platform: 'pdd',
    title: null,
    image_url: null,
    shop_id: '778899',
    raw_item_id: 'item-1',
    product_key: null,
    quantity: 1,
    refunded_quantity: null,
    reason: null,
    user: null,
    pay_amount_fen: 1000,
    est_commission_fen: 0,
    settle_commission_fen: null,
    platform_status: 'PAID',
    rebate_status: 'ESTIMATED',
    display_status: 'NO_REBATE',
    hold_reason: null,
    flags: { hold: false, locked: false, rights_pending: false },
    paid_at: '2026-12-29T01:00:00.000Z',
    row_version: 0,
    commission_split: null,
    status_history: [],
    link_logs: [],
  };
  mount(undefined, () =>
    Promise.resolve(
      new Response(JSON.stringify({ code: 0, msg: '', trace_id: OID, data: order }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    ),
  );
  const dialog = await screen.findByRole('dialog');
  await waitFor(() => expect(dialog.textContent).toContain('778899'));
  expect(dialog.textContent).toContain(ordersTexts.detail.status.displayStatus);
  expect(dialog.textContent).toContain('NO_REBATE');
});
