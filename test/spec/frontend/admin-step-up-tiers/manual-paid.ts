import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expect } from 'vitest';
import type { Payload, Server as BatchServer } from '../admin-withdrawal-manual-paid/helpers.ts';
import type { Server } from '../admin-withdrawals/fixtures.ts';

const MANUAL = '/admin/v1/withdrawals/batch-manual-paid';
const VERIFY = '/admin/v1/auth/step-up';
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const SHORT = { timeout: 1500 };

function directWrites(server: Server, count: number) {
  expect(server.log.filter((request) => request.path.startsWith(VERIFY))).toEqual([]);
  const sent = server.requests('POST', MANUAL);
  expect(sent).toHaveLength(count);
  for (const request of sent) {
    expect(request.method).toBe('POST');
    expect(request.path).toBe(MANUAL);
    expect(request.query).toEqual({});
    expect(request.headers.get('Authorization')).toBe('Bearer example-admin-token');
    expect(request.headers.has('X-Step-Up-Token')).toBe(false);
    expect(request.headers.get('Idempotency-Key')).toEqual(expect.stringMatching(/^\S+$/));
  }
  return sent;
}

// 列表和详情各自的原夹具会注入不同的页面时钟。这里只读共同的请求记录，不引入另一页的装配。
async function send(server: Server, modal: HTMLElement, name: RegExp, twice: boolean) {
  const before = server.requests('POST', MANUAL).length;
  const buttons = within(modal).queryAllByRole('button', { name });
  expect(buttons).toHaveLength(1);
  const button = buttons[0]!;
  expect(button.hasAttribute('disabled')).toBe(false);
  expect(button.getAttribute('aria-disabled')).not.toBe('true');
  await act(async () => {
    fireEvent.click(button);
    if (twice) fireEvent.click(button);
  });
  expect(screen.queryAllByRole('dialog').length, '只保留录入框').toBe(1);
  await waitFor(() => expect(server.requests('POST', MANUAL)).toHaveLength(before + 1), SHORT);
  expect(screen.queryAllByRole('dialog').length).toBe(1);
  expect(screen.queryAllByRole('alertdialog')).toEqual([]);
  expect(screen.queryAllByRole('dialog', { name: /二次验证|确认操作/ })).toEqual([]);
  directWrites(server, before + 1);
}

export async function confirm(server: Server, modal: HTMLElement, twice = false) {
  await send(server, modal, /^确认录入$/, twice);
}

export async function retryManual(server: Server, modal: HTMLElement) {
  const before = server.requests('POST', MANUAL).length;
  await send(server, modal, /^重\s*试$/, false);
  await waitFor(() => expect(server.pending).toBe(0), SHORT);
  await act(async () => {
    await Promise.resolve();
  });
  directWrites(server, before + 1);
}

// 只允许实付时间采用同一时刻的另一种带时区写法，其他字段和顺序保持原样。
export function assertRequest(server: Server, body: Payload, count = 1) {
  const sent = directWrites(server, count);
  const actual = sent[count - 1]!.body as Payload;
  expect(actual).toEqual({
    items: body.items.map((item) => ({ ...item, paid_at: expect.stringMatching(ISO_INSTANT) })),
  });
  expect(Object.keys(actual)).toEqual(['items']);
  expect(actual.items.map((item) => Date.parse(item.paid_at))).toEqual(
    body.items.map((item) => Date.parse(item.paid_at)),
  );
}

export function assertReplay(server: BatchServer, body: Payload, count: number) {
  assertRequest(server, body, count);
  const keys = server.requests('POST', MANUAL).map((r) => r.headers.get('Idempotency-Key'));
  expect(keys).toEqual(Array.from({ length: count }, () => keys[0]));
  expect(server.rawBodies).toEqual(Array.from({ length: count }, () => server.rawBodies[0]));
}

// 排除提交前已有的录入提醒或结果未知提示，不能把它们当成这一次的失败反馈。
export function alertTexts() {
  return screen.queryAllByRole('alert').map((node) => node.textContent?.trim());
}

export async function expectManualFailure(
  modal: HTMLElement,
  previous: ReturnType<typeof alertTexts>,
) {
  await waitFor(() => {
    expect(alertTexts().some((text) => text && !previous.includes(text))).toBe(true);
  }, SHORT);
  expect(screen.queryAllByRole('dialog')).toEqual([modal]);
  expect(within(modal).queryAllByText('已录入', { exact: true })).toEqual([]);
}
