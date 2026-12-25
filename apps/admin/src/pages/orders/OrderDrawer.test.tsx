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

function mount(onOpenFull?: (orderId: string) => void): void {
  // The read fails (no server here): the drawer shows its failure line, 【打开整页】 stays offered.
  const fetch: typeof globalThis.fetch = () => Promise.reject(new Error('offline'));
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
