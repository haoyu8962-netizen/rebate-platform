import { expect, it } from 'vitest';
import { waitingAutoPayout } from '../../../../apps/api/src/modules/payout/domain/auto-retry.ts';
import { countWithdrawReviewPending } from '../../../../apps/api/src/modules/payout/application/withdraw-review-pending-count.ts';
import {
  fixture,
  page,
  seedMember,
  seedWithdrawal,
  suite,
  withAdmin,
  type WithdrawalSeed,
} from '../admin-withdrawals/kit.ts';
import { retryDisplayOf } from './display.ts';
import { manualExecute, manualHold, retryExecute, retryHold } from './reasons.ts';

const s = suite();

it('[AC-B2-11i#6] 逐组合核对等待自动打款、待审筛选与计数，保留原因，付款方退回仍待处理', async () => {
  const f = fixture(s);
  await withAdmin(f, async (h) => {
    const member = await seedMember(f, h);
    const expected = new Map<string, string>();
    const reasons = new Map<string, [string | null, string | null]>();
    const waiting = new Set<string>();
    const pending = new Set<string>();
    async function add(seed: WithdrawalSeed, reason: string | null) {
      const decision = { result: 'auto', failed_conditions: [], execute_blocked: reason };
      const row = await seedWithdrawal(f, h, member, {
        status: 'APPROVED',
        review_mode: 'auto',
        auto_decision: reason === null ? null : decision,
        ...seed,
      });
      const display = retryDisplayOf(row);
      expected.set(row.id, display);
      reasons.set(row.id, [row.hold_reason, reason]);
      const matches = waitingAutoPayout({ ...row, execute_blocked: reason });
      expect(matches, JSON.stringify({ seed, reason })).toBe(display === 'waiting_auto_payout');
      if (display === 'waiting_auto_payout') waiting.add(row.id);
      if (display === 'pending_review') pending.add(row.id);
    }
    for (const hold of [null, ...retryHold, ...manualHold]) {
      for (const reason of [null, ...retryExecute, ...manualExecute]) {
        await add({ hold_reason: hold }, reason);
      }
    }
    await add({ status: 'PENDING_REVIEW' }, 'queue_paused');
    await add({ status: 'PAYING' }, 'queue_paused');
    await add({ review_mode: null }, 'watermark_stale');
    await add({ review_mode: 'manual', hold_reason: 'daily_cap' }, null);
    await add({ blocked_reason: 'NEGATIVE_BALANCE' }, 'watermark_stale');
    await add({ blocked_reason: 'NEGATIVE_BALANCE', hold_reason: 'channel_disabled' }, null);
    const stored = { result: 'auto', failed_conditions: [] };
    await add({ hold_reason: 'daily_cap', auto_decision: stored }, null);

    const all = await page(await h.list({ page_size: '200' }, h.reviewer));
    expect(all.total).toBe(expected.size);
    const shown = new Map(all.items.map((item) => [item['withdrawal_id'], item['display_status']]));
    expect(shown).toEqual(expected);
    for (const item of all.items) {
      const decision = item['auto_decision'] as Record<string, unknown> | null;
      expect([item['hold_reason'], decision?.['execute_blocked'] ?? null]).toEqual(
        reasons.get(String(item['withdrawal_id'])),
      );
    }
    for (const [display, ids] of [
      ['waiting_auto_payout', waiting],
      ['pending_review', pending],
    ] as const) {
      const query = { display_status: display, page_size: '200' };
      const data = await page(await h.list(query, h.reviewer));
      expect(data.total).toBe(ids.size);
      expect(new Set(data.items.map((item) => item['withdrawal_id']))).toEqual(ids);
      for (const item of data.items) expect(item['display_status']).toBe(display);
    }
    expect(waiting.size).toBe(35);
    expect(await countWithdrawReviewPending(f.db, f.appId)).toBe(pending.size);
  });
}, 60_000);
