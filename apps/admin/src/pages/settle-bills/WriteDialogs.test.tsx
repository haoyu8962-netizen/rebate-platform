// F1-08co：月结写操作拿不到明确结果时的分流。驳回等四个入口交回详情页（结果未知、只写一次）；
// 【发起补充批次】不走这条路，收 5xx 仍留在对话框里（平台锁定）、同框再提交沿用原键原体（F1-08db）。
// 另含定时执行的时间框与放弃已填内容的确认。
import { Refine } from '@refinedev/core';
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDataProvider } from '../../providers/data/index.ts';
import { componentsTexts } from '../../texts/components.ts';
import { settleBillsTexts } from '../../texts/settle-bills.ts';
import { stepUpTexts } from '../../texts/step-up.ts';
import type { SettleBatch, SettleBillDetail } from './model.ts';
import { BatchDialog, ConfirmDialog, SupplementDialog, type WriteNotice } from './WriteDialogs.tsx';

// antd Modal 在 jsdom 下注入样式后 getComputedStyle 变慢，整条流程可能超过默认 5 秒。
vi.setConfig({ testTimeout: 30_000 });

const t = settleBillsTexts.writes;
const BILL_ID = '2026-11';
const BATCH_ID = 'e0000000-0000-4000-8000-0000000000b1';
const STEP_UP_URL = '/admin/v1/auth/step-up';
const SUPPLEMENT = `/admin/v1/settle-bills/${BILL_ID}/supplement-batches`;
const REJECT = `/admin/v1/settle-batches/${BATCH_ID}/reject`;
const CODE = '246810';

const BATCH: SettleBatch = {
  batch_id: BATCH_ID,
  platform: 'taobao',
  kind: 'main',
  status: 'DRAFT',
  settle_mode: 'IMMEDIATE',
  scheduled_at: null,
  confirmed_by: null,
  confirmed_at: null,
  cancelled_reason: null,
  order_count: 3,
  started_at: null,
  finished_at: null,
  paused_by_switch_at: null,
  created_at: '2026-12-01T02:00:00+08:00',
  row_version: 4,
  in_current_round: true,
  item_counts: {
    order: { credited: 0, skipped: 0, pending: 3 },
    beneficiary: { credited: 0, skipped: 0, deferred: 0, pending: 3 },
  },
};

const BILL: SettleBillDetail = {
  bill_id: BILL_ID,
  status: 'settled',
  generation_started_at: '2026-12-01T02:00:00+08:00',
  generated_at: '2026-12-01T02:10:00+08:00',
  platform_order_counts: { taobao: 3 },
  platform_settle_commission_totals: { taobao: 900 },
  beneficiary_total_fen: 600,
  platform_retained_fen: 300,
  error_count: 0,
  held_count: 0,
  batch_count: 1,
  draft_batch_count: 0,
  created_at: '2026-12-01T02:00:00+08:00',
  batches: [{ ...BATCH, status: 'DONE' }],
};

interface Logged {
  readonly method: string;
  readonly path: string;
  readonly headers: Headers;
  readonly body: unknown;
}

function envelope(code: number, data: unknown, status = 200): Response {
  return Response.json(
    { code, msg: code === 0 ? '' : '测试', data, trace_id: 'test-trace' },
    { status },
  );
}

const badGateway = (): Response => new Response('<html>test gateway</html>', { status: 502 });

/** Answers the step-up; each write takes the next scripted answer. */
function createServer(writeAnswers: (() => Response)[]) {
  const log: Logged[] = [];
  let issued = 0;
  const fetch: typeof globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = (init?.method ?? 'GET').toUpperCase();
    log.push({ method, path: url.pathname, headers: new Headers(init?.headers), body: init?.body });
    if (method === 'POST' && url.pathname === STEP_UP_URL) {
      issued += 1;
      return Promise.resolve(
        envelope(0, {
          step_up_token: `test-step-up-${issued}`,
          tier: 'totp',
          expire_at: '2026-12-01T10:05:00+08:00',
        }),
      );
    }
    if (method === 'POST') {
      const answer = writeAnswers.shift();
      return answer === undefined
        ? Promise.reject(new TypeError('unexpected write'))
        : Promise.resolve(answer());
    }
    return Promise.reject(new TypeError('offline'));
  };
  return {
    fetch,
    writes: (path: string) => log.filter((entry) => entry.method === 'POST' && entry.path === path),
  };
}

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
  vi.unstubAllGlobals();
});

async function mount(fetch: typeof globalThis.fetch, dialog: ReactElement): Promise<void> {
  await act(async () => {
    render(
      <Refine
        dataProvider={createDataProvider({
          baseUrl: 'https://admin.example.test',
          fetch,
          getToken: () => 'test-admin-token',
          onError: () => {},
        })}
        options={{ disableTelemetry: true }}
      >
        {dialog}
      </Refine>,
    );
  });
}

async function click(element: HTMLElement): Promise<void> {
  await act(async () => {
    fireEvent.click(element);
  });
}

/** Open dialogs whose own antd title reads `title` (every antd title shares one id in tests). */
function dialogsTitled(title: string): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('.ant-modal-title'))
    .filter((node) => node.textContent?.trim() === title)
    .map((node) => node.closest<HTMLElement>('.ant-modal'))
    .filter((node): node is HTMLElement => node !== null);
}

function buttonIn(dialog: HTMLElement, text: string): HTMLElement {
  const buttons = Array.from(dialog.querySelectorAll<HTMLElement>('button')).filter(
    (node) => node.textContent?.replace(/\s/g, '') === text,
  );
  expect(buttons).toHaveLength(1);
  return buttons[0]!;
}

/** Submits the dialog titled `title`, then passes the totp step-up. */
async function submitAndVerify(title: string, submit: string): Promise<void> {
  await waitFor(() => expect(dialogsTitled(title)).toHaveLength(1));
  await click(buttonIn(dialogsTitled(title)[0]!, submit));
  await waitFor(() => expect(dialogsTitled(stepUpTexts.totp.title)).toHaveLength(1));
  const modal = dialogsTitled(stepUpTexts.totp.title)[0]!;
  await act(async () => {
    fireEvent.change(within(modal).getByLabelText(stepUpTexts.totp.label, { exact: true }), {
      target: { value: CODE },
    });
  });
  await click(buttonIn(modal, stepUpTexts.submit));
}

it('[AC-F1-08co-UNIT#5] 发起补充批次收 5xx 后照旧：对话框仍在、写明可能已经生成、不交回页面，同框再提交原键原体', async () => {
  const server = createServer([
    () => envelope(50001, null, 500),
    () =>
      envelope(0, {
        bill_id: BILL_ID,
        platform: 'taobao',
        outcome: 'generated',
        batch_ids: ['e0000000-0000-4000-8000-0000000000b2'],
      }),
  ]);
  const finished = vi.fn<(notice: WriteNotice) => void>();
  await mount(
    server.fetch,
    <SupplementDialog bill={BILL} onClose={() => {}} onFinished={finished} />,
  );
  const title = t.supplement.title(BILL_ID);
  await submitAndVerify(title, t.supplement.submit);
  await waitFor(() => expect(server.writes(SUPPLEMENT)).toHaveLength(1));
  await waitFor(() => expect(dialogsTitled(title)).toHaveLength(1));
  const dialog = dialogsTitled(title)[0]!;
  await waitFor(() => expect(dialog.textContent).toContain(t.supplement.unknown));
  expect(dialog.textContent).not.toContain(t.failed);
  expect(dialog.textContent).not.toContain(t.outcomeUnknown.body);
  expect(finished).not.toHaveBeenCalled();

  await submitAndVerify(title, t.supplement.submit);
  await waitFor(() => expect(server.writes(SUPPLEMENT)).toHaveLength(2));
  await waitFor(() =>
    expect(finished).toHaveBeenCalledExactlyOnceWith({
      type: 'success',
      text: t.supplement.generated(1),
    }),
  );
  const [first, second] = server.writes(SUPPLEMENT);
  expect(first!.headers.get('Idempotency-Key')).toBeTruthy();
  expect(second!.headers.get('Idempotency-Key')).toBe(first!.headers.get('Idempotency-Key'));
  expect(second!.body).toBe(first!.body);
});

it('[AC-ADMUI-FIX-money-books#9] 发起补充批次结果未知后再提交被拒（10403）：可能已经生成的提示还在，另写这次的原因', async () => {
  const server = createServer([badGateway, () => envelope(10403, null, 403)]);
  await mount(
    server.fetch,
    <SupplementDialog bill={BILL} onClose={() => {}} onFinished={() => {}} />,
  );
  const title = t.supplement.title(BILL_ID);
  await submitAndVerify(title, t.supplement.submit);
  await waitFor(() => expect(dialogsTitled(title)[0]?.textContent).toContain(t.supplement.unknown));
  await submitAndVerify(title, t.supplement.submit);
  await waitFor(() => expect(server.writes(SUPPLEMENT)).toHaveLength(2));
  await waitFor(() => expect(dialogsTitled(title)[0]?.textContent).toContain(t.forbidden));
  expect(dialogsTitled(title)[0]!.textContent).toContain(t.supplement.unknown);
});

it('[AC-F1-08co-UNIT#6] 驳回收不带外壳的 502：交回页面提示结果未知，只写一次、不自动重发', async () => {
  const server = createServer([badGateway]);
  const finished = vi.fn<(notice: WriteNotice) => void>();
  await mount(
    server.fetch,
    <BatchDialog
      batch={{ ...BATCH, status: 'DRAFT' }}
      action="reject"
      onClose={() => {}}
      onFinished={finished}
    />,
  );
  await waitFor(() => expect(dialogsTitled(t.reject.title)).toHaveLength(1));
  const reason = within(dialogsTitled(t.reject.title)[0]!).getByLabelText(t.reject.reason);
  await act(async () => {
    fireEvent.change(reason, { target: { value: '测试用原因：批次待核对' } });
  });
  await submitAndVerify(t.reject.title, t.reject.submit);
  await waitFor(() =>
    expect(finished).toHaveBeenCalledExactlyOnceWith({
      type: 'warning',
      text: t.outcomeUnknown.body,
      sticky: true,
      operation: t.reject.operation(BATCH_ID),
    }),
  );
  await act(async () => {
    await new Promise<void>((done) => setTimeout(done, 300));
  });
  expect(server.writes(REJECT)).toHaveLength(1);
  const title = t.outcomeUnknown.title(t.reject.operation(BATCH_ID));
  expect(title).toContain('结果未知');
  expect(title).toContain(BATCH_ID);
  const shown = [
    title,
    t.outcomeUnknown.body,
    t.outcomeUnknown.reading,
    t.outcomeUnknown.read('10:00:00'),
    t.outcomeUnknown.unread,
  ];
  for (const text of shown) expect(text).not.toMatch(/失败|再点|重试|操作未完成|稍后/);
});

const TWO_PLATFORMS: SettleBillDetail = {
  ...BILL,
  platform_order_counts: { taobao: 3, jd: 2 },
  platform_settle_commission_totals: { taobao: 900, jd: 100 },
};

const radios = (dialog: HTMLElement): HTMLInputElement[] =>
  within(dialog).getAllByRole<HTMLInputElement>('radio', { hidden: true });

it('[AC-ADMUI-FIX-money-books#3] 补充批次：选了平台后【取消】先问；结果未知后平台锁定，【取消】不再问，交回页面提示结果未知', async () => {
  const server = createServer([() => envelope(50001, null, 500)]);
  const onClose = vi.fn();
  const finished = vi.fn<(notice: WriteNotice) => void>();
  await mount(
    server.fetch,
    <SupplementDialog bill={TWO_PLATFORMS} onClose={onClose} onFinished={finished} />,
  );
  const title = t.supplement.title(BILL_ID);
  const dialog = (): HTMLElement => dialogsTitled(title)[0]!;
  expect(radios(dialog())).toHaveLength(2);
  await click(radios(dialog())[1]!);
  await click(buttonIn(dialog(), t.cancel));
  expect(document.body.textContent).toContain(componentsTexts.discard.title);
  expect(onClose).not.toHaveBeenCalled();

  await submitAndVerify(title, t.supplement.submit);
  await waitFor(() => expect(dialogsTitled(title)).toHaveLength(1));
  await waitFor(() => expect(dialog().textContent).toContain(t.supplement.unknown));
  const sent = radios(dialog())[1]!;
  expect(radios(dialog()).map((radio) => radio.disabled)).toEqual([true, true]);
  expect(finished).not.toHaveBeenCalled();
  const platform = sent.closest('label')!.textContent!.trim();
  await click(buttonIn(dialog(), t.cancel));
  expect(onClose).not.toHaveBeenCalled();
  expect(finished).toHaveBeenCalledExactlyOnceWith({
    type: 'warning',
    text: t.outcomeUnknown.body,
    sticky: true,
    operation: t.supplement.operation(BILL_ID, platform),
  });
});

it('[AC-ADMUI-FIX-money-books#4] 补充批次被明确拒绝后平台仍可改', async () => {
  const server = createServer([
    () => envelope(20001, { fields: ['platform'], reason: 'credit_disabled' }, 400),
  ]);
  await mount(
    server.fetch,
    <SupplementDialog bill={TWO_PLATFORMS} onClose={() => {}} onFinished={() => {}} />,
  );
  const title = t.supplement.title(BILL_ID);
  await click(radios(dialogsTitled(title)[0]!)[0]!);
  await submitAndVerify(title, t.supplement.submit);
  await waitFor(() =>
    expect(dialogsTitled(title)[0]?.textContent).toContain(t.supplement.creditDisabled),
  );
  expect(radios(dialogsTitled(title)[0]!).map((radio) => radio.disabled)).toEqual([false, false]);
});

it('[AC-ADMUI-FIX-money-books#5] 定时执行：所填时间按北京时间原样发出；填了时间后【取消】先问', async () => {
  const server = createServer([() => envelope(0, BILL)]);
  const finished = vi.fn<(notice: WriteNotice) => void>();
  const onClose = vi.fn();
  await mount(
    server.fetch,
    <ConfirmDialog
      bill={{ ...BILL, status: 'issued', batches: [BATCH] }}
      mode="SCHEDULED"
      onClose={onClose}
      onFinished={finished}
    />,
  );
  const title = t.confirm.titleSchedule(BILL_ID);
  const dialog = dialogsTitled(title)[0]!;
  const time = within(dialog).getByLabelText<HTMLInputElement>(new RegExp(t.confirm.time));
  await act(async () => {
    fireEvent.change(time, { target: { value: '2099-03-08 02:30:00' } });
    fireEvent.blur(time);
  });
  expect(time.value).toBe('2099-03-08 02:30:00');
  await click(buttonIn(dialog, t.cancel));
  expect(document.body.textContent).toContain(componentsTexts.discard.title);
  expect(onClose).not.toHaveBeenCalled();

  await submitAndVerify(title, t.confirm.submitSchedule);
  await waitFor(() => expect(finished).toHaveBeenCalledTimes(1));
  const [write] = server.writes(`/admin/v1/settle-bills/${BILL_ID}/confirm`);
  expect(JSON.parse(String(write!.body))).toEqual({
    expected_batches: [{ batch_id: BATCH_ID, expected_row_version: 4 }],
    settle_mode: 'SCHEDULED',
    scheduled_at: '2099-03-08T02:30:00+08:00',
  });
});
