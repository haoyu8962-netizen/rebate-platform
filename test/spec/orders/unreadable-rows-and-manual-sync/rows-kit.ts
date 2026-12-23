import type { DB } from '@couli/db';
import type { Kysely } from 'kysely';
import { expect } from 'vitest';
import { harness } from '../../settlement/rights-credit/kit.ts';
import { orderNo, pendingOf } from '../taobao-punish-unfreeze/db-kit.ts';
import { account } from '../wiring/db-kit.ts';
import { SLOT, worker } from './worker-kit.ts';

export function refund(no: string) {
  return {
    tb_trade_id: no,
    refund_suit_id: orderNo(),
    refund_status: '4',
    tk_commission_fee_refund: '76391.29',
    tk_commission_alimm_refund_fee: '0.02',
    tk_commission_agent_refund_fee: '0.03',
    tk_subsidy_fee_refund: '0.07',
    tk_subsidy_alimm_refund_fee: '0.05',
    tk_subsidy_agent_refund_fee: '0.01',
  };
}

export function punish(no: string) {
  return {
    tb_trade_id: no,
    tk_adzone_id: SLOT,
    settle_month: '203206',
    punish_status: '0',
    violation_type: '1',
  };
}

export function pendingRow(subOrderId: string, orderId: string | null) {
  return {
    platform: 'taobao',
    sub_order_id: subOrderId,
    order_id: orderId,
    reason: 'UNMAPPED_STATUS',
    status: 'open',
  };
}

export async function scenario(db: Kysely<DB>, kind: 'rights' | 'punish') {
  const h = await harness(db);
  const acc = await account(db, { app_id: h.appId, platform: 'taobao' });
  const w = await worker(db, acc, h.clock, h.recordPort());
  const job = w.window(kind);
  const run = (rows: unknown[], attempt = 1) => {
    const data =
      kind === 'rights'
        ? { result: rows, has_next: false }
        : { results: rows, total_count: rows.length };
    w.reply({ code: 0, data });
    return w.handle({ ...job, attempt });
  };
  const completed = async () => {
    if (kind === 'punish') expect(await w.cursors()).toEqual([]);
    else {
      expect(await w.cursors()).toMatchObject([
        { query_kind: 'rights', cursor_at: new Date(String(job.payload.window_end)) },
      ]);
    }
  };
  const pending = () => pendingOf(db, h.appId);
  const order = (credited = false) => {
    const spec = { subOrderId: orderNo() };
    return credited ? h.credited(spec) : h.order(spec);
  };
  return { h, w, job, run, completed, pending, order };
}
