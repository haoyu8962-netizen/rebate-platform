// @vitest-environment jsdom
// The pages that move money, driven through the whole console over a fake /admin/v1.
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Schema } from '@couli/contracts-ts';
import { createAdminShell } from '../App.tsx';

function installMediaQuery(): void {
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
}

// The console as the browser opens it: the real shell and its own guard over a fake /admin/v1.

configure({ asyncUtilTimeout: 10_000 });
const FLOW_TIMEOUT = 60_000;
const NOW = '2026-11-05T15:30:00+08:00';
const ADMIN_ID = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5b01';
const STEP_UP = 'POST /admin/v1/auth/step-up';
const ME = 'GET /admin/v1/me/permissions';
const TRACE_ID = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5a6b';
/** What the page may say of a write it knows nothing definite about: never that it failed. */
const SAYS_FAILED = /失败|没有(?:录入|批准|发布|导入|保存)成功|未导入|没有发布：/;

interface Sent {
  readonly key: string;
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  readonly headers: Headers;
  readonly raw: string | null;
  readonly form: FormData | undefined;
}
type Reply = (request: Sent) => Response | Promise<Response>;

const ok =
  (data: unknown): Reply =>
  () =>
    Response.json({ code: 0, msg: '', data, trace_id: TRACE_ID });
const refused =
  (status: number, code: number, data: unknown = null): Reply =>
  () =>
    Response.json({ code, msg: '请求未完成', data, trace_id: TRACE_ID }, { status });
/** The request left and no answer came back. */
const lost: Reply = () => Promise.reject(new TypeError('connection reset'));
const pageOf = (...items: readonly unknown[]): unknown => ({
  items,
  page: 1,
  page_size: 20,
  total: items.length,
});

interface Account {
  readonly permissions?: readonly string[];
  readonly isSuper?: boolean;
  readonly verifyPhone?: string | null;
}

/**
 * `routes` answers `METHOD /path`; `queue` goes first, one answer per request. Anything else fails
 * the test, unless `fallback` answers it.
 */
function createServer(account: Account, routes: Readonly<Record<string, Reply>>, fallback?: Reply) {
  const log: Sent[] = [];
  const unexpected: string[] = [];
  const queued = new Map<string, Reply[]>();
  let proofs = 0;
  const me = {
    admin_id: ADMIN_ID,
    username: 'ops-yi',
    display_name: '运营小狸',
    is_super: account.isSuper ?? false,
    verify_phone_masked: account.verifyPhone ?? null,
    permissions: (account.permissions ?? []).map((key) => ({
      key,
      step_up_tier: null,
      step_up_operations: [],
    })),
  };
  const known: Record<string, Reply> = {
    [ME]: ok(me),
    [STEP_UP]: (request) => {
      const body = JSON.parse(request.raw ?? '{}') as Schema<'AdminStepUpRequest'>;
      if (body.tier !== 'totp' || body.code !== '123456') return refused(400, 20002)(request);
      proofs += 1;
      return ok({
        step_up_token: `proof-${proofs}`,
        tier: 'totp',
        expire_at: '2099-01-01T00:00:00Z',
      })(request);
    },
    ...routes,
  };
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = (
      init?.method ?? (input instanceof Request ? input.method : 'GET')
    ).toUpperCase();
    const request: Sent = {
      key: `${method} ${decodeURIComponent(url.pathname)}`,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      headers: new Headers(init?.headers),
      raw: typeof init?.body === 'string' ? init.body : null,
      form: init?.body instanceof FormData ? init.body : undefined,
    };
    log.push(request);
    const reply = queued.get(request.key)?.shift() ?? known[request.key] ?? fallback;
    if (reply === undefined) {
      unexpected.push(request.key);
      return refused(500, 50001)(request);
    }
    return reply(request);
  };
  return {
    log,
    unexpected,
    fetch,
    sent: (key: string) => log.filter((request) => request.key === key),
    /** Everything that is not a read, step-up included. */
    writes: () => log.filter(({ key }) => !key.startsWith('GET ')),
    queue(key: string, ...replies: readonly Reply[]) {
      queued.set(key, [...(queued.get(key) ?? []), ...replies]);
    },
  };
}
type Server = ReturnType<typeof createServer>;

const mounted = new Set<Server>();
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/');
  const unexpected = [...mounted].flatMap((server) => server.unexpected);
  mounted.clear();
  expect(unexpected, 'requests the fake server does not know').toEqual([]);
});

/** Opens `address` signed in, as the browser entry does (its guard reads /me/permissions). */
async function open(server: Server, address: string, now = NOW): Promise<void> {
  mounted.add(server);
  installMediaQuery();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(now));
  vi.stubGlobal('fetch', server.fetch);
  window.sessionStorage.setItem(
    'couli.admin.session',
    JSON.stringify({
      admin_token: 'example-admin-token',
      expires_at: new Date(Date.parse(now) + 8 * 3_600_000).toISOString(),
      idle_timeout_sec: 1800,
      last_active_at: new Date(now).toISOString(),
    }),
  );
  window.history.replaceState(null, '', address);
  await act(async () => {
    render(
      createAdminShell({
        router: 'browser',
        permissionsProvider: () => Promise.reject(new Error('the guard reads the permissions')),
        account: { username: '', displayName: '' },
        environment: 'test',
        onLogout: () => undefined,
      }),
    );
  });
  await waitFor(() => expect(document.querySelector('main')).not.toBeNull());
}

const bodyOf = (request: Sent | undefined): unknown => JSON.parse(request?.raw ?? 'null');
const IDEMPOTENCY_KEY = 'Idempotency-Key';
const PROOF = 'X-Step-Up-Token';

function main(): HTMLElement {
  const found = document.querySelector('main');
  expect(found, 'main content').not.toBeNull();
  return found!;
}
const text = (root: Element = document.body): string => root.textContent ?? '';
const seen = (value: string | RegExp, root?: Element): Promise<void> =>
  waitFor(() => {
    if (typeof value === 'string') expect(text(root)).toContain(value);
    else expect(text(root)).toMatch(value);
  });

const squash = (value: string | null | undefined): string => (value ?? '').replace(/\s/g, '');
/** Buttons and links by their text or accessible name (jsdom keeps a finished loading icon). */
function actions(name: string | RegExp, root: ParentNode = document.body): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>('button, a')].filter((node) =>
    [node.textContent, node.getAttribute('aria-label')].some((label) =>
      typeof name === 'string'
        ? squash(label) === squash(name)
        : label !== null && name.test(label.trim()),
    ),
  );
}
function action(name: string | RegExp, root: ParentNode = document.body): HTMLButtonElement {
  const found = actions(name, root);
  expect(found, `one action ${String(name)}`).toHaveLength(1);
  return found[0] as HTMLButtonElement;
}
async function click(node: Element): Promise<void> {
  await act(async () => {
    fireEvent.click(node);
  });
}
/** Presses the one action of that name, once it is there and can be used. */
async function press(name: string | RegExp, root: ParentNode = document.body): Promise<void> {
  await waitFor(() => expect(action(name, root).disabled).not.toBe(true));
  await click(action(name, root));
}
async function type(root: HTMLElement, label: string | RegExp, value: string) {
  const box = within(root).getByLabelText(label, { selector: 'input, textarea' });
  await act(async () => {
    fireEvent.mouseDown(box);
    fireEvent.change(box, { target: { value } });
  });
}
async function choose(root: HTMLElement, label: string, option: string): Promise<void> {
  await act(async () => {
    fireEvent.mouseDown(within(root).getByRole('combobox', { name: label }));
  });
  const item = await waitFor(() => {
    const found = [...document.querySelectorAll<HTMLElement>('.ant-select-item-option')].find(
      (node) => text(node) === option && node.closest('.ant-select-dropdown-hidden') === null,
    );
    expect(found, `option ${option}`).toBeDefined();
    return found!;
  });
  await click(item);
}
async function tab(name: string): Promise<void> {
  await click(await within(main()).findByRole('tab', { name }));
}

/** The open dialog or drawer that has this title. */
function dialogs(title: string): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('.ant-modal-title, .ant-drawer-title')]
    .filter((node) => text(node) === title)
    .map((node) => node.closest<HTMLElement>('.ant-modal, .ant-drawer')!);
}
async function dialog(title: string): Promise<HTMLElement> {
  await waitFor(() => expect(dialogs(title), `dialog ${title}`).toHaveLength(1));
  return dialogs(title)[0]!;
}
const closed = (title: string): Promise<void> =>
  waitFor(() => expect(dialogs(title), `dialog ${title}`).toHaveLength(0));

/** Lets answers already given, and whatever they start, run out. */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}

// ---- 联盟回款（BR-FUND-20；adminCreateUnionReceipt、adminReverseUnionReceipt）----
const RECEIPTS = '/admin/v1/union-receipts';
const ENTER = `POST ${RECEIPTS}`;
const ENTRY = '录入联盟回款';
const RECEIPT: Schema<'AdminUnionReceipt'> = {
  receipt_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4fb001',
  platform: 'taobao',
  receipt_date: '2026-10-20',
  amount_fen: 123456,
  method: 'ADMIN_ENTRY',
  cash_account: 'CASH_ALIPAY',
  voucher_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4fb101',
  note: '十月账单回款',
  created_by: ADMIN_ID,
  created_by_name: 'ops01',
  created_at: '2026-10-20T15:12:00+08:00',
  reversed_at: null,
  reversed_by: null,
  reversed_by_name: null,
  reversal_voucher_id: null,
};
async function openReceipts(...rows: readonly unknown[]): Promise<Server> {
  const server = createServer(
    { permissions: ['fund.view', 'fund.cash_entry'] },
    {
      'GET /admin/v1/asset-snapshots': ok(pageOf()),
      [`GET ${RECEIPTS}`]: ok(pageOf(...rows)),
    },
  );
  await open(server, '/fund-ledger');
  await tab('联盟回款记录');
  await waitFor(() => expect(server.sent(`GET ${RECEIPTS}`)).toHaveLength(1));
  return server;
}
async function fillReceipt(amount: string): Promise<HTMLElement> {
  await press(ENTRY, main());
  const modal = await dialog(ENTRY);
  await choose(modal, '平台', '京东');
  await type(modal, /^回款日期/, '2026-11-04');
  await type(modal, /^回款金额/, amount);
  await waitFor(() => expect(action('确认录入', modal).disabled).toBe(false));
  return modal;
}

it.each([
  { typed: '0.29', fen: 29, shown: '¥0.29' },
  { typed: '1.15', fen: 115, shown: '¥1.15' },
  { typed: '1234.56', fen: 123456, shown: '¥1,234.56' },
])(
  '[F1-10m-FLOW-RECEIPT#1] 录入 $typed 元：请求是整数分 $fen，带幂等键、不要动态码，提交前写明 $shown',
  async ({ typed, fen, shown }) => {
    const server = await openReceipts();
    server.queue(ENTER, ok({ receipt: { ...RECEIPT, platform: 'jd', amount_fen: fen } }));
    const modal = await fillReceipt(typed);
    expect(text(modal)).toContain(shown);
    expect(server.writes()).toEqual([]);
    await press('确认录入', modal);
    await closed(ENTRY);
    expect(server.writes().map(({ key }) => key)).toEqual([ENTER]);
    const [request] = server.sent(ENTER);
    expect(bodyOf(request)).toEqual({
      platform: 'jd',
      receipt_date: '2026-11-04',
      amount_fen: fen,
      cash_account: 'CASH_ALIPAY',
    });
    expect(request!.raw).toMatch(new RegExp(`"amount_fen":${fen}[,}]`));
    expect(request!.headers.get(IDEMPOTENCY_KEY)).toBeTruthy();
    expect(request!.headers.has(PROOF)).toBe(false);
  },
  FLOW_TIMEOUT,
);

it.each([
  { name: '断线', first: lost },
  { name: 'HTTP 500', first: refused(500, 50001) },
  { name: '40901 还在处理', first: refused(409, 40901) },
])(
  '[F1-10m-FLOW-RECEIPT#2] 录入$name：不说失败、不自动重发；重试用同一个幂等键和同一份请求体，下一笔换新键',
  async ({ first }) => {
    const server = await openReceipts();
    const done = ok({ receipt: { ...RECEIPT, platform: 'jd', amount_fen: 29 } });
    server.queue(ENTER, first, done, done);
    const modal = await fillReceipt('0.29');
    await press('确认录入', modal);
    await seen('可能已经生效', modal);
    await settle();
    expect(text(modal)).not.toMatch(SAYS_FAILED);
    expect(server.sent(ENTER)).toHaveLength(1);
    // What was sent cannot be changed under the same key.
    expect(
      within(modal).getByLabelText<HTMLInputElement>(/^回款金额/, { selector: 'input' }).disabled,
    ).toBe(true);
    await press('重试', modal);
    await closed(ENTRY);
    await press('确认录入', await fillReceipt('0.29'));
    await closed(ENTRY);
    const [sent, again, next] = server.sent(ENTER);
    expect(again!.headers.get(IDEMPOTENCY_KEY)).toBe(sent!.headers.get(IDEMPOTENCY_KEY));
    expect(again!.raw).toBe(sent!.raw);
    expect(next!.headers.get(IDEMPOTENCY_KEY)).toBeTruthy();
    expect(next!.headers.get(IDEMPOTENCY_KEY)).not.toBe(sent!.headers.get(IDEMPOTENCY_KEY));
  },
  FLOW_TIMEOUT,
);

it(
  '[F1-10m-FLOW-RECEIPT#3] 红冲是整笔：没有金额可填，请求只有原因并带幂等键；已红冲的不能再红冲',
  async () => {
    const reversed = {
      ...RECEIPT,
      receipt_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4fb003',
      reversed_at: '2026-10-21T11:40:00+08:00',
      reversed_by: ADMIN_ID,
      reversed_by_name: 'ops01',
      reversal_voucher_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4fb203',
    };
    const server = await openReceipts(RECEIPT, reversed);
    const reverse = `POST ${RECEIPTS}/${RECEIPT.receipt_id}/reverse`;
    server.queue(reverse, ok({ receipt: { ...reversed, receipt_id: RECEIPT.receipt_id } }));
    await seen('¥1,234.56', main());
    const open_ = actions(/^红冲 /, main()) as HTMLButtonElement[];
    expect(open_.filter((node) => !node.disabled)).toHaveLength(1);
    await press(new RegExp(`^红冲 .*${RECEIPT.receipt_id.slice(-8)}$`), main());
    const modal = await dialog('红冲联盟回款');
    await seen('¥1,234.56', modal);
    expect(modal.querySelectorAll('input, textarea')).toHaveLength(1);
    await press('确认红冲', modal);
    await settle();
    expect(server.writes()).toEqual([]);
    await type(modal, /^原因/, ' 同一笔回款录了两次 ');
    await press('确认红冲', modal);
    await closed('红冲联盟回款');
    expect(server.writes().map(({ key }) => key)).toEqual([reverse]);
    const [request] = server.sent(reverse);
    expect(bodyOf(request)).toEqual({ reason: '同一笔回款录了两次' });
    expect(request!.headers.get(IDEMPOTENCY_KEY)).toBeTruthy();
  },
  FLOW_TIMEOUT,
);

// ---- 结算补差（BR-FUND-09；adminApproveSettleAdjustBatch、adminRejectSettleAdjustBatch）----
const BATCH = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4fb101';
const BATCHES = '/admin/v1/settle-adjust-batches';
const candidate = (number: number, diff: number): Schema<'AdminSettleAdjustment'> => ({
  id: `0199a3b4-5c6d-7e8f-9a0b-1c2d3e4fb2${String(number).padStart(2, '0')}`,
  batch_id: BATCH,
  order_id: `0199a3b4-5c6d-7e8f-9a0b-1c2d3e4fb3${String(number).padStart(2, '0')}`,
  user: { user_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5c04', phone_masked: '138****0004' },
  role: 'self',
  settle_seq: 2,
  diff_fen: diff,
  status: 'pending',
  rights_waiting: false,
  reason: null,
  approver_id: null,
  decided_at: null,
  created_at: '2026-11-21T02:00:00+08:00',
});
const CANDIDATES = [candidate(1, 33), candidate(2, 29), candidate(3, 1200)];
/** Another batch in the same list: no decision on the first one may touch or count it. */
const ELSEWHERE = {
  ...candidate(4, 70000),
  batch_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4fb102',
} satisfies Schema<'AdminSettleAdjustment'>;
/** The entry of the batch: whichever of its rows it is pressed on, it names the batch. */
async function decide(entry: '批准' | '驳回'): Promise<void> {
  const name = new RegExp(`^${entry} .*${BATCH.slice(-8)}$`);
  await waitFor(() => expect(actions(name, main()).length).toBeGreaterThan(0));
  await click(actions(name, main())[0]!);
}
async function openAdjust(...permissions: readonly string[]): Promise<Server> {
  const server = createServer(
    { permissions },
    {
      'GET /admin/v1/settle-bills': ok(pageOf()),
      'GET /admin/v1/settle-adjustments': (request) => {
        const { batch_id: batch, status } = request.query;
        return ok(
          pageOf(
            ...[...CANDIDATES, ELSEWHERE].filter(
              (one) =>
                (batch === undefined || one.batch_id === batch) &&
                (status === undefined || one.status === status),
            ),
          ),
        )(request);
      },
    },
  );
  await open(server, '/settle-bills');
  await tab('结算补差');
  await seen('¥12.00', main());
  return server;
}

it(
  '[F1-10m-FLOW-ADJUST#1] 批准作用整批：没有逐条勾选，合计精确到分、不算别的批次；一次请求、空对象、带幂等键，一人即可、不要动态码',
  async () => {
    const server = await openAdjust('fund.settle_adjust');
    const approve = `POST ${BATCHES}/${BATCH}/approve`;
    server.queue(
      approve,
      ok({
        batch_id: BATCH,
        results: CANDIDATES.map(({ order_id, diff_fen }) => ({
          order_id,
          outcome: 'approved',
          credited_fen: diff_fen,
        })),
      }),
    );
    // Three candidates of the batch: nothing to pick, one decision for all of them.
    expect(main().querySelectorAll('tbody input[type="checkbox"]')).toHaveLength(0);
    await decide('批准');
    const modal = await dialog('批准补差批次');
    await seen('¥12.62', modal);
    expect(modal.querySelectorAll('input')).toHaveLength(0);
    expect(server.writes()).toEqual([]);
    await press('确认批准', modal);
    await closed('批准补差批次');
    expect(server.writes().map(({ key }) => key)).toEqual([approve]);
    const [request] = server.sent(approve);
    expect(bodyOf(request)).toEqual({});
    expect(request!.headers.get(IDEMPOTENCY_KEY)).toBeTruthy();
    expect(request!.headers.has(PROOF)).toBe(false);
    await seen('¥12.62');
  },
  FLOW_TIMEOUT,
);

it(
  '[F1-10m-FLOW-ADJUST#2] 驳回作用整批：没写原因不发；写了只发一次，请求只有照填写原样的原因、带幂等键',
  async () => {
    const server = await openAdjust('fund.settle_adjust');
    const reject = `POST ${BATCHES}/${BATCH}/reject`;
    server.queue(reject, ok({ batch_id: BATCH, rejected_count: 3 }));
    await decide('驳回');
    const modal = await dialog('驳回补差批次');
    await press('确认驳回', modal);
    await type(modal, /^原因/, '   ');
    await press('确认驳回', modal);
    await settle();
    expect(server.writes()).toEqual([]);
    await type(modal, /^原因/, ' 平台明细待核对 ');
    await press('确认驳回', modal);
    await closed('驳回补差批次');
    expect(server.writes().map(({ key }) => key)).toEqual([reject]);
    const [request] = server.sent(reject);
    expect(bodyOf(request)).toEqual({ reason: ' 平台明细待核对 ' });
    expect(request!.headers.get(IDEMPOTENCY_KEY)).toBeTruthy();
  },
  FLOW_TIMEOUT,
);

it(
  '[F1-10m-FLOW-ADJUST#3] 没有 fund.settle_adjust：fund.view 能看候选，没有批准、驳回、生成候选入口',
  async () => {
    const server = await openAdjust('settle.bill', 'fund.view');
    expect(actions(/^(?:批准|驳回|生成)/, main())).toEqual([]);
    await settle();
    expect(server.writes()).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[F1-10m-FLOW-ADJUST#4] 整批候选读不全（条数与 total 对不上）：按读取失败处理，批准和驳回都发不出去；重读完整后才能批准',
  async () => {
    const server = await openAdjust('fund.settle_adjust');
    const missingOne = ok({ ...(pageOf(...CANDIDATES.slice(0, 2)) as object), total: 3 });
    for (const [entry, title] of [
      ['驳回', '驳回补差批次'],
      ['批准', '批准补差批次'],
    ] as const) {
      server.queue('GET /admin/v1/settle-adjustments', missingOne);
      await decide(entry);
      const modal = await dialog(title);
      await waitFor(() => expect(actions('重试', modal)).toHaveLength(1));
      const confirm = action(`确认${entry}`, modal);
      expect(confirm.disabled).toBe(true);
      await click(confirm);
      // Not the total of the part that was read.
      expect(text(modal)).not.toContain('¥0.62');
      if (entry === '驳回') {
        await press('取消', modal);
        await closed(title);
        continue;
      }
      await press('重试', modal);
      await seen('¥12.62', modal);
      expect(confirm.disabled).toBe(false);
    }
    expect(server.writes()).toEqual([]);
  },
  FLOW_TIMEOUT,
);

// ---- 维权导入（adminCreateRightsImport：没有幂等键，重传会新建任务）----
it.each([
  { name: '断线', first: lost },
  { name: 'HTTP 500', first: refused(500, 50001) },
])(
  '[F1-10m-FLOW-IMPORT#1] 维权导入$name：不说没导入、不自动重发、同一个框里不能再提交，重读导入记录供核对',
  async ({ first }) => {
    const url = '/admin/v1/rights-imports';
    const server = createServer(
      { permissions: ['order.view', 'order.claim'] },
      { [`GET ${url}`]: ok(pageOf()) },
      // The orders list behind the page is not what is tested.
      (request) => ok(pageOf())(request),
    );
    server.queue(`POST ${url}`, first);
    await open(server, '/orders?view=rights-imports');
    await press('新建导入', main());
    const form = await dialog('新建导入');
    await choose(form, '平台', '拼多多');
    const file = new File(['PK example'], 'rights.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    await act(async () => {
      fireEvent.change(form.querySelector('input[type="file"]')!, { target: { files: [file] } });
    });
    await press('下一步', form);
    const confirm = await dialog('确认导入');
    expect(server.writes()).toEqual([]);
    const reads = server.sent(`GET ${url}`).length;
    await press('确认导入', confirm);
    await seen('可能已经提交', confirm);
    await waitFor(() => expect(server.sent(`GET ${url}`).length).toBeGreaterThan(reads));
    await settle();
    expect(text(confirm)).not.toMatch(SAYS_FAILED);
    expect(actions(/^(?:确认导入|重试|下一步|返回修改)$/, confirm)).toEqual([]);
    expect(server.writes().map(({ key }) => key)).toEqual([`POST ${url}`]);
    const parts = [...server.sent(`POST ${url}`)[0]!.form!.entries()].map(([name, value]) => [
      name,
      value instanceof File ? value.name : value,
    ]);
    expect(Object.fromEntries(parts)).toEqual({
      kind: 'rights',
      platform: 'pdd',
      file: 'rights.xlsx',
    });
    expect(action(/^关闭$/, confirm).disabled).toBe(false);
  },
  FLOW_TIMEOUT,
);
