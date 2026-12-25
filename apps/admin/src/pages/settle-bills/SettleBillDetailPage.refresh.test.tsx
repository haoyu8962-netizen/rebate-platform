// F1-08cy：月结账单详情页的写对话框不随账单重读失败卸掉（打开时记下当时的账单 / 批次），写成功后的
// 刷新读回来之前所有写入口是加载态（以读取序号对上那一次为准）。经真实外壳进账单详情，假服务端只记
// 请求、按脚本作答。
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createAdminShell } from '../../App.tsx';
import { createDataProvider } from '../../providers/data/index.ts';
import { componentsTexts } from '../../texts/components.ts';
import { settleBillsTexts } from '../../texts/settle-bills.ts';
import { stepUpTexts } from '../../texts/step-up.ts';
import { refreshWaitAfter, type SettleBatch, type SettleBillDetail } from './model.ts';

// antd Modal 在 jsdom 下注入样式后 getComputedStyle 变慢，整条流程可能超过默认 5 秒。
vi.setConfig({ testTimeout: 30_000 });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const t = settleBillsTexts.writes;
const BILL_ID = '2026-11';
const BATCH_ID = 'e0000000-0000-4000-8000-0000000000c1';
const BILL_PATH = `/admin/v1/settle-bills/${BILL_ID}`;
const REJECT = `/admin/v1/settle-batches/${BATCH_ID}/reject`;
// F1-08czd: the unknown-outcome title names the write (here: rejecting BATCH_ID).
const UNKNOWN_TITLE = t.outcomeUnknown.title(t.reject.operation(BATCH_ID));
const STEP_UP_URL = '/admin/v1/auth/step-up';
const CODE = '246810';
const REASON = '测试用原因：批次待核对';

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
  status: 'issued',
  generation_started_at: '2026-12-01T02:00:00+08:00',
  generated_at: '2026-12-01T02:10:00+08:00',
  platform_order_counts: { taobao: 3 },
  platform_settle_commission_totals: { taobao: 900 },
  beneficiary_total_fen: 600,
  platform_retained_fen: 300,
  error_count: 0,
  held_count: 0,
  batch_count: 1,
  draft_batch_count: 1,
  created_at: '2026-12-01T02:00:00+08:00',
  batches: [BATCH],
};

interface Logged {
  readonly method: string;
  readonly path: string;
}

function envelope(code: number, data: unknown, status = 200): Response {
  return Response.json(
    { code, msg: code === 0 ? '' : '测试', data, trace_id: 'test-trace' },
    { status },
  );
}

const BAD_GATEWAY = (): Response => new Response('<html>test gateway</html>', { status: 502 });

/**
 * Answers the bill and the step-up; each write takes the next scripted answer. `failReads` answers
 * bill reads with a 500; `holdReads` / `holdWrites` keep answers until released.
 */
function createServer(writeAnswers: (() => Response)[]) {
  const log: Logged[] = [];
  let issued = 0;
  let failReads = false;
  let holdReads = false;
  let holdWrites = false;
  const heldReads: (() => void)[] = [];
  const heldWrites: (() => void)[] = [];
  const billAnswer = (): Response => (failReads ? envelope(50001, null, 500) : envelope(0, BILL));
  const fetch: typeof globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = (init?.method ?? 'GET').toUpperCase();
    log.push({ method, path: url.pathname });
    if (method === 'GET' && url.pathname === BILL_PATH) {
      if (!holdReads) return Promise.resolve(billAnswer());
      return new Promise<Response>((resolve) => heldReads.push(() => resolve(billAnswer())));
    }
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
      if (answer === undefined) return Promise.reject(new TypeError('unexpected write'));
      if (!holdWrites) return Promise.resolve(answer());
      return new Promise<Response>((resolve) => heldWrites.push(() => resolve(answer())));
    }
    return Promise.reject(new TypeError('offline'));
  };
  return {
    fetch,
    log,
    failReads: (on: boolean) => {
      failReads = on;
    },
    holdReads: (on: boolean) => {
      holdReads = on;
    },
    holdWrites: (on: boolean) => {
      holdWrites = on;
    },
    heldReads: () => heldReads.length,
    heldWrites: () => heldWrites.length,
    releaseReads: () => {
      for (const answer of heldReads.splice(0)) answer();
    },
    releaseWrites: () => {
      for (const answer of heldWrites.splice(0)) answer();
    },
    billReads: () =>
      log.filter((entry) => entry.method === 'GET' && entry.path === BILL_PATH).length,
    writes: () => log.filter((entry) => entry.method === 'POST' && entry.path === REJECT),
  };
}

async function mount(fetch: typeof globalThis.fetch): Promise<void> {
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
  const dataProvider = createDataProvider({
    baseUrl: 'https://admin.example.test',
    fetch,
    getToken: () => 'test-admin-token',
    onError: () => {},
  });
  await act(async () => {
    render(
      createAdminShell({
        router: 'memory',
        permissionsProvider: async () => ({ isSuper: false, permissions: ['settle.bill'] }),
        account: { username: 'test-fin', displayName: 'test-fin' },
        environment: 'test',
        onLogout: () => {},
        initialRoute: { menuId: `settle-bills/${BILL_ID}` },
        dataProvider,
      }),
    );
  });
}

async function click(element: HTMLElement): Promise<void> {
  await act(async () => {
    fireEvent.click(element);
  });
}

async function pause(): Promise<void> {
  await act(async () => {
    await new Promise<void>((done) => setTimeout(done, 300));
  });
}

function dialogsTitled(title: string): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('.ant-modal-title'))
    .filter((node) => node.textContent?.trim() === title)
    .map((node) => node.closest<HTMLElement>('.ant-modal'))
    .filter((node): node is HTMLElement => node !== null);
}

const squash = (node: Element): string => node.textContent?.replace(/\s/g, '') ?? '';

function modalButton(dialog: HTMLElement, text: string): HTMLElement {
  const buttons = Array.from(dialog.querySelectorAll<HTMLElement>('button')).filter(
    (node) => squash(node) === text,
  );
  expect(buttons).toHaveLength(1);
  return buttons[0]!;
}

/** The batch row's 【驳回】 (outside any dialog). */
async function rejectEntry(): Promise<HTMLElement> {
  let entry: HTMLElement | undefined;
  await waitFor(() => {
    const row = document.querySelector<HTMLElement>(`tr[data-row-key="${BATCH_ID}"]`);
    expect(row).not.toBeNull();
    const found = Array.from(row!.querySelectorAll<HTMLElement>('button')).filter(
      (node) => squash(node) === t.entries.reject,
    );
    expect(found).toHaveLength(1);
    entry = found[0];
  });
  return entry!;
}

/** Write entries on the page (outside dialogs). */
function writeEntries(): HTMLElement[] {
  const names: readonly string[] = [t.entries.confirmNow, t.entries.schedule, t.entries.reject];
  return Array.from(document.querySelectorAll<HTMLElement>('button')).filter(
    (node) => node.closest('.ant-modal') === null && names.includes(squash(node)),
  );
}

const loading = (node: HTMLElement): boolean => node.classList.contains('ant-btn-loading');

/** Opens 【驳回】 and types a reason; returns the dialog. */
async function openReject(): Promise<HTMLElement> {
  await click(await rejectEntry());
  await waitFor(() => expect(dialogsTitled(t.reject.title)).toHaveLength(1));
  const dialog = dialogsTitled(t.reject.title)[0]!;
  await act(async () => {
    fireEvent.change(within(dialog).getByLabelText(t.reject.reason), {
      target: { value: REASON },
    });
  });
  return dialog;
}

/** Submits the 【驳回】 dialog and passes the totp step-up. */
async function submitAndVerify(): Promise<void> {
  await click(modalButton(dialogsTitled(t.reject.title)[0]!, t.reject.submit));
  await waitFor(() => expect(dialogsTitled(stepUpTexts.totp.title)).toHaveLength(1));
  const modal = dialogsTitled(stepUpTexts.totp.title)[0]!;
  await act(async () => {
    fireEvent.change(within(modal).getByLabelText(stepUpTexts.totp.label, { exact: true }), {
      target: { value: CODE },
    });
  });
  await click(modalButton(modal, stepUpTexts.submit));
}

/** The unknown-outcome notice (outside dialogs) and its 【重新读取】. */
function readAgainButton(): HTMLElement {
  const notices = Array.from(document.querySelectorAll<HTMLElement>('.ant-alert')).filter(
    (node) => node.textContent?.includes(UNKNOWN_TITLE) === true,
  );
  expect(notices).toHaveLength(1);
  return modalButton(notices[0]!, t.outcomeUnknown.readAgain);
}

/** The detail's body shows the failed bill read (its own 【重试】). */
function bodyFailed(): boolean {
  return screen.queryAllByText(componentsTexts.listState.failed(settleBillsTexts.title)).length > 0;
}

it('[AC-F1-08cy-UNIT#1] 写对话框开着、提交在途时账单重读失败：对话框不卸掉，写成功后成功提示照常出现', async () => {
  const server = createServer([BAD_GATEWAY, () => envelope(0, {})]);
  await mount(server.fetch);
  // An earlier unknown outcome leaves the notice with 【重新读取】 (the only read the page offers).
  await openReject();
  await submitAndVerify();
  await waitFor(() => expect(server.writes()).toHaveLength(1));
  await waitFor(() => expect(dialogsTitled(t.reject.title)).toEqual([]));
  await waitFor(() => expect(loading(readAgainButton())).toBe(false));

  // The dialog is open (reason typed) when the bill read again fails.
  const dialog = await openReject();
  server.failReads(true);
  const reads = server.billReads();
  // jsdom does not check the mask over the page: this stands for a read failing while the dialog is open.
  await click(readAgainButton());
  await waitFor(() => expect(server.billReads()).toBe(reads + 1));
  await waitFor(() => expect(bodyFailed()).toBe(true));
  expect(dialogsTitled(t.reject.title)).toEqual([dialog]);
  expect(within(dialog).getByLabelText<HTMLTextAreaElement>(t.reject.reason).value).toBe(REASON);

  // Sending: the write is held while another read fails.
  server.holdWrites(true);
  await submitAndVerify();
  await waitFor(() => expect(server.heldWrites()).toBe(1));
  // The step-up hides the dialog and mounts it again after the code: the node from now on.
  await waitFor(() => expect(dialogsTitled(t.reject.title)).toHaveLength(1));
  const sending = dialogsTitled(t.reject.title)[0]!;
  expect(within(sending).getByLabelText<HTMLTextAreaElement>(t.reject.reason).value).toBe(REASON);
  await waitFor(() => expect(loading(readAgainButton())).toBe(false));
  await click(readAgainButton());
  await waitFor(() => expect(server.billReads()).toBe(reads + 2));
  await pause();
  expect(bodyFailed()).toBe(true);
  expect(dialogsTitled(t.reject.title)).toEqual([sending]);

  // The write succeeds: its own result is told as before, and the dialog closes.
  server.failReads(false);
  await act(async () => {
    server.releaseWrites();
  });
  await waitFor(() => expect(screen.getByText(t.reject.done)).toBeTruthy());
  await waitFor(() => expect(dialogsTitled(t.reject.title)).toEqual([]));
  expect(server.writes()).toHaveLength(2);
});

it('[AC-F1-08cy-UNIT#2] 写成功后刷新读在途时写入口为加载态、点了不开对话框；只有对上序号的那次读取回来才恢复，旧读取晚到不清', async () => {
  // The rule on sequences: an older read leaves the wait; the read waited for, or a later one, ends it.
  expect(refreshWaitAfter(undefined, 3)).toBeUndefined();
  expect(refreshWaitAfter(5, 4)).toBe(5);
  expect(refreshWaitAfter(5, 1)).toBe(5);
  expect(refreshWaitAfter(5, 5)).toBeUndefined();
  expect(refreshWaitAfter(5, 6)).toBeUndefined();

  const server = createServer([() => envelope(0, {})]);
  await mount(server.fetch);
  expect(loading(await rejectEntry())).toBe(false);
  await openReject();
  const reads = server.billReads();
  server.holdReads(true);
  await submitAndVerify();
  await waitFor(() => expect(server.writes()).toHaveLength(1));
  await waitFor(() => expect(screen.getByText(t.reject.done)).toBeTruthy());
  await waitFor(() => expect(server.heldReads()).toBe(1));
  expect(server.billReads()).toBe(reads + 1);

  // The refresh read is on its way: every write entry is loading and opens nothing.
  await waitFor(() => {
    expect(writeEntries().length).toBeGreaterThan(0);
    for (const entry of writeEntries()) expect(loading(entry), squash(entry)).toBe(true);
  });
  for (const entry of writeEntries()) {
    await click(entry);
    await pause();
    expect(dialogsTitled(t.reject.title)).toEqual([]);
    expect(dialogsTitled(stepUpTexts.totp.title)).toEqual([]);
  }
  expect(server.writes()).toHaveLength(1);

  // That read comes back: the entries are usable again.
  server.holdReads(false);
  await act(async () => {
    server.releaseReads();
  });
  await waitFor(() => {
    for (const entry of writeEntries()) expect(loading(entry), squash(entry)).toBe(false);
  });
  await click(await rejectEntry());
  await waitFor(() => expect(dialogsTitled(t.reject.title)).toHaveLength(1));
  expect(server.writes()).toHaveLength(1);
});
