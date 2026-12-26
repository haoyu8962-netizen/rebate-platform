// @vitest-environment jsdom
import { waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  BATCH,
  BILL,
  batch,
  billOf,
  billPath,
  createServer,
  failure,
  ok,
  rejected,
  supplementPath,
} from '../admin-settle-bills-write/fixtures.ts';
import {
  ENTRY,
  FLOW_TIMEOUT,
  batchRows,
  choosePlatform,
  click,
  confirmation,
  confirmations,
  open,
  openDetail,
  pageEntry,
  settled,
  submitThroughStepUp,
} from '../admin-settle-bills-write/helpers.ts';

it.each([
  { result: '结果未知', answer: () => failure(50001) },
  { result: '还有待确认批次', answer: () => rejected(['bill_id'], 'pending_draft') },
])(
  '[AC-F1-08czl#3] 补充批次 $result，关窗后重读同月账单并显示最新批次',
  async ({ answer }) => {
    const id = BILL.settled;
    const server = createServer(undefined, { writes: ['supplement'] });
    server.once('POST', supplementPath(id), answer);
    await openDetail(server, id);
    const dialog = await open(await pageEntry(ENTRY.supplement));
    await choosePlatform(dialog, 'taobao', /淘宝/);
    await submitThroughStepUp(server, dialog, 'supplement');
    const returned = await confirmation();
    expect(server.writes('supplement')[0]!.body).toEqual({ platform: 'taobao' });
    expect(batchRows(BATCH.created)).toHaveLength(0);

    // 关窗后读到服务器上的待确认批次，不能继续展示旧的已结算账单。
    const bill = billOf(server, id);
    const pending = batch({
      batch_id: BATCH.created,
      platform: 'taobao',
      kind: 'supplement',
      status: 'DRAFT',
      order_count: 2,
      created_at: '2026-08-05T09:00:00+08:00',
    });
    server.once('GET', billPath(id), () =>
      ok({
        ...bill,
        status: 'issued',
        batch_count: bill.batches.length + 1,
        draft_batch_count: 1,
        batches: [...bill.batches, pending],
      }),
    );
    const before = server.billReads(id).length;
    await click(within(returned).getByRole('button', { name: /^取\s*消$/ }));
    await settled(server);
    expect(confirmations()).toHaveLength(0);
    expect(server.billReads(id)).toHaveLength(before + 1);
    await waitFor(() => expect(batchRows(BATCH.created)).toHaveLength(1));
    expect(server.writes('supplement')).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);
