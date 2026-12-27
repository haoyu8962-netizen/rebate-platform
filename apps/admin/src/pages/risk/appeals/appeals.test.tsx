// 申诉处理 through the real shell: the list's requests, closing and claiming an appeal, and the
// registration dialog.
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createAdminShell } from '../../../App.tsx';
import { createDataProvider } from '../../../providers/data/index.ts';
import { appealsTexts as t } from '../../../texts/appeals.ts';
import {
  APPEALS_URL,
  BLOCKED_REQUESTS_URL,
  ORDERS_URL,
  appealUrl,
  deadlineText,
  noteProblem,
  queryOf,
  requestQuery,
  type AppealDetail,
  type AppealRow,
  type BlockedRequest,
} from './model.ts';

vi.setConfig({ testTimeout: 60_000 });
configure({ asyncUtilTimeout: 10_000 });
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const id = (tail: string) => `0199a3b4-5c6d-7e8f-9a0b-${tail.padStart(12, '0')}`;
const ME = id('b1');
const ROW: AppealRow = {
  appeal_id: id('d1'),
  user: { user_id: id('c1'), phone_masked: '138****5678' },
  target_type: 'account',
  target_id: id('c1'),
  target_no: id('c1'),
  request_type: null,
  prev_risk_state: 'frozen',
  created_at: '2026-11-02T15:00:00+08:00',
  deadline_at: '2026-11-06T00:00:00+08:00',
  status: 'processing',
  handler_id: null,
  handler_name: null,
};
const DETAIL: AppealDetail = {
  ...ROW,
  content: '我没有恶意维权。',
  risk_state: 'appealing',
  source: 'app',
  registered_by: null,
  registered_by_name: null,
  claimed_at: null,
  closed_at: null,
  row_version: 3,
  revoke_permission: 'risk.freeze',
  blocked_request: null,
  risk_hits: [],
};
const BLOCKED: BlockedRequest = {
  blocked_request_id: id('e1'),
  request_type: 'withdraw',
  phone_masked: '136****4411',
  blocked_at: '2026-10-12T11:05:00+08:00',
  cause: 'blocklist',
  blocklist_dimension: 'phone',
  amount_fen: 1250,
  processing_appeal_id: null,
};

interface Sent {
  readonly method: string;
  readonly path: string;
  readonly query: Record<string, string>;
  readonly body: unknown;
  readonly proof: string | null;
}
type Answer = (sent: Sent) => Response | Promise<Response> | undefined;
const ok = (data: unknown) => Response.json({ code: 0, msg: '', data, trace_id: 't' });
const refuse = (code: number, data: unknown = null) =>
  Response.json({ code, msg: 'x', data, trace_id: 't' });

async function mount(
  menuId: string,
  answer: Answer,
  permissions: readonly string[] | 'super' = 'super',
): Promise<Sent[]> {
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
  const log: Sent[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const sent: Sent = {
      method: (init?.method ?? 'GET').toUpperCase(),
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
      proof: new Headers(init?.headers).get('X-Step-Up-Token'),
    };
    log.push(sent);
    const own = await answer(sent);
    if (own !== undefined) return own;
    if (sent.path === APPEALS_URL && sent.method === 'GET')
      return ok({
        items: [ROW],
        page: 1,
        page_size: 20,
        total: 1,
        counts: { processing: 4, overdue: 1, closed: 2, all: 6 },
      });
    if (sent.path === appealUrl(ROW.appeal_id)) return ok(DETAIL);
    if (sent.path === '/admin/v1/auth/step-up') return ok({ step_up_token: 'proof-1' });
    return ok(null);
  };
  await act(async () => {
    render(
      createAdminShell({
        router: 'memory',
        initialRoute: { menuId },
        permissionsProvider: async () =>
          permissions === 'super'
            ? { isSuper: true, permissions: [] }
            : { isSuper: false, permissions: [...permissions] },
        account: { username: 'ops-yi', displayName: 'ops-yi' },
        environment: 'test',
        onLogout: () => {},
        dataProvider: createDataProvider({
          baseUrl: 'https://admin.example.test',
          fetch,
          getToken: () => 'admin-token',
          onError: () => {},
        }),
      }),
    );
  });
  return log;
}

const main = () => screen.getByRole('main');
async function press(element: HTMLElement): Promise<void> {
  await act(async () => {
    fireEvent.click(element);
  });
}
async function type(element: HTMLElement, value: string): Promise<void> {
  await act(async () => {
    fireEvent.change(element, { target: { value } });
  });
}
const posts = (log: readonly Sent[]) => log.filter((sent) => sent.method === 'POST');
const LIST_PAGE = 'risk/appeals';
const DETAIL_PAGE = `risk/appeals/${ROW.appeal_id}`;

async function resolveAs(decision: string): Promise<void> {
  await press(await within(main()).findByRole('radio', { name: new RegExp(`^${decision}`) }));
  await type(within(main()).getByLabelText(t.resolve.note), ' 已核对订单与退款记录 ');
  await press(within(main()).getByRole('button', { name: t.resolve.submit }));
  await press(await screen.findByRole('button', { name: t.resolve.confirm }));
}

it('[F1-10m-APPEAL-UNIT#1] 地址里不认识的状态按处理中读；各页签各用一种条件', () => {
  expect(queryOf({ status: 'pending', page: '-1' })).toMatchObject({ view: 'processing', page: 1 });
  expect(requestQuery({ page: 2, view: 'processing' })).toEqual({
    page: 2,
    page_size: 20,
    status: 'processing',
  });
  expect(requestQuery({ page: 1, view: 'overdue' })).toEqual({
    page: 1,
    page_size: 20,
    overdue: true,
  });
  expect(requestQuery({ page: 1, view: 'all', target: 'order', q: 'x' })).toEqual({
    page: 1,
    page_size: 20,
    target_type: 'order',
    q: 'x',
  });
});

it('[F1-10m-APPEAL-UNIT#2] 零点的时限写成前一日 24:00；说明去空白后 1 至 200 字，按码点计', () => {
  expect(deadlineText('2026-11-06T00:00:00+08:00')).toBe('2026-11-05 24:00');
  expect(deadlineText('2026-11-06T09:30:00+08:00')).toBe('2026-11-06 09:30');
  expect(noteProblem('  ')).toBe('missing');
  expect(noteProblem('𠮷'.repeat(200))).toBeUndefined();
  expect(noteProblem('字'.repeat(201))).toBe('long');
});

it('[F1-10m-APPEAL-UNIT#3] 只有申诉权限时进风控就是申诉列表，不读规则清单', async () => {
  const log = await mount('risk', () => undefined, ['risk.appeal']);
  await within(main()).findByText(ROW.appeal_id);
  expect(log.map((sent) => sent.path)).toEqual([APPEALS_URL]);
  expect(log[0]?.query).toMatchObject({ status: 'processing' });
  expect(within(main()).queryByRole('tab', { name: t.rulesTab })).toBeNull();
});

it('[F1-10m-APPEAL-UNIT#4] 没有申诉权限时列表与详情都说明无权限，不发请求', async () => {
  for (const page of [LIST_PAGE, DETAIL_PAGE]) {
    const log = await mount(page, () => undefined, ['risk.ban']);
    await waitFor(() => expect(main().textContent).toMatch(/没有.*权限/));
    expect(log).toEqual([]);
    cleanup();
  }
});

it('[F1-10m-APPEAL-UNIT#5] 点【处理】进详情；认领带读到的版本号', async () => {
  const log = await mount(LIST_PAGE, (sent) =>
    sent.path.endsWith('/claim')
      ? ok({ ...DETAIL, handler_id: ME, handler_name: '小林', row_version: 4 })
      : undefined,
  );
  await press(await within(main()).findByRole('button', { name: t.handleName(ROW.appeal_id) }));
  await press(await within(main()).findByRole('button', { name: t.detail.claim }));
  await within(main()).findByText('小林');
  expect(posts(log).map(({ path, body }) => ({ path, body }))).toEqual([
    { path: `${appealUrl(ROW.appeal_id)}/claim`, body: { expected_row_version: 3 } },
  ]);
});

it('[F1-10m-APPEAL-UNIT#6] 撤销冻结被要求验证时才弹动态码，验证后原样重发一次', async () => {
  const log = await mount(DETAIL_PAGE, (sent) => {
    if (!sent.path.endsWith('/resolve')) return undefined;
    return sent.proof === null
      ? refuse(10003, { tier: 'sudo' })
      : ok({ ...DETAIL, status: 'revoked', handler_id: ME, handler_name: '小林', row_version: 4 });
  });
  await resolveAs(t.resolve.revoked);
  const code = await screen.findByLabelText('动态码');
  await type(code, '123456');
  await press(screen.getByRole('button', { name: '验证并继续' }));
  await within(main()).findByText(t.resolve.done(t.resolve.revoked));
  const sent = posts(log).filter(({ path }) => path.endsWith('/resolve'));
  const body = { decision: 'revoked', note: '已核对订单与退款记录', expected_row_version: 3 };
  expect(sent.map((one) => [one.body, one.proof])).toEqual([
    [body, null],
    [body, 'proof-1'],
  ]);
});

it('[F1-10m-APPEAL-UNIT#7] 缺另需的权限时不能选撤销，维持不受影响', async () => {
  const log = await mount(
    DETAIL_PAGE,
    (sent) => (sent.path.endsWith('/resolve') ? ok({ ...DETAIL, status: 'upheld' }) : undefined),
    ['risk.appeal'],
  );
  const revoke = await within(main()).findByRole<HTMLInputElement>('radio', {
    name: new RegExp(`^${t.resolve.revoked}`),
  });
  expect(revoke.disabled).toBe(true);
  await resolveAs(t.resolve.upheld);
  await within(main()).findByText(t.resolve.done(t.resolve.upheld));
  expect(posts(log)).toHaveLength(1);
  expect(posts(log)[0]?.body).toMatchObject({ decision: 'upheld' });
});

it.each([
  ['版本冲突', () => refuse(20902, { resource: 'appeal' }), t.errors.resolveConflict],
  ['没有答复', () => Promise.reject(new TypeError('offline')), t.errors.resolveUnknown],
] as const)(
  '[F1-10m-APPEAL-UNIT#8] 结案%s：重读一次、不重发，已填内容保留',
  async (_, answer, text) => {
    const log = await mount(DETAIL_PAGE, (sent) =>
      sent.path.endsWith('/resolve') ? answer() : undefined,
    );
    await resolveAs(t.resolve.upheld);
    await within(main()).findByText(text);
    await waitFor(() =>
      expect(
        log.filter(({ method, path }) => method === 'GET' && path === appealUrl(ROW.appeal_id)),
      ).toHaveLength(2),
    );
    expect(posts(log)).toHaveLength(1);
    expect(within(main()).getByLabelText<HTMLTextAreaElement>(t.resolve.note).value).toContain(
      '已核对订单与退款记录',
    );
  },
);

async function openRegister(
  answer: Answer,
  permissions?: readonly string[],
): Promise<{
  log: Sent[];
  dialog: HTMLElement;
}> {
  const log = await mount(LIST_PAGE, answer, permissions);
  await press(await within(main()).findByRole('button', { name: t.register }));
  return { log, dialog: await screen.findByRole('dialog') };
}
async function fillAndSubmit(dialog: HTMLElement): Promise<void> {
  await type(within(dialog).getByLabelText(t.form.content), '钱是我自己的');
  await type(within(dialog).getByLabelText(t.form.reason), '企业微信核对');
  await press(within(dialog).getByRole('button', { name: t.form.submit }));
}

it('[F1-10m-APPEAL-UNIT#9] 按手机号查到唯一一条就选中，登记后打开返回的申诉', async () => {
  const { log, dialog } = await openRegister((sent) => {
    if (sent.path === BLOCKED_REQUESTS_URL)
      return ok({ items: [BLOCKED], page: 1, page_size: 10, total: 1 });
    return sent.method === 'POST' && sent.path === APPEALS_URL ? ok(DETAIL) : undefined;
  });
  await type(
    within(dialog).getByLabelText(t.form.byPhone, { selector: 'input[type="text"]' }),
    '136 0000 4411',
  );
  await press(within(dialog).getByRole('button', { name: t.form.find }));
  await within(dialog).findByText('136****4411');
  await fillAndSubmit(dialog);
  await within(main()).findByText(DETAIL.content);
  expect(log.find(({ path }) => path === BLOCKED_REQUESTS_URL)?.query).toEqual({
    phone: '13600004411',
    page: '1',
    page_size: '10',
  });
  expect(posts(log).map(({ body }) => body)).toEqual([
    {
      target_type: 'blocked_request',
      target_id: BLOCKED.blocked_request_id,
      content: '钱是我自己的',
      reason: '企业微信核对',
    },
  ]);
});

it('[F1-10m-APPEAL-UNIT#10] 已有处理中申诉的请求不能再选；没选对象不提交', async () => {
  const { log, dialog } = await openRegister((sent) =>
    sent.path === BLOCKED_REQUESTS_URL
      ? ok({
          items: [{ ...BLOCKED, processing_appeal_id: ROW.appeal_id }],
          page: 1,
          page_size: 10,
          total: 1,
        })
      : undefined,
  );
  await type(
    within(dialog).getByLabelText(t.form.byPhone, { selector: 'input[type="text"]' }),
    '13600004411',
  );
  await press(within(dialog).getByRole('button', { name: t.form.find }));
  await within(dialog).findByRole('button', { name: t.form.openAppeal });
  await fillAndSubmit(dialog);
  await within(dialog).findByText(t.form.errors.pickRequest);
  expect(posts(log)).toEqual([]);
});

it('[F1-10m-APPEAL-UNIT#11] 没有看订单的权限时填订单 ID，不去查订单；次数用完说明原因', async () => {
  const { log, dialog } = await openRegister(
    (sent) => (sent.method === 'POST' ? refuse(30418) : undefined),
    ['risk.appeal'],
  );
  await press(within(dialog).getByRole('radio', { name: t.targets['order']! }));
  await type(within(dialog).getByLabelText(t.form.orderIdOnly), id('a7'));
  await fillAndSubmit(dialog);
  await within(dialog).findByText(t.form.errors.usedUp);
  expect(posts(log)[0]?.body).toMatchObject({ target_type: 'order', target_id: id('a7') });
  expect(log.some(({ path }) => path === ORDERS_URL)).toBe(false);
});

it('[F1-10n-REVIEW-UNIT#3] 被拦请求的编号整条可见：同一分钟、同金额的两条也分得清，选中的就是那一条', async () => {
  const twin = { ...BLOCKED, blocked_request_id: id('e2') };
  const { log, dialog } = await openRegister((sent) => {
    if (sent.path === BLOCKED_REQUESTS_URL)
      return ok({ items: [BLOCKED, twin], page: 1, page_size: 10, total: 2 });
    return sent.method === 'POST' && sent.path === APPEALS_URL ? ok(DETAIL) : undefined;
  });
  await type(
    within(dialog).getByLabelText(t.form.byPhone, { selector: 'input[type="text"]' }),
    '13600004411',
  );
  await press(within(dialog).getByRole('button', { name: t.form.find }));
  expect((await within(dialog).findByText(BLOCKED.blocked_request_id)).textContent).toBe(id('e1'));
  const row = within(dialog).getByText(twin.blocked_request_id).closest('tr')!;
  await press(within(row).getByRole('radio'));
  await fillAndSubmit(dialog);
  await waitFor(() => expect(posts(log)).toHaveLength(1));
  expect(posts(log)[0]?.body).toMatchObject({ target_id: twin.blocked_request_id });
});

it('[F1-10n-REVIEW-UNIT#4] 查到 11 条能翻到第 2 页：条件不变，旧选择清掉、不自动选中', async () => {
  const rows = Array.from({ length: 11 }, (_, index) => ({
    ...BLOCKED,
    blocked_request_id: id(`f${String(index).padStart(2, '0')}`),
  }));
  const { log, dialog } = await openRegister((sent) => {
    if (sent.path !== BLOCKED_REQUESTS_URL) return undefined;
    const page = Number(sent.query['page']);
    return ok({
      items: rows.slice((page - 1) * 10, page * 10),
      page,
      page_size: 10,
      total: rows.length,
    });
  });
  await type(
    within(dialog).getByLabelText(t.form.byPhone, { selector: 'input[type="text"]' }),
    '136 0000 4411',
  );
  await press(within(dialog).getByRole('button', { name: t.form.find }));
  const first = await within(dialog).findByRole('radio', { name: new RegExp(id('f00')) });
  await press(first);
  await press(within(dialog).getByRole('listitem', { name: '2' }));
  const last = await within(dialog).findByRole<HTMLInputElement>('radio', {
    name: new RegExp(id('f10')),
  });
  expect(last.checked).toBe(false);
  expect(log.filter(({ path }) => path === BLOCKED_REQUESTS_URL).map(({ query }) => query)).toEqual(
    ['1', '2'].map((page) => ({ phone: '13600004411', page, page_size: '10' })),
  );
  await fillAndSubmit(dialog);
  await within(dialog).findByText(t.form.errors.pickRequest);
  expect(posts(log)).toEqual([]);
});
