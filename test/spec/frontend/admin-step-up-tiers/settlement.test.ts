// @vitest-environment jsdom
import { expect, it } from 'vitest';
import * as close from '../admin-recon/fixtures.ts';
import { CLOSE_ENTRY, reasonDialog } from '../admin-recon/helpers.ts';
import * as blacklist from '../admin-recon-blacklist-clawback/fixtures.ts';
import * as recon from '../admin-recon-writeoff/fixtures.ts';
import {
  ADMIN,
  BILL,
  billPath,
  bills,
  confirmPath,
  supplementPath,
} from '../admin-settle-bills-write/fixtures.ts';
import {
  dialog,
  field,
  fill,
  ok,
  page,
  press,
  type Call,
} from '../admin-two-factor-optional/helpers.ts';
import { smsOnly } from './factors.ts';

const note = '已复核原始记录';

function difference(item: recon.DiffDetail, path: string, result: object) {
  const { handler_id, updated_at, resolution, ...row } = item;
  return (call: Call) => {
    if (call.path === recon.LIST) return page([row], call.url);
    if (call.path === recon.detailPath(item.recon_diff_id)) {
      return ok({ ...row, handler_id, updated_at, resolution });
    }
    if (call.path === path) return ok(result);
    return undefined;
  };
}

async function detail() {
  await press(/^详\s*情$/);
  await dialog('差错单详情');
}

async function decide(entry: RegExp, title: RegExp) {
  await press(entry, await dialog('差错单详情'));
  const box = await dialog(title);
  await fill(await field(box, /备注/), note);
  return box;
}

it('[AC-F1-08czr#22] 月结立即执行，只开短信时按本人方式提交', async () => {
  const bill = bills().find((row) => row.bill_id === BILL.issued)!;
  const path = confirmPath(bill.bill_id);
  const body = await smsOnly({
    tier: 'none',
    route: `/settle-bills/${bill.bill_id}`,
    path,
    reply: (call) => {
      if (call.path === billPath(bill.bill_id)) return ok(bill);
      if (call.path !== path) return undefined;
      const batches = bill.batches.map((batch) => ({
        ...batch,
        status: 'CONFIRMED',
        settle_mode: 'IMMEDIATE',
        confirmed_by: ADMIN.caller,
        confirmed_at: '2026-10-07T10:00:00+08:00',
        row_version: batch.row_version + 1,
      }));
      return ok({ ...bill, status: 'settling', draft_batch_count: 0, batches });
    },
    open: async () => {
      await press('确认立即执行');
      return dialog(/确认立即执行/);
    },
  });
  const expected = bill.batches.map((batch) => ({
    batch_id: batch.batch_id,
    expected_row_version: batch.row_version,
  }));
  expect(body).toEqual({ settle_mode: 'IMMEDIATE', expected_batches: expected });
});

it('[AC-F1-08czr#23] 月结补充批次，只开短信时按本人方式提交', async () => {
  const bill = bills().find((row) => row.bill_id === BILL.settled)!;
  const path = supplementPath(bill.bill_id);
  const body = await smsOnly({
    tier: 'none',
    route: `/settle-bills/${bill.bill_id}`,
    path,
    reply: (call) => {
      if (call.path === billPath(bill.bill_id)) return ok(bill);
      if (call.path !== path) return undefined;
      return ok({ bill_id: bill.bill_id, platform: 'taobao', outcome: 'generated', batch_ids: [] });
    },
    open: async () => {
      await press('发起补充批次');
      const box = await dialog(/发起补充批次/);
      expect(box.textContent).toMatch(/淘宝|taobao/i);
      return box;
    },
    submit: '确认发起',
  });
  expect(body).toEqual({ platform: 'taobao' });
});

it('[AC-F1-08czr#24] 对账差错核销，只开短信时按本人方式提交', async () => {
  const item = recon.diffs().find((diff) => diff.recon_diff_id === recon.ID.late)!;
  const path = recon.writeOffPath(item.recon_diff_id);
  const body = await smsOnly({
    tier: 'none',
    route: '/recon',
    path,
    reply: difference(item, path, {
      recon_diff: {
        ...item,
        status: 'written_off',
        handler_id: recon.SELF,
        closed_at: recon.NOW,
        updated_at: recon.NOW,
        resolution: { ...item.resolution, note },
      },
      withdrawal: {
        withdrawal_id: recon.WITHDRAWAL[recon.ID.late],
        status: 'PAID_API',
        paid_at: recon.BILL_PAID_AT,
        channel_order_id: '20261020110070001502110012345678',
      },
      released_hold_count: recon.HOLDS[recon.ID.late],
    }),
    prepare: detail,
    open: () => decide(/^核\s*销$/, /核销差错单/),
    submit: '确认核销',
  });
  expect(body).toEqual({ expected_withdrawal_status: 'APPROVED', note });
});

it('[AC-F1-08czr#25] 黑名单追回，只开短信时按本人方式提交', async () => {
  const item = blacklist.diffs().find((diff) => diff.recon_diff_id === blacklist.ID.open)!;
  const path = blacklist.clawbackPath(item.recon_diff_id);
  const body = await smsOnly({
    tier: 'none',
    route: '/recon',
    path,
    reply: difference(item, path, {
      recon_diff: {
        ...item,
        status: 'adjusted',
        handler_id: blacklist.SELF,
        closed_at: blacklist.NOW,
        updated_at: blacklist.NOW,
        resolution: { ...item.resolution, note },
      },
      clawed_back_fen: blacklist.CLAWED[blacklist.ID.open],
      rebate_status_after: 'CLAWED_BACK',
    }),
    prepare: detail,
    open: () => decide(/^确认扣回$/, /确认扣回（黑名单复核）/),
    submit: '确认扣回',
  });
  expect(body).toEqual({ note });
});

it('[AC-F1-08czr#34] 关闭会解冻的差错单收到 10003，只开短信时自动发一次码，原键原体重发', async () => {
  const item = close.diffs().find((diff) => diff.recon_diff_id === close.ID.channel)!;
  const path = close.closePath(item.recon_diff_id);
  const reason = '通道账单已核对，解除提现冻结';
  const body = await smsOnly({
    tier: 'sudo',
    replayKey: 'required',
    route: '/recon',
    path,
    reply: difference(item, path, {
      recon_diff: {
        ...item,
        status: 'closed',
        handler_id: close.SELF,
        closed_at: close.NOW,
        updated_at: close.NOW,
        resolution: { reason },
      },
      released_hold_count: close.HOLDS[item.recon_diff_id],
    }),
    prepare: detail,
    open: async () => {
      await press(CLOSE_ENTRY, await dialog('差错单详情'));
      const box = await reasonDialog();
      await fill(await field(box, /原因/), reason);
      return box;
    },
    submit: '确认关闭',
  });
  expect(body).toEqual({ reason });
});
