// @vitest-environment jsdom
import { Refine } from '@refinedev/core';
import { cleanup, configure, fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CONSOLE_CLOCK } from '../../../components/unknown-marker/index.ts';
import { createDataProvider } from '../../../providers/data/index.ts';
import { componentsTexts } from '../../../texts/components.ts';
import { ordersTexts } from '../../../texts/orders.ts';
import type { OrderDetail } from '../model.ts';
import { AssignDialog, ReasonSubDialog, type DialogProps } from './WriteDialogs.tsx';

configure({ asyncUtilTimeout: 10_000 });
vi.setConfig({ testTimeout: 30_000 });

const w = ordersTexts.writes;
const ask = componentsTexts.discard;

const ORDER = {
  order_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f6a01',
  sub_order_id: '260101000000000001',
  title: '测试商品',
  pay_amount_fen: 1000,
  est_commission_fen: 100,
  reason: null,
  reason_sub: null,
  flags: { locked: false },
  row_version: 1,
} as unknown as OrderDetail;

beforeEach(() => {
  vi.stubGlobal('matchMedia', (media: string) => ({
    media,
    matches: false,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mount(Dialog: (props: DialogProps) => ReactElement | null) {
  const close = vi.fn();
  const fetch = vi.fn<typeof globalThis.fetch>(() => new Promise(() => {}));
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
      <Dialog
        order={ORDER}
        clock={CONSOLE_CLOCK}
        suspended={false}
        onDone={() => {}}
        onClose={close}
      />
    </Refine>,
  );
  return { close, fetch };
}

const press = (name: string | RegExp): void => {
  fireEvent.click(screen.getByRole('button', { name }));
};

it('[AC-ADMUI-FIX-users-orders#7] 订单写操作：填了内容后 Esc 不关，【取消】和右上角先问，放弃才关', async () => {
  const { close, fetch } = mount(AssignDialog);
  fireEvent.change(screen.getByRole('textbox', { name: w.assign.reason }), {
    target: { value: '客服核实' },
  });
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape', code: 'Escape', keyCode: 27 });
  press(w.cancel);
  expect(await screen.findByText(ask.title)).toBeTruthy();
  press(ask.keep);
  press('Close');
  expect(close).not.toHaveBeenCalled();
  press(/^放\s*弃$/);
  expect(close).toHaveBeenCalledOnce();
  expect(fetch).not.toHaveBeenCalled();
});

it('[AC-ADMUI-FIX-users-orders#8] 原因细分预选的是当前值：没改时【取消】直接关闭', () => {
  const { close } = mount(ReasonSubDialog);
  press(w.cancel);
  expect(close).toHaveBeenCalledOnce();
  expect(screen.queryByText(ask.title)).toBeNull();
});

it('[AC-ADMUI-FIX-users-orders#9] 订单写操作发送中：【取消】不可用，也没有右上角关闭', () => {
  const { close, fetch } = mount(AssignDialog);
  fireEvent.change(screen.getByRole('textbox', { name: w.assign.user }), {
    target: { value: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f6a02' },
  });
  fireEvent.change(screen.getByRole('textbox', { name: w.assign.reason }), {
    target: { value: '客服核实归属有误' },
  });
  press(w.submit.assign);
  expect(fetch).toHaveBeenCalledOnce();
  const cancel = screen.getByRole<HTMLButtonElement>('button', { name: w.cancel });
  expect(cancel.disabled).toBe(true);
  expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
  expect(close).not.toHaveBeenCalled();
});
