// F1-08co：月结账单详情页上，写操作结果未知的提示常驻在页面上（不是几秒就消失的浮层），
// 再开写操作对话框时清掉。经真实外壳进账单详情，假服务端只记请求、按脚本作答。
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createAdminShell } from '../../App.tsx';
import { createDataProvider } from '../../providers/data/index.ts';
import { settleBillsTexts } from '../../texts/settle-bills.ts';
import { stepUpTexts } from '../../texts/step-up.ts';
import type { SettleBatch, SettleBillDetail } from './model.ts';

// antd Modal 在 jsdom 下注入样式后 getComputedStyle 变慢，整条流程可能超过默认 5 秒。
vi.setConfig({ testTimeout: 30_000 });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const t = settleBillsTexts.writes;
const BILL_ID = '2026-11';
const BATCH_ID = 'e0000000-0000-4000-8000-0000000000b1';
const BILL_PATH = `/admin/v1/settle-bills/${BILL_ID}`;
const REJECT = `/admin/v1/settle-batches/${BATCH_ID}/reject`;
const STEP_UP_URL = '/admin/v1/auth/step-up';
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

/** Answers the bill and the step-up; each write takes the next scripted answer. */
function createServer(writeAnswers: (() => Response)[]) {
  const log: Logged[] = [];
  let issued = 0;
  const fetch: typeof globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = (init?.method ?? 'GET').toUpperCase();
    log.push({ method, path: url.pathname });
    if (method === 'GET' && url.pathname === BILL_PATH) return Promise.resolve(envelope(0, BILL));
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
    log,
    writes: (path: string) => log.filter((entry) => entry.method === 'POST' && entry.path === path),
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

/** Open dialogs whose own antd title reads `title` (every antd title shares one id in tests). */
function dialogsTitled(title: string): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('.ant-modal-title'))
    .filter((node) => node.textContent?.trim() === title)
    .map((node) => node.closest<HTMLElement>('.ant-modal'))
    .filter((node): node is HTMLElement => node !== null);
}

function buttonIn(root: HTMLElement, text: string): HTMLElement {
  const buttons = Array.from(root.querySelectorAll<HTMLElement>('button')).filter(
    (node) => node.textContent?.replace(/\s/g, '') === text && node.closest('.ant-modal') === null,
  );
  expect(buttons).toHaveLength(1);
  return buttons[0]!;
}

function modalButton(dialog: HTMLElement, text: string): HTMLElement {
  const buttons = Array.from(dialog.querySelectorAll<HTMLElement>('button')).filter(
    (node) => node.textContent?.replace(/\s/g, '') === text,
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
    entry = buttonIn(row!, t.entries.reject);
  });
  return entry!;
}

/** Submits the dialog titled `title`, then passes the totp step-up. */
async function submitAndVerify(title: string, submit: string): Promise<void> {
  await waitFor(() => expect(dialogsTitled(title)).toHaveLength(1));
  await click(modalButton(dialogsTitled(title)[0]!, submit));
  await waitFor(() => expect(dialogsTitled(stepUpTexts.totp.title)).toHaveLength(1));
  const modal = dialogsTitled(stepUpTexts.totp.title)[0]!;
  await act(async () => {
    fireEvent.change(within(modal).getByLabelText(stepUpTexts.totp.label, { exact: true }), {
      target: { value: CODE },
    });
  });
  await click(modalButton(modal, stepUpTexts.submit));
}

/** Elements on the page (outside dialogs) whose text is the unknown-outcome notice. */
function unknownNotices(): HTMLElement[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>('.ant-alert, .ant-message-notice'),
  ).filter((node) => node.textContent?.includes(t.outcomeUnknown) === true);
}

it('[AC-F1-08co-UNIT#9] 驳回收不带外壳的 502：对话框关闭、页面常驻结果未知提示并重读账单，只写一次；再开写操作对话框时提示清掉', async () => {
  const server = createServer([() => new Response('<html>test gateway</html>', { status: 502 })]);
  await mount(server.fetch);
  await click(await rejectEntry());
  await waitFor(() => expect(dialogsTitled(t.reject.title)).toHaveLength(1));
  const reason = within(dialogsTitled(t.reject.title)[0]!).getByLabelText(t.reject.reason);
  await act(async () => {
    fireEvent.change(reason, { target: { value: '测试用原因：批次待核对' } });
  });
  await submitAndVerify(t.reject.title, t.reject.submit);

  await waitFor(() => expect(server.writes(REJECT)).toHaveLength(1));
  await waitFor(() => expect(dialogsTitled(t.reject.title)).toEqual([]));
  await waitFor(() => expect(unknownNotices()).toHaveLength(1));
  // A warning alert on the page, not a floating message that is gone in a few seconds.
  const [shown] = unknownNotices();
  expect(shown!.classList.contains('ant-alert')).toBe(true);
  expect(shown!.classList.contains('ant-alert-warning')).toBe(true);
  expect(shown!.getAttribute('role')).toBe('alert');
  expect(shown!.closest('.ant-message')).toBeNull();
  expect(shown!.closest('.ant-modal')).toBeNull();
  expect(shown!.textContent).not.toMatch(/操作未完成|失败|再点|重试/);
  // The bill is read again after the write.
  await waitFor(() => {
    const index = server.log.indexOf(server.writes(REJECT)[0]!);
    expect(
      server.log
        .slice(index + 1)
        .filter((entry) => entry.method === 'GET' && entry.path === BILL_PATH),
    ).not.toEqual([]);
  });
  // Nothing is resent by the page; the notice stays.
  await act(async () => {
    await new Promise<void>((done) => setTimeout(done, 300));
  });
  expect(server.writes(REJECT)).toHaveLength(1);
  expect(unknownNotices()).toHaveLength(1);

  // A new write dialog starts without the earlier unknown outcome.
  await click(await rejectEntry());
  await waitFor(() => expect(dialogsTitled(t.reject.title)).toHaveLength(1));
  expect(unknownNotices()).toEqual([]);
  expect(server.writes(REJECT)).toHaveLength(1);
});
