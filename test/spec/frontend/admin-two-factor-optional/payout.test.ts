// @vitest-environment jsdom
import { act, screen, waitFor, within } from '@testing-library/react';
import { formatFen, parseFen } from '@couli/money';
import { afterEach, expect, it, vi } from 'vitest';
import { BATCHES, executed } from '../admin-payout-execute/fixtures.ts';
import {
  ALL,
  QID,
  QNO,
  createPayoutServer,
  queueSamples,
  type Withdrawal,
} from '../admin-payouts-readonly/fixtures.ts';
import {
  DETAIL,
  NUMBER,
  ORDER_ID,
  PAID_AT_SENT,
  PAID_BODY,
  QUERY,
  RESOLVE,
  WID,
  fillPaid,
  querySubmitted,
  unknownPayout,
} from '../admin-withdrawal-unknown-resolve/helpers.ts';
import {
  PASS,
  PERMISSIONS,
  VERIFY,
  challenge,
  click,
  compare,
  dialog,
  error,
  expectNoVerification,
  expectStableWrites,
  field,
  fill,
  mount,
  ok,
  operator,
  otp,
  press,
  tab,
  verify,
  visible,
  type Call,
} from './helpers.ts';

afterEach(() => {
  vi.useRealTimers();
});

const MANUAL = '/admin/v1/withdrawals/batch-manual-paid';
const LIST = '/withdrawals';
const SINGLE = `${LIST}/${QID.approvedA}`;
const approved = queueSamples().filter((item) =>
  [QID.approvedA, QID.approvedB].some((id) => item.withdrawal_id === id),
);
const first = approved[0]!;

function payout(rows: Withdrawal[]) {
  const server = createPayoutServer({ withdrawals: rows, permissions: ALL });
  return ({ path, url, headers, method }: Call) => {
    if (path === BATCHES) {
      const paying = rows.map((row) => row.withdrawal_id);
      return ok(executed(paying, []));
    }
    if (path === MANUAL) {
      const items = [{ withdrawal_id: QID.approvedA, result: 'paid', reason: null }];
      return ok({ items });
    }
    if (method === 'GET') return server.fetch(url.href, { headers });
    return undefined;
  };
}

async function select(number: string) {
  const box = await visible(() => {
    const lines = screen.queryAllByRole('row');
    const line = lines.find((row) => row.textContent?.includes(number));
    return line && within(line).queryByRole('checkbox');
  }, number);
  await click(box);
  await waitFor(() => expect((box as HTMLInputElement).checked).toBe(true));
}

async function execute(entry: string, title: RegExp) {
  await press(entry);
  const box = await dialog(title);
  expect(box.textContent).toContain(QNO.approvedA);
  return box;
}

it('[AC-F1-08czm#18] 批量自动打款只确认一次，取消不写，免验与动态码提交相同两单', async () => {
  const body = await compare({
    route: LIST,
    path: BATCHES,
    reply: payout(approved),
    prepare: async () => {
      await select(QNO.approvedA);
      await select(QNO.approvedB);
    },
    open: async () => {
      const box = await execute('批量自动打款', /批量自动打款确认/);
      expect(box.textContent).toContain(QNO.approvedB);
      return box;
    },
  });
  expect(body).toEqual({ withdrawal_ids: [QID.approvedA, QID.approvedB] });
});

it('[AC-F1-08czm#19] 打款队列选择单笔执行，免验只需原确认，取消不提交', async () => {
  const body = await compare({
    route: LIST,
    path: BATCHES,
    reply: payout([first]),
    prepare: async () => {
      await tab(/打款队列/);
      await select(QNO.approvedA);
    },
    open: () => execute('执行所选', /执行打款确认/),
  });
  expect(body).toEqual({ withdrawal_ids: [QID.approvedA] });
});

it('[AC-F1-08czm#20] 提现详情执行单笔打款，免验只需原确认，取消不提交', async () => {
  const body = await compare({
    route: SINGLE,
    path: BATCHES,
    reply: payout([first]),
    open: () => execute('执行打款', /执行打款确认/),
  });
  expect(body).toEqual({ withdrawal_ids: [QID.approvedA] });
});

async function manual(detail: boolean) {
  // 手动录入页还会用系统日期校验实付时间。只固定日期，保留组件和断言的正常调度。
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-14T11:00:00+08:00') });
  return compare({
    route: detail ? SINGLE : LIST,
    path: MANUAL,
    allowDirectWrite: true,
    reply: payout([first]),
    prepare: async () => {
      if (!detail) await select(QNO.approvedA);
    },
    open: async () => {
      const name = detail ? '手动成功' : '批量手动打款';
      await press(name);
      const box = await dialog(new RegExp(name));
      await fill(await field(box, '通道流水号'), 'Serial-0110-Aa');
      await fill(await field(box, '实付时间'), '2026-11-14 10:00:00');
      await fill(await field(box, '实付金额（元）'), formatFen(parseFen(first.net_fen)));
      return box;
    },
    submit: '确认录入',
  });
}

const recorded = {
  items: [
    {
      withdrawal_id: first.withdrawal_id,
      channel_order_id: 'Serial-0110-Aa',
      paid_fen: first.net_fen,
    },
  ],
};

it('[AC-F1-08czm#21] 列表人工录入已打款，免验只确认录入，取消不写', async () => {
  expect(await manual(false)).toMatchObject(recorded);
});

it('[AC-F1-08czm#22] 详情手动成功免验只确认录入，取消不写', async () => {
  expect(await manual(true)).toMatchObject(recorded);
});

function unknown({ path }: Call) {
  if (path === DETAIL) return ok(unknownPayout());
  if (path === QUERY) return querySubmitted();
  if (path === RESOLVE) {
    return ok({
      withdrawal_id: WID,
      status: 'PAID_API',
      manual_resolution: 'paid',
      channel_order_id: ORDER_ID,
      paid_at: PAID_AT_SENT,
    });
  }
  return undefined;
}

it('[AC-F1-08czm#23] 结果未知单立即查询，免验显示操作和单号，取消不查，确认只查一次', async () => {
  const body = await compare({
    route: `${LIST}/${WID}`,
    path: QUERY,
    allowDirectWrite: true,
    reply: unknown,
    open: () => press('立即查询'),
    operation: '提现结果立即查询',
    impact: NUMBER,
  });
  expect(body).toEqual({});
});

it('[AC-F1-08czm#24] 结果未知单人工处置，免验保留原处置确认和凭证内容', async () => {
  const body = await compare({
    route: `${LIST}/${WID}`,
    path: RESOLVE,
    allowDirectWrite: true,
    reply: unknown,
    open: async () => {
      await press('人工处置');
      const box = await dialog(/人工处置/);
      await fillPaid(box);
      return box;
    },
    submit: '确认处置',
  });
  expect(body).toEqual(PAID_BODY);
});

it('[AC-F1-08czm#61] 详情免验打款收到 10003，验证后才带令牌按原请求体和幂等键重发一次', async () => {
  const gate = Promise.withResolvers<Response>();
  const reply = payout([first]);
  let attempts = 0;
  const app = await mount(SINGLE, (call) => {
    if (call.path === PERMISSIONS) return ok(operator(true));
    if (call.path === BATCHES && call.method === 'POST') {
      attempts++;
      if (attempts === 1) return gate.promise;
      if (attempts > 2 || call.token !== PASS) return error(403, 10403);
    }
    return reply(call);
  });
  const writes = () =>
    app.calls.filter((call) => call.method !== 'GET' && !call.path.startsWith(VERIFY));
  const box = await execute('执行打款', /执行打款确认/);
  expect(writes()).toEqual([]);
  await press('确认执行', box);
  expectNoVerification(app);
  await waitFor(() => expect(writes()).toHaveLength(1));
  const initial = writes()[0]!;
  expect(initial).toMatchObject({ path: BATCHES, method: 'POST', token: null });
  expect(initial.body).toStrictEqual({ withdrawal_ids: [QID.approvedA] });
  const key = initial.headers.get('Idempotency-Key');
  expect(key ?? '').toMatch(/\S/);
  expectNoVerification(app);

  await act(async () => {
    gate.resolve(challenge());
  });
  await visible(otp, '打款收到 10003 后要求动态码');
  await expectStableWrites(writes);
  expect(app.verification()).toEqual([]);
  await verify(app);
  await expectStableWrites(writes, 2);
  const replay = writes()[1]!;
  expect(replay).toMatchObject({ path: BATCHES, method: 'POST', token: PASS });
  expect(replay.body).toStrictEqual(initial.body);
  expect(replay.headers.get('Idempotency-Key')).toBe(key);
  expect(app.verification()).toHaveLength(1);
});
