// @vitest-environment jsdom
import { screen, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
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
import { pendingRows, open } from '../admin-withdrawal-batch-approve/helpers.ts';
import {
  APPROVE,
  ID,
  REJECT,
  SUBMIT,
  choose,
  detailPath,
  fixture,
} from '../admin-withdrawal-review/helpers.ts';
import { REVIEWER } from '../admin-withdrawals/fixtures.ts';
import {
  click,
  dialog,
  ok,
  press,
  tab,
  visible,
  type Call,
} from '../admin-two-factor-optional/helpers.ts';
import { smsOnly } from './factors.ts';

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

it('[AC-F1-08czr#14] 结果未知单立即查询，只开短信时按本人方式提交', async () => {
  const body = await smsOnly({
    tier: 'none',
    route: `${LIST}/${WID}`,
    path: QUERY,
    reply: unknown,
    open: () => press('立即查询'),
  });
  expect(body).toEqual({});
});

it('[AC-F1-08czr#15] 结果未知单人工处置，只开短信时按本人方式提交', async () => {
  const body = await smsOnly({
    tier: 'none',
    route: `${LIST}/${WID}`,
    path: RESOLVE,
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

it('[AC-F1-08czr#17] 批量自动打款，只开短信时按本人方式提交', async () => {
  const body = await smsOnly({
    tier: 'strict',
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

it('[AC-F1-08czr#18] 打款队列单笔执行，只开短信时按本人方式提交', async () => {
  const body = await smsOnly({
    tier: 'strict',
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

it('[AC-F1-08czr#19] 提现详情执行打款，只开短信时按本人方式提交', async () => {
  const body = await smsOnly(
    {
      tier: 'strict',
      route: SINGLE,
      path: BATCHES,
      reply: payout([first]),
      open: () => execute('执行打款', /执行打款确认/),
    },
    true,
  );
  expect(body).toEqual({ withdrawal_ids: [QID.approvedA] });
});

it('[AC-F1-08czr#20] 提现审核批量通过收到 10003，只开短信时自动发一次码再提交原两单', async () => {
  const rows = pendingRows().slice(0, 2);
  const read = payout(rows);
  const body = await smsOnly({
    tier: 'sudo',
    replayKey: 'required',
    route: LIST,
    path: APPROVE,
    reply: (call) => {
      if (call.path !== APPROVE) return read(call);
      const items = rows.map(({ withdrawal_id }) => ({
        withdrawal_id,
        result: 'approved',
        reason: null,
      }));
      return ok({ items });
    },
    prepare: async () => {
      for (const row of rows) await select(row.out_biz_no);
    },
    open,
    submit: '确认通过',
  });
  expect(body).toEqual({ withdrawal_ids: rows.map((row) => row.withdrawal_id) });
});

it('[AC-F1-08czr#21] 提现驳回收到 10003，只开短信时自动发一次码再提交原原因', async () => {
  const body = await smsOnly({
    tier: 'sudo',
    replayKey: 'required',
    route: `${LIST}/${ID.pending}`,
    path: REJECT,
    reply: ({ path }) => {
      if (path === detailPath(ID.pending)) return ok(fixture());
      if (path !== REJECT) return undefined;
      return ok({
        withdrawal_id: ID.pending,
        status: 'REJECTED',
        reject_reason_code: 'OTHER',
        reviewer_id: REVIEWER,
        reviewed_at: '2026-11-14T10:00:00+08:00',
      });
    },
    open: async () => {
      await press(/^驳\s*回$/);
      const box = await dialog(/驳回/);
      await choose(box, 'OTHER');
      return box;
    },
    submit: SUBMIT,
  });
  expect(body).toEqual({ reason_code: 'OTHER' });
});
