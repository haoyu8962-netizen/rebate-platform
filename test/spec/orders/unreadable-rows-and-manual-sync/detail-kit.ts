import { expect } from 'vitest';
import type { Harness } from '../../admin/auth/kit.ts';
import { detailRow } from '../../union/pdd-orders/kit.ts';
import { NOW_MS, ok, received, setup, type Created } from '../manual-sync/kit.ts';
import { orderNo, pendingOf } from '../taobao-punish-unfreeze/db-kit.ts';
import { account } from '../wiring/db-kit.ts';
import { PDD_SLOT, response, worker } from './worker-kit.ts';

export function detail(no: string, patch: Record<string, unknown> = {}) {
  const paid = NOW_MS / 1000 - 600;
  return {
    order_detail_response: detailRow({
      order_sn: no,
      promotion_amount: 7654321,
      pid: PDD_SLOT,
      order_status: 0,
      custom_parameters: '{}',
      order_create_time: paid - 60,
      order_pay_time: paid,
      order_group_success_time: null,
      order_modify_at: paid + 60,
      url_last_generate_time: paid - 120,
      ...patch,
    }),
  };
}

export async function details(h: Harness) {
  const s = await setup(h);
  const acc = await account(h.db, { app_id: s.appId, platform: 'pdd' });
  const numbers = [orderNo(), orderNo(), orderNo()].sort();
  await ok<Created>(await s.post({ platform: 'pdd', order_nos: numbers }), 'create');
  expect(s.jobs()).toHaveLength(1);
  const w = await worker(h.db, acc, s.f.clock);
  const asked: string[] = [];
  const answer = (reply: (no: string) => unknown) => {
    w.network.mockImplementation(async (_, init) => {
      const { order_sn: no } = JSON.parse(String(init?.body)) as { order_sn: string };
      asked.push(no);
      return response(reply(no));
    });
  };
  const run = (attempt: number) => w.handle(received(s.jobs()[0]!, attempt));
  const stored = async () => {
    const rows = await h.db
      .selectFrom('orders')
      .select('sub_order_id')
      .where('app_id', '=', s.appId)
      .orderBy('sub_order_id')
      .execute();
    return rows.map((r) => r.sub_order_id);
  };
  const pending = () => pendingOf(h.db, s.appId);
  return { w, asked, answer, numbers, run, stored, pending, requests: s.rows };
}
