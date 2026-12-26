// F1-13d：支付单页写操作「结果未知」的判法（outcomeUnknown、isRefundAnswer），以及按它行事的退款对话框、
// 两个页面的重新读取与【立即查询】。页面用例经真实外壳进页面，假服务端只记请求、按脚本作答，
// 读取可以扣住，用来看「正在重新读取」时能不能操作。
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAdminShell } from '../../App.tsx';
import {
  AdminApiError,
  LOCAL_ERROR_CODES,
  LOCAL_MESSAGES,
  createDataProvider,
  type AdminApiErrorDetails,
} from '../../providers/data/index.ts';
import { componentsTexts } from '../../texts/components.ts';
import { payOrdersTexts } from '../../texts/pay-orders.ts';
import { stepUpTexts } from '../../texts/step-up.ts';
import {
  isRefundAnswer,
  outcomeUnknown,
  refundReasonLabel,
  type PayAnomaly,
  type PayOrder,
  type PayRefund,
} from './model.ts';

const signedIn = vi.hoisted(() => ({ account: undefined as string | undefined }));
vi.mock('../../components/unknown-marker/index.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../components/unknown-marker/index.ts')>()),
  useMarkerAccount: () => signedIn.account,
}));

// antd Modal 在 jsdom 下注入样式后 getComputedStyle 变慢，整条流程可能超过默认 5 秒。
vi.setConfig({ testTimeout: 30_000 });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  signedIn.account = undefined;
  window.sessionStorage.clear();
});

const t = payOrdersTexts;

// ---- outcomeUnknown / isRefundAnswer -------------------------------------------------------

function answered(code: number, httpStatus: number): AdminApiError {
  return new AdminApiError({ kind: 'api', code, msg: '', data: null, httpStatus });
}
function local(
  kind: Exclude<AdminApiErrorDetails['kind'], 'api'>,
  msg: string,
  httpStatus = 0,
): AdminApiError {
  return new AdminApiError({ kind, code: LOCAL_ERROR_CODES[kind], msg, data: null, httpStatus });
}

describe('outcomeUnknown', () => {
  it.each([
    ['20901', answered(20901, 409)],
    ['40901', answered(40901, 409)],
    ['50001', answered(50001, 500)],
    ['50401', answered(50401, 504)],
    ['50001 而 HTTP 不是 5xx', answered(50001, 200)],
    ['未登记的码、HTTP 502', answered(502, 502)],
    ['网络错误或超时', local('network', LOCAL_MESSAGES.network)],
    ['被拒绝的跳转', local('network', LOCAL_MESSAGES.redirect, 302)],
    ['没有业务码的 5xx', local('parse', LOCAL_MESSAGES.parse, 502)],
    ['HTTP 200 但应答读不懂', local('parse', LOCAL_MESSAGES.parse, 200)],
    ['code 为 0 而 HTTP 不是 200', local('http', LOCAL_MESSAGES.http, 201)],
    ['不知在哪一步抛出的异常', local('request', LOCAL_MESSAGES.unexpected)],
    ['不是数据层的错误', new TypeError('unreadable')],
  ])('[AC-F1-13d-U#1] 结果未知：%s', (_, cause) => {
    expect(outcomeUnknown(cause)).toBe(true);
  });

  it.each([
    ['20001', answered(20001, 400)],
    ['20902', answered(20902, 409)],
    ['10001', answered(10001, 401)],
    ['10003', answered(10003, 403)],
    ['10403', answered(10403, 403)],
    ['42901', answered(42901, 429)],
    ['10403、HTTP 502', answered(10403, 502)],
    ['20001、HTTP 500', answered(20001, 500)],
    ['50301', answered(50301, 503)],
    ['未登记的码、HTTP 4xx', answered(29999, 400)],
  ])('[AC-F1-13d-U#2] 有业务结论，按该码处理：%s', (_, cause) => {
    expect(outcomeUnknown(cause)).toBe(false);
  });

  it('[AC-F1-13d-U#3] 没有发出的请求不算结果未知', () => {
    expect(outcomeUnknown(local('request', LOCAL_MESSAGES.addressOutsidePrefix))).toBe(false);
    expect(outcomeUnknown(local('request', LOCAL_MESSAGES.operationUnsupported))).toBe(false);
  });
});

describe('退款受理应答', () => {
  const sent = { targetType: 'pay_anomaly', targetId: 'a-1', amountFen: 500 } as const;
  const answer = {
    pay_refund_id: 'r-1',
    out_refund_no: 'R1',
    target_type: 'pay_anomaly',
    target_id: 'a-1',
    amount_fen: 500,
    status: 'PROCESSING',
  };

  it('[AC-F1-13d-U#4] 有单号、状态，且对象与金额就是所提交的，才算读得懂', () => {
    for (const status of ['PROCESSING', 'SUCCESS', 'FAILED'])
      expect(isRefundAnswer({ ...answer, status }, sent)).toBe(true);
    for (const data of [undefined, null, 'ok', {}, { amount_fen: 500 }])
      expect(isRefundAnswer(data, sent)).toBe(false);
  });

  it.each([
    { pay_refund_id: undefined },
    { pay_refund_id: '' },
    { out_refund_no: undefined },
    { target_type: 'pay_order' },
    { target_id: 'a-2' },
    { amount_fen: 501 },
    { amount_fen: '500' },
    { status: undefined },
    { status: 'UNKNOWN' },
  ])('[AC-F1-13d-U#4] 有一项不对就算读不懂：%j', (patch) => {
    expect(isRefundAnswer({ ...answer, ...patch }, sent)).toBe(false);
  });
});

// ---- the pages -----------------------------------------------------------------------------

const ORDER_ID = 'c1000000-0000-4000-8000-000000000001';
const ANOMALY_ID = 'c2000000-0000-4000-8000-000000000002';
const ORDER_PATH = `/admin/v1/pay-orders/${ORDER_ID}`;
const REFUND_PATH = `${ORDER_PATH}/refunds`;
const RESOLVE_PATH = `${ORDER_PATH}/resolve`;
const ANOMALIES_PATH = '/admin/v1/pay-anomalies';
const ANOMALY_REFUND_PATH = `${ANOMALIES_PATH}/${ANOMALY_ID}/refunds`;
const TRADE_NO = 'CHUNITSAMPLE0001';

const PAID: PayOrder = {
  pay_order_id: ORDER_ID,
  user_id: 'c3000000-0000-4000-8000-000000000003',
  biz_type: 'sample',
  biz_ref: 'sample-1',
  pay_channel: 'wechat_pay',
  out_trade_no: 'PUNITSAMPLE0001',
  channel_trade_no: TRADE_NO,
  amount_fen: 2500,
  refunded_fen: 0,
  status: 'PAID',
  closing: false,
  needs_manual: false,
  expire_at: '2026-12-01T10:30:00+08:00',
  paid_at: '2026-12-01T10:05:00+08:00',
  closed_at: null,
  created_at: '2026-12-01T10:00:00+08:00',
};
const MANUAL: PayOrder = {
  ...PAID,
  channel_trade_no: null,
  status: 'PENDING',
  needs_manual: true,
  paid_at: null,
};
const REFUND: PayRefund = {
  pay_refund_id: 'c4000000-0000-4000-8000-000000000004',
  target_type: 'pay_order',
  target_id: ORDER_ID,
  out_refund_no: 'RUNITSAMPLE0001',
  amount_fen: 500,
  reason_code: 'USER_REQUEST',
  note: null,
  status: 'PROCESSING',
  channel_refund_no: null,
  operator: 'c5000000-0000-4000-8000-000000000005',
  created_at: '2026-12-01T11:00:00+08:00',
  succeeded_at: null,
};
const ANOMALY_REFUND: PayRefund = {
  ...REFUND,
  target_type: 'pay_anomaly',
  target_id: ANOMALY_ID,
};
const ANOMALY: PayAnomaly = {
  pay_anomaly_id: ANOMALY_ID,
  pay_channel: 'wechat_pay',
  channel_trade_no: TRADE_NO,
  out_trade_no: null,
  pay_order_id: null,
  amount_fen: 990,
  refunded_fen: 0,
  status: 'open',
  created_at: '2026-12-01T10:00:00+08:00',
};

type Answer = (path: string) => Response | Promise<Response>;

function reply(code: number, data: unknown = null, status = code === 0 ? 200 : 400): Response {
  return Response.json({ code, msg: '测试', data, trace_id: 'test-trace' }, { status });
}
const accepted: Answer = (path) => reply(0, path === ANOMALY_REFUND_PATH ? ANOMALY_REFUND : REFUND);
const networkDown: Answer = () => {
  throw new TypeError('offline');
};
const changedBody: Answer = () => reply(20901, null, 409);
const running: Answer = () => reply(40901, null, 409);
const serverError: Answer = () => reply(50001, null, 500);
const emptyAcceptance: Answer = () => reply(0, null);
const timedOut: Answer = () => reply(50401, null, 504);
const refused: Answer = () => reply(20001, { fields: ['reason_code'] });
const amountRefused: Answer = () => reply(20001, { fields: ['amount_fen'] });
const limited: Answer = () => reply(42901, null, 429);
const unavailable: Answer = () => reply(50306, null, 503);
const denied: Answer = () => reply(10403, null, 403);
const conflicted: Answer = () => reply(20902, null, 409);

interface Sent {
  readonly path: string;
  readonly key: string | null;
  readonly body: string;
}

/** Answers the reads as they stand; each write takes the next scripted answer. */
function createServer(order: PayOrder, answers: Answer[] = []) {
  const state = { order, refunds: [] as PayRefund[], anomaly: ANOMALY, readFails: false };
  const sent: Sent[] = [];
  let reads = 0;
  let holding = false;
  const held: (() => void)[] = [];

  function read(path: string): Response {
    if (state.readFails) return reply(50001, null, 500);
    if (path === ORDER_PATH)
      return reply(0, { pay_order: state.order, refunds: state.refunds, query_attempts: [] });
    if (path === ANOMALIES_PATH)
      return reply(0, { items: [state.anomaly], page: 1, page_size: 20, total: 1 });
    return reply(0, { items: [], page: 1, page_size: 20, total: 0 });
  }

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    // The server finds an id in either case.
    const pathname = url.pathname.replace(ORDER_ID.toUpperCase(), ORDER_ID);
    if ((init?.method ?? 'GET') === 'GET') {
      reads += 1;
      if (holding) await new Promise<void>((resolve) => held.push(resolve));
      return read(pathname);
    }
    if (pathname === '/admin/v1/auth/step-up')
      return reply(0, { step_up_token: 'test-step-up', tier: 'totp', expire_at: null });
    sent.push({
      path: pathname,
      key: new Headers(init?.headers).get('Idempotency-Key'),
      body: typeof init?.body === 'string' ? init.body : '',
    });
    const answer = answers.shift();
    if (answer === undefined) throw new TypeError('unexpected write');
    return answer(pathname);
  };
  const dataProvider = createDataProvider({
    baseUrl: 'https://admin.example.test',
    fetch,
    getToken: () => 'test-admin-token',
    onError: () => {},
  });
  return {
    state,
    sent,
    dataProvider,
    reads: () => reads,
    hold: () => {
      holding = true;
    },
    held: () => held.length,
    /** Answers every held read with the state as it is now. */
    release: async () => {
      holding = false;
      await act(async () => {
        for (const go of held.splice(0)) go();
      });
    },
  };
}
type Server = ReturnType<typeof createServer>;

async function mount(server: Server, menuId: string): Promise<void> {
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
  await act(async () => {
    render(
      createAdminShell({
        router: 'memory',
        permissionsProvider: async () => ({
          isSuper: false,
          permissions: ['pay.view', 'pay.refund', 'pay.resolve'],
        }),
        account: { username: 'test-fin', displayName: 'test-fin' },
        environment: 'test',
        onLogout: () => {},
        initialRoute: { menuId },
        dataProvider: server.dataProvider,
      }),
    );
  });
}

async function click(element: HTMLElement): Promise<void> {
  await act(async () => {
    fireEvent.click(element);
  });
}
function dialogs(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('.ant-modal'));
}
/** Buttons named `name`: in the open dialog, or on the page outside it. */
function buttons(name: string, place: 'dialog' | 'page'): HTMLButtonElement[] {
  return Array.from(document.querySelectorAll('button')).filter(
    (node) =>
      node.textContent?.trim() === name &&
      (node.closest('.ant-modal') !== null) === (place === 'dialog'),
  );
}
async function press(name: string, place: 'dialog' | 'page'): Promise<void> {
  await waitFor(() => {
    expect(buttons(name, place)).toHaveLength(1);
    expect(buttons(name, place)[0]!.disabled).toBe(false);
  });
  await click(buttons(name, place)[0]!);
}

/** The two places that refund. */
const PLACES = [
  {
    place: '支付单详情',
    order: true,
    entry: t.detail.refundEntry,
    path: REFUND_PATH,
    texts: t.detail.unconfirmed,
  },
  {
    place: '异常收款',
    order: false,
    entry: t.anomalies.refundEntry,
    path: ANOMALY_REFUND_PATH,
    texts: t.anomalies.unconfirmed,
  },
] as const;
type Place = (typeof PLACES)[number];
const ANOMALIES = PLACES[1];

async function openPlace(server: Server, place: Place): Promise<void> {
  await mount(server, place.order ? `pay-orders/${ORDER_ID}` : 'pay-orders');
  if (!place.order) {
    const tab = Array.from(document.querySelectorAll<HTMLElement>('[role="tab"]')).find(
      (node) => node.textContent === t.tabs.anomalies,
    );
    await click(tab!);
  }
  await waitFor(() => expect(buttons(place.entry, 'page')).toHaveLength(1));
}
async function openRefund(place: Place): Promise<HTMLElement> {
  await press(place.entry, 'page');
  await waitFor(() => expect(dialogs()).toHaveLength(1));
  return dialogs()[0]!;
}
async function fillAndSubmit(modal: HTMLElement): Promise<void> {
  await act(async () => {
    fireEvent.change(within(modal).getByPlaceholderText(t.refund.amountPlaceholder), {
      target: { value: '5.00' },
    });
    fireEvent.mouseDown(within(modal).getByRole('combobox'));
  });
  const reason = refundReasonLabel('USER_REQUEST');
  const option = Array.from(
    document.querySelectorAll<HTMLElement>('.ant-select-item-option-content'),
  ).find((node) => node.textContent === reason);
  await click(option!);
  await press(t.refund.submit, 'dialog');
}
async function cancel(): Promise<void> {
  await press(t.refund.cancel, 'dialog');
  await waitFor(() => expect(dialogs()).toEqual([]));
}

describe.each(PLACES)('$place 退款', (place) => {
  it('[AC-F1-13d-U#5] 20901 之后本对话框不能再提交：提交按钮不可用，再按也不发请求', async () => {
    const server = createServer(PAID, [changedBody]);
    await openPlace(server, place);
    const modal = await openRefund(place);
    await fillAndSubmit(modal);
    await waitFor(() => expect(modal.textContent).toContain(place.texts.changed));
    const [submit] = buttons(t.refund.submit, 'dialog');
    expect(submit!.disabled).toBe(true);
    await click(submit!);
    expect(server.sent).toHaveLength(1);
  });

  it.each([
    { name: '50001', answer: serverError, says: place.texts.unknown },
    { name: '50401', answer: timedOut, says: place.texts.unknown },
    { name: '40901', answer: running, says: t.refund.running },
    { name: '网络错误', answer: networkDown, says: place.texts.unknown },
    { name: '受理应答没有内容', answer: emptyAcceptance, says: place.texts.unknown },
  ])(
    '[AC-F1-13d-U#6] $name 之后留在对话框里提示未确认，再提交沿用原键与请求体',
    async ({ answer, says }) => {
      const server = createServer(PAID, [answer, accepted]);
      await openPlace(server, place);
      const modal = await openRefund(place);
      await fillAndSubmit(modal);
      await waitFor(() => expect(modal.textContent).toContain(says));
      expect(modal.textContent).not.toContain(t.refund.failed);
      await press(t.refund.submit, 'dialog');
      await waitFor(() => expect(dialogs()).toEqual([]));
      const [first, second] = server.sent;
      expect(server.sent).toHaveLength(2);
      expect(first!.path).toBe(place.path);
      expect(first!.key).toBeTruthy();
      expect(second).toEqual(first);
    },
  );

  it.each([
    { name: '没有提交过', answers: [] },
    { name: '被明确拒绝', answers: [refused] },
    { name: '结果未知', answers: [serverError] },
  ])(
    '[AC-F1-13d-U#7] $name、取消后：重新读取完成之前退款入口不可用，读完按最新金额重开',
    async ({ answers }) => {
      const server = createServer(PAID, answers);
      const submits = answers.length;
      await openPlace(server, place);
      const modal = await openRefund(place);
      if (submits > 0) {
        await fillAndSubmit(modal);
        await waitFor(() => expect(server.sent).toHaveLength(submits));
      }
      const before = server.reads();
      server.hold();
      await cancel();
      expect(server.reads()).toBe(before + 1);
      const [entry] = buttons(place.entry, 'page');
      expect(entry!.disabled).toBe(true);
      await click(entry!);
      expect(dialogs()).toEqual([]);

      server.state.refunds = [REFUND];
      server.state.anomaly = { ...ANOMALY, refunded_fen: 500 };
      await server.release();
      const again = await openRefund(place);
      expect(again.textContent).toContain(
        `${t.refund.refundable} ${place.order ? '¥20.00' : '¥4.90'}`,
      );
      expect(server.sent).toHaveLength(submits);
    },
  );

  it('[AC-F1-13d-U#8] 取消后重新读取失败：没有退款入口，按【重试】读到之后才能重开', async () => {
    const server = createServer(PAID, [serverError]);
    await openPlace(server, place);
    await fillAndSubmit(await openRefund(place));
    await waitFor(() => expect(server.sent).toHaveLength(1));
    server.state.readFails = true;
    await cancel();
    await waitFor(() => expect(buttons(componentsTexts.listState.retry, 'page')).toHaveLength(1));
    expect(buttons(place.entry, 'page')).toEqual([]);

    server.state.readFails = false;
    await press(componentsTexts.listState.retry, 'page');
    await openRefund(place);
    expect(server.sent).toHaveLength(1);
  });
});

/** An earlier submit is still not known to be accepted, and where to check it. */
const EARLIER = {
  order: /此前的提交仍未确认是否已受理，请先核对退款记录/,
  anomaly: /此前的提交仍未确认是否已受理，请先到支付渠道的商户后台核对/,
};
const SAYS_FAILED = /失败/;

describe.each(PLACES)('$place 同一对话框里先结果未知、再收到别的答复', (place) => {
  const earlier = place.order ? EARLIER.order : EARLIER.anomaly;

  it.each([
    { name: '42901', answer: limited, resend: true },
    { name: '50306', answer: unavailable, resend: true },
    { name: '20001 [reason_code]', answer: refused, resend: true },
    { name: '20001 [amount_fen]', answer: amountRefused, resend: true },
    { name: '40901', answer: running, resend: true },
    { name: '10403', answer: denied, resend: false },
  ])(
    '[AC-F1-13d-U#14] $name：留在对话框里，仍说明此前的提交未确认、先核对，不说成失败',
    async ({ answer, resend }) => {
      const server = createServer(PAID, [networkDown, answer]);
      await openPlace(server, place);
      const modal = await openRefund(place);
      await fillAndSubmit(modal);
      await waitFor(() => expect(server.sent).toHaveLength(1));
      expect(modal.textContent).not.toMatch(earlier);
      await press(t.refund.submit, 'dialog');
      await waitFor(() => expect(server.sent).toHaveLength(2));
      await waitFor(() => expect(modal.textContent).toMatch(earlier));
      expect(modal.textContent).not.toMatch(SAYS_FAILED);
      expect(modal.textContent).not.toContain(t.refund.amountRejected);
      expect(buttons(t.refund.submit, 'dialog')[0]!.disabled).toBe(!resend);
      expect(server.sent[1]).toEqual(server.sent[0]);
    },
  );

  it('[AC-F1-13d-U#15] 20902：对话框关闭，页面提示里仍说明此前的提交未确认、先核对', async () => {
    const server = createServer(PAID, [networkDown, conflicted]);
    await openPlace(server, place);
    await fillAndSubmit(await openRefund(place));
    await waitFor(() => expect(server.sent).toHaveLength(1));
    await press(t.refund.submit, 'dialog');
    await waitFor(() => expect(dialogs()).toEqual([]));
    expect(document.body.textContent).toMatch(earlier);
  });

  it('[AC-F1-13d-U#16] 没有过结果未知时，金额被拒与 20902 照旧提示，不提此前的提交', async () => {
    const server = createServer(PAID, [amountRefused, conflicted]);
    await openPlace(server, place);
    const modal = await openRefund(place);
    await fillAndSubmit(modal);
    await waitFor(() => expect(modal.textContent).toContain(t.refund.amountRejected));
    expect(modal.textContent).not.toContain('此前的提交');
    await press(t.refund.submit, 'dialog');
    await waitFor(() => expect(dialogs()).toEqual([]));
    expect(document.body.textContent).toContain(
      place.order ? t.detail.conflict : t.anomalies.conflict,
    );
    expect(document.body.textContent).not.toContain('此前的提交');
  });
});

it.each([
  { name: '网络错误', answer: networkDown },
  { name: '20901', answer: changedBody },
])(
  '[AC-F1-13d-U#17] 异常收款收到 $name：叫人到支付渠道的商户后台核对，不提本页没有的退款记录',
  async ({ answer }) => {
    const server = createServer(PAID, [answer]);
    await openPlace(server, ANOMALIES);
    const modal = await openRefund(ANOMALIES);
    await fillAndSubmit(modal);
    await waitFor(() => expect(modal.textContent).toContain('先到支付渠道的商户后台核对'));
    expect(modal.textContent).not.toContain('退款记录');
  },
);

it('[AC-F1-13d-U#23] 地址里的支付单号是大写：应答用规范写法，照样算受理', async () => {
  const server = createServer(PAID, [accepted]);
  await mount(server, `pay-orders/${ORDER_ID.toUpperCase()}`);
  await fillAndSubmit(await openRefund(PLACES[0]));
  await waitFor(() => expect(dialogs()).toEqual([]));
  expect(server.sent).toHaveLength(1);
});

describe('异常收款重开前的核对提示', () => {
  const warned = (modal: HTMLElement): boolean =>
    modal.textContent?.includes(t.anomalies.repeatWarning) === true;

  it.each([
    { name: '20901', answers: [changedBody] },
    { name: '40901', answers: [running] },
    { name: '50401', answers: [timedOut] },
    { name: '受理应答没有内容', answers: [emptyAcceptance] },
    { name: '结果未知后又被明确拒绝', answers: [networkDown, refused] },
  ])('[AC-F1-13d-U#9] $name：重开提示核对，之后每次重开都在', async ({ answers }) => {
    const count = answers.length;
    const server = createServer(PAID, answers);
    await openPlace(server, ANOMALIES);
    const modal = await openRefund(ANOMALIES);
    expect(warned(modal)).toBe(false);
    await fillAndSubmit(modal);
    await waitFor(() => expect(server.sent).toHaveLength(1));
    if (count > 1) await press(t.refund.submit, 'dialog');
    await waitFor(() => expect(server.sent).toHaveLength(count));
    await cancel();
    expect(warned(await openRefund(ANOMALIES))).toBe(true);
    await cancel();
    expect(warned(await openRefund(ANOMALIES))).toBe(true);
  });

  it('[AC-F1-13d-U#10] 结果未知后离开页面再回来：重开仍提示核对', async () => {
    const server = createServer(PAID, [networkDown]);
    await openPlace(server, ANOMALIES);
    await fillAndSubmit(await openRefund(ANOMALIES));
    await waitFor(() => expect(server.sent).toHaveLength(1));
    await cancel();
    cleanup();
    await openPlace(server, ANOMALIES);
    expect(warned(await openRefund(ANOMALIES))).toBe(true);
  });

  it.each([
    { name: '只被明确拒绝', answers: [refused], retry: false },
    { name: '结果未知后在同一对话框得到受理', answers: [networkDown, accepted], retry: true },
  ])('[AC-F1-13d-U#11] $name：重开不提示', async ({ answers, retry }) => {
    const server = createServer(PAID, answers);
    await openPlace(server, ANOMALIES);
    await fillAndSubmit(await openRefund(ANOMALIES));
    await waitFor(() => expect(server.sent).toHaveLength(1));
    if (retry) {
      await press(t.refund.submit, 'dialog');
      await waitFor(() => expect(dialogs()).toEqual([]));
    } else await cancel();
    expect(warned(await openRefund(ANOMALIES))).toBe(false);
  });

  it('[AC-F1-13d-U#18] 受理应答在离开页面之后才到，没有人看到：重开仍提示核对', async () => {
    let answer: (response: Response) => void = () => {};
    const late = new Promise<Response>((resolve) => {
      answer = resolve;
    });
    const server = createServer(PAID, [() => late]);
    await openPlace(server, ANOMALIES);
    await fillAndSubmit(await openRefund(ANOMALIES));
    await waitFor(() => expect(server.sent).toHaveLength(1));
    cleanup();
    await openPlace(server, ANOMALIES);
    expect(warned(await openRefund(ANOMALIES))).toBe(true);
    await cancel();
    await act(async () => {
      answer(reply(0, ANOMALY_REFUND));
      // Lets the data layer read the body before the page is opened again.
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(warned(await openRefund(ANOMALIES))).toBe(true);
    expect(server.sent).toHaveLength(1);
  });

  describe('浏览器刷新之后（页面内存清空，本标签页的标记还在）', () => {
    const ACCOUNT = 'c6000000-0000-4000-8000-000000000006';
    /** A reload: another data provider, so nothing kept in the page's memory is found again. */
    async function reloaded(answers: Answer[] = []): Promise<Server> {
      cleanup();
      const server = createServer(PAID, answers);
      await openPlace(server, ANOMALIES);
      return server;
    }
    async function submitted(answers: Answer[]): Promise<Server> {
      const server = createServer(PAID, answers);
      await openPlace(server, ANOMALIES);
      await fillAndSubmit(await openRefund(ANOMALIES));
      await waitFor(() => expect(server.sent).toHaveLength(1));
      return server;
    }

    it('[AC-F1-13d-U#19] 结果未知后刷新：同一账号重开仍提示核对，换账号不提示', async () => {
      signedIn.account = ACCOUNT;
      await submitted([networkDown]);
      await cancel();
      await reloaded();
      expect(warned(await openRefund(ANOMALIES))).toBe(true);
      signedIn.account = 'c7000000-0000-4000-8000-000000000007';
      await reloaded();
      expect(warned(await openRefund(ANOMALIES))).toBe(false);
    });

    it('[AC-F1-13d-U#20] 还没有应答就刷新：重开仍提示核对', async () => {
      signedIn.account = ACCOUNT;
      await submitted([() => new Promise<Response>(() => {})]);
      await reloaded();
      expect(warned(await openRefund(ANOMALIES))).toBe(true);
    });

    it('[AC-F1-13d-U#21] 刷新后另一笔得到受理，不说明刷新前那笔：再开仍提示', async () => {
      signedIn.account = ACCOUNT;
      await submitted([networkDown]);
      await cancel();
      await reloaded([accepted]);
      await fillAndSubmit(await openRefund(ANOMALIES));
      await waitFor(() => expect(dialogs()).toEqual([]));
      await reloaded();
      expect(warned(await openRefund(ANOMALIES))).toBe(true);
    });

    it.each([
      { name: '受理', answer: accepted, closed: true },
      { name: '明确拒绝', answer: refused, closed: false },
    ])('[AC-F1-13d-U#22] 得到$name：不留标记，刷新后不提示', async ({ answer, closed }) => {
      signedIn.account = ACCOUNT;
      await submitted([answer]);
      if (closed) await waitFor(() => expect(dialogs()).toEqual([]));
      else await cancel();
      expect(window.sessionStorage).toHaveLength(0);
      await reloaded();
      expect(warned(await openRefund(ANOMALIES))).toBe(false);
    });
  });

  it('[AC-F1-13d-U#12] 结果未知后又收到「不存在」：不说成未发起退款', async () => {
    const missing: Answer = () => reply(20001, { fields: ['pay_anomaly_id'] });
    const server = createServer(PAID, [networkDown, missing]);
    await openPlace(server, ANOMALIES);
    await fillAndSubmit(await openRefund(ANOMALIES));
    await waitFor(() => expect(server.sent).toHaveLength(1));
    await press(t.refund.submit, 'dialog');
    await waitFor(() =>
      expect(document.body.textContent).toContain(t.refund.missingAnomalyUnknown),
    );
    expect(document.body.textContent).not.toContain(t.refund.missingAnomaly);
  });
});

it.each([
  { name: '50001', answer: serverError },
  { name: '50401', answer: timedOut },
  { name: '40901', answer: running },
  { name: '网络错误', answer: networkDown },
])(
  '[AC-F1-13d-U#13] 立即查询收到 $name：提示未确认，不重发；重新读取完成之前【立即查询】不可用',
  async ({ answer }) => {
    const server = createServer(MANUAL, [answer]);
    await mount(server, `pay-orders/${ORDER_ID}`);
    await press(t.detail.resolveEntry, 'page');
    await waitFor(() => expect(dialogs()).toHaveLength(1));
    server.hold();
    await act(async () => {
      fireEvent.change(within(dialogs()[0]!).getByLabelText(stepUpTexts.totp.label), {
        target: { value: '246810' },
      });
    });
    await press(stepUpTexts.submit, 'dialog');
    await waitFor(() => expect(document.body.textContent).toContain(t.resolve.unknown));
    expect(document.body.textContent).not.toContain(t.resolve.failed);
    expect(server.held()).toBe(1);
    expect(buttons(t.detail.resolveEntry, 'page')[0]!.disabled).toBe(true);
    expect(document.body.textContent).toContain(t.detail.rereading);
    await server.release();
    await waitFor(() => expect(buttons(t.detail.resolveEntry, 'page')[0]!.disabled).toBe(false));
    expect(server.sent.map((request) => request.path)).toEqual([RESOLVE_PATH]);
  },
);
