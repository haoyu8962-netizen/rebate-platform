// @vitest-environment jsdom
// A refund with an unknown outcome is locked on what was sent; input that can still be submitted is
// not dropped without asking.
import { Refine } from '@refinedev/core';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDataProvider } from '../../providers/data/index.ts';
import { componentsTexts } from '../../texts/components.ts';
import { payOrdersTexts } from '../../texts/pay-orders.ts';
import { useRefund, type RefundTarget } from './useRefund.tsx';

// antd Modal 在 jsdom 下注入样式后 getComputedStyle 变慢，整条流程可能超过默认 5 秒。
vi.setConfig({ testTimeout: 30_000 });

const t = payOrdersTexts.refund;
const URL_PATH = '/admin/v1/pay-orders/test-order/refunds';
const TARGET: RefundTarget = {
  url: URL_PATH,
  targetType: 'pay_order',
  targetId: 'test-order',
  label: 'test-order',
  refundable: 2000n,
  refundableNote: 'test note',
  unconfirmed: { unknown: 'test unknown', changed: 'test changed', earlier: 'test earlier' },
};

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
  vi.unstubAllGlobals();
});

function Page({ onCancelled }: { readonly onCancelled: () => void }): ReactElement {
  const refund = useRefund({
    onAccepted: () => {},
    onConflict: () => {},
    onMissing: () => {},
    onCancelled,
  });
  return (
    <>
      <button type="button" onClick={() => refund.start(TARGET)}>
        open
      </button>
      {refund.modal}
    </>
  );
}

async function openFilled(answer: () => Response) {
  const sent: { readonly key: string | null; readonly body: unknown }[] = [];
  const onCancelled = vi.fn();
  render(
    <Refine
      dataProvider={createDataProvider({
        baseUrl: 'https://admin.example.test',
        fetch: (_input, init) => {
          sent.push({ key: new Headers(init?.headers).get('Idempotency-Key'), body: init?.body });
          return Promise.resolve(answer());
        },
        getToken: () => 'test-admin-token',
        onError: () => {},
      })}
      options={{ disableTelemetry: true }}
    >
      <Page onCancelled={onCancelled} />
    </Refine>,
  );
  await click(screen.getByText('open'));
  await act(async () => {
    fireEvent.change(amount(), { target: { value: '12.34' } });
    fireEvent.change(note(), { target: { value: 'test note text' } });
    fireEvent.mouseDown(reason());
  });
  await click(document.querySelector<HTMLElement>('.ant-select-item-option')!);
  return { sent, onCancelled };
}

const dialog = (): HTMLElement => screen.getByRole('dialog');
const amount = () => within(dialog()).getByLabelText<HTMLInputElement>(t.amount);
const note = () => within(dialog()).getByLabelText<HTMLTextAreaElement>(t.noteLabel);
const reason = () => within(dialog()).getByRole<HTMLInputElement>('combobox');
const button = (name: string): HTMLElement =>
  Array.from(document.querySelectorAll<HTMLElement>('button')).find(
    (node) => node.textContent?.replace(/\s/g, '') === name,
  )!;

async function click(element: HTMLElement): Promise<void> {
  await act(async () => {
    fireEvent.click(element);
  });
}

it('[AC-ADMUI-FIX-money-books#1] 退款结果未知后金额、原因、备注锁定；原样再提交同键同体，【取消】直接关闭', async () => {
  const { sent, onCancelled } = await openFilled(() => new Response('test', { status: 502 }));
  await click(button(t.submit));
  await waitFor(() => expect(screen.getByText('test unknown')).toBeTruthy());
  for (const field of [amount(), note(), reason()]) expect(field.disabled).toBe(true);
  expect(amount().value).toBe('12.34');

  await click(button(t.submit));
  await waitFor(() => expect(sent).toHaveLength(2));
  await waitFor(() => expect(button(t.cancel).hasAttribute('disabled')).toBe(false));
  expect(sent[1]).toEqual(sent[0]);
  expect(sent[0]!.key).toBeTruthy();
  expect(amount().disabled).toBe(true);

  await click(button(t.cancel));
  expect(onCancelled).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(componentsTexts.discard.title)).toBeNull();
});

it('[AC-ADMUI-FIX-money-books#2] 提交前【取消】先问；被明确拒绝后内容仍可改，Esc 不关、【取消】直接关闭', async () => {
  const refused = () =>
    Response.json(
      { code: 20001, msg: 'test', data: { fields: ['reason_code'] }, trace_id: 'test-trace' },
      { status: 400 },
    );
  const { onCancelled } = await openFilled(refused);
  await click(button(t.cancel));
  expect(screen.getByText(componentsTexts.discard.title)).toBeTruthy();
  await click(button(componentsTexts.discard.keep));
  expect(onCancelled).not.toHaveBeenCalled();

  await click(button(t.submit));
  await waitFor(() => expect(screen.getByText(t.failed)).toBeTruthy());
  for (const field of [amount(), note(), reason()]) expect(field.disabled).toBe(false);

  fireEvent.keyDown(dialog(), { key: 'Escape', code: 'Escape', keyCode: 27 });
  expect(onCancelled).not.toHaveBeenCalled();
  await click(button(t.cancel));
  expect(onCancelled).toHaveBeenCalledTimes(1);
});
