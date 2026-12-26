// F1-08co：月结账单详情页上，写操作结果未知的提示常驻在页面上（不是几秒就消失的浮层），
// 提示里一行跟着重读账单走（正在读 / 已读到与读取时刻）；F1-08cp 起再开、取消写操作对话框都不清掉，
// 提示里有只读的【重新读取】。经真实外壳进账单
// 详情，假服务端只记请求、按脚本作答。结果未知后重读回来之前，账单主体回到读取中：不留旧批次状态，
// 也没有任何写入口；普通写完照旧不回到读取中。
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createAdminShell } from '../../App.tsx';
import { createDataProvider } from '../../providers/data/index.ts';
import { componentsTexts } from '../../texts/components.ts';
import { settleBillsTexts } from '../../texts/settle-bills.ts';
import { stepUpTexts } from '../../texts/step-up.ts';
import { beijingClockTime, type SettleBatch, type SettleBillDetail } from './model.ts';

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
// F1-08czd: the unknown-outcome title names the write (here: rejecting BATCH_ID).
const UNKNOWN_TITLE = t.outcomeUnknown.title(t.reject.operation(BATCH_ID));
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

/**
 * Answers the bill (as `setBill` last left it) and the step-up; each write takes the next scripted
 * answer. While `hold` is on, a bill read is answered only at `release`, with the bill as it is then.
 */
function createServer(writeAnswers: (() => Response)[]) {
  const log: Logged[] = [];
  let issued = 0;
  let bill: SettleBillDetail = BILL;
  let holding = false;
  const held: (() => void)[] = [];
  const fetch: typeof globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = (init?.method ?? 'GET').toUpperCase();
    log.push({ method, path: url.pathname });
    if (method === 'GET' && url.pathname === BILL_PATH)
      return holding
        ? new Promise<Response>((resolve) => held.push(() => resolve(envelope(0, bill))))
        : Promise.resolve(envelope(0, bill));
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
    hold: (on: boolean) => {
      holding = on;
    },
    setBill: (next: SettleBillDetail) => {
      bill = next;
    },
    held: () => held.length,
    /** Answers every held bill read. */
    release: () => {
      for (const answer of held.splice(0)) answer();
    },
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
  ).filter((node) => node.textContent?.includes(UNKNOWN_TITLE) === true);
}

/** Opens 【驳回】, types a reason, submits and passes the step-up. */
async function reject(): Promise<void> {
  await click(await rejectEntry());
  await waitFor(() => expect(dialogsTitled(t.reject.title)).toHaveLength(1));
  const reason = within(dialogsTitled(t.reject.title)[0]!).getByLabelText(t.reject.reason);
  await act(async () => {
    fireEvent.change(reason, { target: { value: '测试用原因：批次待核对' } });
  });
  await submitAndVerify(t.reject.title, t.reject.submit);
}

it('[AC-F1-08co-UNIT#9] 驳回收不带外壳的 502：对话框关闭、页面常驻结果未知提示并重读账单，只写一次；再开写操作对话框、取消对话框时提示仍在（F1-08cp 改）', async () => {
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
  expect(shown!.textContent).toContain(t.outcomeUnknown.body);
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

  // F1-08cp: the earlier outcome is still unknown while a new write dialog is open, and after it
  // is cancelled.
  await click(await rejectEntry());
  await waitFor(() => expect(dialogsTitled(t.reject.title)).toHaveLength(1));
  expect(unknownNotices()).toHaveLength(1);
  await click(modalButton(dialogsTitled(t.reject.title)[0]!, t.cancel));
  await waitFor(() => expect(dialogsTitled(t.reject.title)).toEqual([]));
  expect(unknownNotices()).toHaveLength(1);
  expect(server.writes(REJECT)).toHaveLength(1);
});

it('[AC-F1-08co-UNIT#13] 驳回结果未知后重读账单还在路上：常驻提示写正在重新读取账单；读回后改写已重新读取与读取时刻，不重发', async () => {
  const server = createServer([() => new Response('<html>test gateway</html>', { status: 502 })]);
  await mount(server.fetch);
  // The bill reads sent after the unknown outcome are slow.
  server.hold(true);
  await reject();
  await waitFor(() => expect(server.writes(REJECT)).toHaveLength(1));
  await waitFor(() => expect(unknownNotices()).toHaveLength(1));
  await waitFor(() => expect(server.held()).toBeGreaterThan(0));
  const reading = unknownNotices()[0]!;
  expect(reading.textContent).toContain(t.outcomeUnknown.body);
  expect(reading.textContent).toContain(t.outcomeUnknown.reading);
  expect(reading.textContent).not.toContain('读取于');
  expect(reading.textContent).not.toMatch(/操作未完成|失败|再点|重试/);

  const from = Date.now();
  server.hold(false);
  await act(async () => {
    server.release();
  });
  let line = '';
  await waitFor(() => {
    const text = unknownNotices()[0]?.textContent ?? '';
    expect(text).not.toContain(t.outcomeUnknown.reading);
    line = /已重新读取账单（读取于 (\d{2}:\d{2}:\d{2})）/.exec(text)?.[1] ?? '';
    expect(line).not.toBe('');
  });
  const to = Date.now();
  // The time shown is the Beijing time at which the read came back.
  const times = new Set<string>([beijingClockTime(to)]);
  for (let ms = from; ms <= to; ms += 1000) times.add(beijingClockTime(ms));
  expect(times.has(line)).toBe(true);
  const shown = unknownNotices()[0]!;
  expect(shown.textContent).toContain(UNKNOWN_TITLE);
  expect(shown.textContent).toContain(t.outcomeUnknown.read(line));
  expect(shown.textContent).not.toMatch(/操作未完成|失败|再点|重试/);
  await act(async () => {
    await new Promise<void>((done) => setTimeout(done, 300));
  });
  expect(server.writes(REJECT)).toHaveLength(1);
  expect(unknownNotices()).toHaveLength(1);
});

const OTHER_ID = 'e0000000-0000-4000-8000-0000000000b2';

/** The bill as read again after the rejection took effect: that batch cancelled, another awaiting. */
const AFTER: SettleBillDetail = {
  ...BILL,
  batch_count: 2,
  draft_batch_count: 1,
  batches: [
    { ...BATCH, status: 'CANCELLED', cancelled_reason: '测试用原因：批次待核对', row_version: 5 },
    { ...BATCH, batch_id: OTHER_ID, platform: 'jd' },
  ],
};

const WRITE_ENTRY_TEXTS: readonly string[] = [
  t.entries.confirmNow,
  t.entries.schedule,
  t.entries.reject,
  t.entries.cancelSchedule,
  t.entries.resume,
  t.entries.supplement,
];

/** Write entries on the page (outside dialogs): confirm now / schedule / reject / cancel / resume. */
function writeEntries(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('button')).filter(
    (node) =>
      node.closest('.ant-modal') === null &&
      WRITE_ENTRY_TEXTS.includes(node.textContent?.replace(/\s/g, '') ?? ''),
  );
}

/** The batch row of `id` in the detail's table (null when none). */
function batchRow(id: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`tr[data-row-key="${id}"]`);
}

/** The detail's body is reading the bill (its own role=status line). */
function bodyLoading(): boolean {
  return Array.from(document.querySelectorAll<HTMLElement>('[role="status"]')).some(
    (node) => node.textContent?.trim() === componentsTexts.listState.loading,
  );
}

/** Pauses so anything scheduled by the page has had its turn. */
async function pause(): Promise<void> {
  await act(async () => {
    await new Promise<void>((done) => setTimeout(done, 300));
  });
}

it('[AC-F1-08co-UNIT#15] 驳回结果未知、重读被扣住：主体回到读取中，没有旧批次行、没有任何写入口；读回后显示新账单与读取时刻，写入口按新状态出现', async () => {
  const server = createServer([() => new Response('<html>test gateway</html>', { status: 502 })]);
  await mount(server.fetch);
  server.hold(true);
  await reject();
  await waitFor(() => expect(server.writes(REJECT)).toHaveLength(1));
  await waitFor(() => expect(unknownNotices()).toHaveLength(1));
  await waitFor(() => expect(server.held()).toBeGreaterThan(0));
  expect(unknownNotices()[0]!.textContent).toContain(t.outcomeUnknown.reading);
  // Nothing of the bill as it was before the write, and no way to write again on it.
  expect(bodyLoading()).toBe(true);
  expect(batchRow(BATCH_ID)).toBeNull();
  expect(writeEntries()).toEqual([]);
  await pause();
  expect(bodyLoading()).toBe(true);
  expect(writeEntries()).toEqual([]);
  expect(server.writes(REJECT)).toHaveLength(1);

  // The rejection had taken effect: the bill read again shows it.
  server.setBill(AFTER);
  server.hold(false);
  await act(async () => {
    server.release();
  });
  await waitFor(() => expect(batchRow(OTHER_ID)).not.toBeNull());
  expect(bodyLoading()).toBe(false);
  expect(unknownNotices()[0]!.textContent).toMatch(/已重新读取账单（读取于 \d{2}:\d{2}:\d{2}）/);
  // The entries follow the new state: none on the cancelled batch, reject on the one awaiting.
  const cancelled = batchRow(BATCH_ID)!;
  expect(
    Array.from(cancelled.querySelectorAll('button')).map((node) =>
      node.textContent?.replace(/\s/g, ''),
    ),
  ).not.toContain(t.entries.reject);
  expect(buttonIn(batchRow(OTHER_ID)!, t.entries.reject)).toBeTruthy();
  expect(
    writeEntries()
      .map((node) => node.textContent?.replace(/\s/g, ''))
      .sort(),
  ).toEqual([t.entries.confirmNow, t.entries.reject, t.entries.schedule].sort());
  expect(server.writes(REJECT)).toHaveLength(1);
});

it('[AC-F1-08co-UNIT#16] 驳回结果未知、重读在途时手动关掉提示条：主体仍是读取中、没有写入口；读完后显示新账单', async () => {
  const server = createServer([() => new Response('<html>test gateway</html>', { status: 502 })]);
  await mount(server.fetch);
  server.hold(true);
  await reject();
  await waitFor(() => expect(unknownNotices()).toHaveLength(1));
  await waitFor(() => expect(server.held()).toBeGreaterThan(0));
  const closeIcon = unknownNotices()[0]!.querySelector<HTMLElement>('.ant-alert-close-icon');
  expect(closeIcon).not.toBeNull();
  await click(closeIcon!);
  await waitFor(() => expect(unknownNotices()).toEqual([]));
  // Dismissing the notice does not bring the bill from before the write back.
  expect(bodyLoading()).toBe(true);
  expect(batchRow(BATCH_ID)).toBeNull();
  expect(writeEntries()).toEqual([]);
  await pause();
  expect(bodyLoading()).toBe(true);

  server.setBill(AFTER);
  server.hold(false);
  await act(async () => {
    server.release();
  });
  await waitFor(() => expect(batchRow(OTHER_ID)).not.toBeNull());
  expect(bodyLoading()).toBe(false);
  expect(unknownNotices()).toEqual([]);
  expect(server.writes(REJECT)).toHaveLength(1);
});

it('[AC-F1-08co-UNIT#17] 驳回成功（不是结果未知）：重读账单时主体不回到读取中，批次表一直在', async () => {
  const server = createServer([() => envelope(0, {})]);
  await mount(server.fetch);
  server.hold(true);
  await reject();
  await waitFor(() => expect(server.writes(REJECT)).toHaveLength(1));
  await waitFor(() => expect(dialogsTitled(t.reject.title)).toEqual([]));
  await waitFor(() => expect(server.held()).toBeGreaterThan(0));
  // The read after a plain success refreshes in place: the table stays while it is on its way.
  expect(bodyLoading()).toBe(false);
  expect(batchRow(BATCH_ID)).not.toBeNull();
  expect(unknownNotices()).toEqual([]);

  server.setBill(AFTER);
  server.hold(false);
  await act(async () => {
    server.release();
  });
  await waitFor(() => expect(batchRow(OTHER_ID)).not.toBeNull());
  expect(bodyLoading()).toBe(false);
  expect(server.writes(REJECT)).toHaveLength(1);
});

/** 【重新读取】 of the unknown-outcome notice. */
function readAgainButton(): HTMLButtonElement {
  const [notice] = unknownNotices();
  expect(notice).toBeTruthy();
  const buttons = Array.from(notice!.querySelectorAll<HTMLButtonElement>('button')).filter(
    (node) => node.textContent?.replace(/\s/g, '') === t.outcomeUnknown.readAgain,
  );
  expect(buttons).toHaveLength(1);
  return buttons[0]!;
}

const busy = (button: HTMLElement): boolean =>
  button.hasAttribute('disabled') || button.classList.contains('ant-btn-loading');

const billReads = (server: ReturnType<typeof createServer>): number =>
  server.log.filter((entry) => entry.method === 'GET' && entry.path === BILL_PATH).length;

it('[AC-F1-08cp-UNIT#8] 驳回结果未知、账单读回后：提示条里的【重新读取】在正文下方；点它只发账单 GET、主体回到读取中，在途时是加载态（不带 disabled）、点了不发请求，读回后改写读取时刻', async () => {
  const server = createServer([() => new Response('<html>test gateway</html>', { status: 502 })]);
  await mount(server.fetch);
  await reject();
  await waitFor(() => expect(unknownNotices()).toHaveLength(1));
  await waitFor(() =>
    expect(unknownNotices()[0]!.textContent).toMatch(/已重新读取账单（读取于 \d{2}:\d{2}:\d{2}）/),
  );
  await waitFor(() => expect(busy(readAgainButton())).toBe(false));
  // Below the text on the left: no action column beside it, a small button.
  const notice = unknownNotices()[0]!;
  expect(notice.querySelector('.ant-alert-action')).toBeNull();
  expect(notice.querySelector('.ant-alert-description')?.contains(readAgainButton())).toBe(true);
  expect(readAgainButton().classList.contains('ant-btn-sm')).toBe(true);

  const posts = server.log.filter((entry) => entry.method === 'POST').length;
  const reads = billReads(server);
  server.hold(true);
  await click(readAgainButton());
  await waitFor(() => expect(billReads(server)).toBe(reads + 1));
  await waitFor(() => expect(server.held()).toBe(1));
  expect(unknownNotices()[0]!.textContent).toContain(t.outcomeUnknown.reading);
  expect(bodyLoading()).toBe(true);
  // Loading, not disabled (F1-08cp G4: a disabled button can hardly be read on the warning).
  expect(readAgainButton().classList.contains('ant-btn-loading')).toBe(true);
  expect(readAgainButton().hasAttribute('disabled')).toBe(false);
  // A click while the read is on its way sends nothing.
  await click(readAgainButton());
  await pause();
  expect(billReads(server)).toBe(reads + 1);

  server.hold(false);
  await act(async () => {
    server.release();
  });
  await waitFor(() => expect(busy(readAgainButton())).toBe(false));
  expect(unknownNotices()[0]!.textContent).toMatch(/已重新读取账单（读取于 \d{2}:\d{2}:\d{2}）/);
  expect(bodyLoading()).toBe(false);
  expect(billReads(server)).toBe(reads + 1);
  expect(server.log.filter((entry) => entry.method === 'POST')).toHaveLength(posts);
  expect(server.writes(REJECT)).toHaveLength(1);
});

it('[AC-F1-08cp-UNIT#9] 驳回结果未知后再开写操作对话框并取消：提示条一直在；之后另一次写成功才清掉并照原提示', async () => {
  const server = createServer([
    () => new Response('<html>test gateway</html>', { status: 502 }),
    () => envelope(0, {}),
  ]);
  await mount(server.fetch);
  await reject();
  await waitFor(() => expect(unknownNotices()).toHaveLength(1));
  await waitFor(() => expect(bodyLoading()).toBe(false));

  await click(await rejectEntry());
  await waitFor(() => expect(dialogsTitled(t.reject.title)).toHaveLength(1));
  expect(unknownNotices()).toHaveLength(1);
  await click(modalButton(dialogsTitled(t.reject.title)[0]!, t.cancel));
  await waitFor(() => expect(dialogsTitled(t.reject.title)).toEqual([]));
  await pause();
  expect(unknownNotices()).toHaveLength(1);
  expect(server.writes(REJECT)).toHaveLength(1);

  // This write's own definite result replaces the earlier unknown outcome.
  await reject();
  await waitFor(() => expect(server.writes(REJECT)).toHaveLength(2));
  await waitFor(() => expect(dialogsTitled(t.reject.title)).toEqual([]));
  await waitFor(() => expect(unknownNotices()).toEqual([]));
  await waitFor(() => expect(screen.getByText(t.reject.done)).toBeTruthy());
});

it('[AC-ADMUI-FIX-money-books#10] 发起补充批次结果未知：对话框开着时不重读；关闭后页面常驻结果未知、重读账单，读回之前不能再发起，读回后显示已生成的补充批次', async () => {
  const settledBill: SettleBillDetail = {
    ...BILL,
    status: 'settled',
    draft_batch_count: 0,
    batches: [{ ...BATCH, status: 'DONE' }],
  };
  const path = `${BILL_PATH}/supplement-batches`;
  const server = createServer([() => envelope(50001, null, 500)]);
  server.setBill(settledBill);
  await mount(server.fetch);
  await waitFor(() => expect(writeEntries()).toHaveLength(1));
  await click(writeEntries()[0]!);
  const title = t.supplement.title(BILL_ID);
  await submitAndVerify(title, t.supplement.submit);
  await waitFor(() => expect(dialogsTitled(title)[0]?.textContent).toContain(t.supplement.unknown));
  const reads = billReads(server);
  expect(reads).toBe(1);

  server.setBill({
    ...settledBill,
    batch_count: 2,
    draft_batch_count: 1,
    batches: [
      ...settledBill.batches,
      { ...BATCH, batch_id: OTHER_ID, kind: 'supplement' },
    ] as SettleBatch[],
  });
  server.hold(true);
  await click(modalButton(dialogsTitled(title)[0]!, t.cancel));
  await waitFor(() => expect(dialogsTitled(title)).toEqual([]));
  await waitFor(() => expect(billReads(server)).toBe(reads + 1));
  expect(bodyLoading()).toBe(true);
  expect(writeEntries()).toEqual([]);
  const notices = Array.from(document.querySelectorAll<HTMLElement>('.ant-alert')).filter((node) =>
    node.textContent?.includes('结果未知'),
  );
  expect(notices).toHaveLength(1);
  expect(notices[0]!.textContent).toContain(t.entries.supplement);

  server.hold(false);
  await act(async () => {
    server.release();
  });
  await waitFor(() => expect(batchRow(OTHER_ID)).not.toBeNull());
  expect(server.writes(path)).toHaveLength(1);
});

it('[AC-ADMUI-FIX-money-books#12] 发起补充批次被拒「还有待确认批次」：页面还没读到那一批，再提交因别的原因被拒也一样，关闭后重读账单并显示它', async () => {
  const settledBill: SettleBillDetail = {
    ...BILL,
    status: 'settled',
    draft_batch_count: 0,
    batches: [{ ...BATCH, status: 'DONE' }],
  };
  const refused = (reason: string) => () => envelope(20001, { reason }, 400);
  const server = createServer([refused('pending_draft'), refused('credit_disabled')]);
  server.setBill(settledBill);
  await mount(server.fetch);
  await waitFor(() => expect(writeEntries()).toHaveLength(1));
  await click(writeEntries()[0]!);
  const title = t.supplement.title(BILL_ID);
  await submitAndVerify(title, t.supplement.submit);
  await waitFor(() =>
    expect(dialogsTitled(title)[0]?.textContent).toContain(t.supplement.pendingDraft),
  );
  await submitAndVerify(title, t.supplement.submit);
  await waitFor(() =>
    expect(dialogsTitled(title)[0]?.textContent).toContain(t.supplement.creditDisabled),
  );
  const reads = billReads(server);
  server.setBill({
    ...settledBill,
    batch_count: 2,
    draft_batch_count: 1,
    batches: [
      ...settledBill.batches,
      { ...BATCH, batch_id: OTHER_ID, kind: 'supplement' },
    ] as SettleBatch[],
  });
  await click(modalButton(dialogsTitled(title)[0]!, t.cancel));
  await waitFor(() => expect(batchRow(OTHER_ID)).not.toBeNull());
  expect(billReads(server)).toBe(reads + 1);
});
