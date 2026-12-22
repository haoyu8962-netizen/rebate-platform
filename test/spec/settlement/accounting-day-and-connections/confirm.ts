import type { KyselyPlugin } from 'kysely';
import { expect } from 'vitest';
import { deferred } from '../batch-executor/kit.ts';
import {
  ACTION,
  PERMISSION,
  app,
  audits,
  clawbackKey,
  confirmed,
  disabled,
  eventIdOf,
  everything,
  expectAdjusted,
  newKey,
  platformClawbackKey,
  platformDecreaseLines,
  seedBlacklistDiff,
  userClawbackLines,
  withAdmin,
  type AdminCaller,
  type AdminSent,
  type App,
  type DiffRow,
  type SeededOrder,
} from '../blacklist-clawback/kit.ts';
import { completed, LIMIT, type Suite } from './kit.ts';

interface Review {
  order: SeededOrder;
  diff: DiffRow;
  caller: AdminCaller;
  key: string;
}

function rendezvous(ids: Set<string>) {
  const arrived = new Set<string>();
  const ready = deferred();
  const release = deferred();
  const plugin: KyselyPlugin = {
    transformQuery: ({ node }) => node,
    async transformResult({ result }) {
      const row = result.rows[0] as { id?: string; type?: string } | undefined;
      if (row?.type === 'blacklist_after_credit' && row.id && ids.has(row.id)) {
        arrived.add(row.id);
        if (arrived.size === ids.size) ready.resolve();
        await release.promise;
      }
      return result;
    },
  };
  return {
    plugin,
    async open() {
      const timer = setTimeout(() => ready.resolve(), LIMIT);
      try {
        await ready.promise;
        expect(arrived, '每张差错单都已读到').toEqual(ids);
      } finally {
        clearTimeout(timer);
        release.resolve();
      }
    },
  };
}

async function checkCredit(a: App, review: Review, sent: AdminSent) {
  const { order, diff, caller } = review;
  const { h } = a;
  expect(await confirmed(sent)).toMatchObject({
    clawed_back_fen: 552,
    rebate_status_after: 'CLAWED_BACK',
    recon_diff: { recon_diff_id: diff.id, status: 'adjusted' },
  });
  await expectAdjusted(a, diff, { adminId: caller.id, clawedBackFen: 552 });
  expect((await h.read(order)).rebate_status).toBe('CLAWED_BACK');
  expect(await h.rebateHistoryAfterCredit(order)).toHaveLength(1);
  const event = eventIdOf(diff);
  const platform = platformClawbackKey(order, event);
  expect(await h.voucherLines(platform)).toEqual(platformDecreaseLines(order, 448n));
  const keys = [platform];
  for (const [role, fen] of [
    ['self', 425n],
    ['direct', 85n],
    ['indirect', 42n],
  ] as const) {
    const key = clawbackKey(order, role, event);
    keys.push(key);
    expect(await h.voucherLines(key)).toEqual(userClawbackLines(order, role, fen));
    expect(await h.balance(order.user(role))).toBe(0n);
  }
  expect(await h.clawbackKeys(order)).toEqual(keys.sort());
}

export async function confirm(s: Suite, count: number, enabled: boolean | null) {
  const a = await app({ db: () => s.db, holder: () => s.db, redisUrl: s.redisUrl }, enabled);
  const orders: Pick<Review, 'order' | 'diff'>[] = [];
  for (let i = 0; i < count; i++) {
    const order = await a.h.credited();
    orders.push({ order, diff: await seedBlacklistDiff(a, order) });
  }
  const gate = rendezvous(new Set(orders.map(({ diff }) => diff.id)));
  await s.run(3, async (db) => {
    const entry = { ...a, f: { ...a.f, db: db.withPlugin(gate.plugin) } };
    await withAdmin(entry, async (admin) => {
      const reviews: Review[] = [];
      for (const item of orders) {
        const caller = reviews.length === 0 ? admin.operator : await admin.caller([PERMISSION]);
        reviews.push({ ...item, caller, key: newKey() });
      }
      const before = await everything(a);
      const send = ({ diff, caller, key }: Review) => admin.confirm(diff.id, {}, { caller, key });
      const pending = reviews.map(send);
      const settled = Promise.allSettled(pending);
      try {
        await gate.open();
        const replies = await completed(Promise.all(pending));
        if (enabled) {
          for (const [index, review] of reviews.entries()) {
            await checkCredit(a, review, replies[index]!);
          }
          const records = await audits(a.f, ACTION);
          expect(records).toHaveLength(count);
          for (const { diff, caller } of reviews) {
            expect(records).toContainEqual(
              expect.objectContaining({ target: diff.id, admin_id: caller.id }),
            );
          }
          const after = await everything(a);
          for (const [index, review] of reviews.entries()) {
            const again = await completed(send(review));
            expect(again.statusCode).toBe(200);
            expect(again.body).toBe(replies[index]!.body);
          }
          expect(await everything(a)).toEqual(after);
        } else {
          for (const reply of replies) await disabled(reply);
          expect(await everything(a)).toEqual(before);
        }
        const rows = db
          .selectFrom('recon_diffs')
          .select('id')
          .where('app_id', '=', a.h.appId)
          .execute();
        expect(await completed(rows)).toHaveLength(count);
      } finally {
        await settled;
      }
    });
  });
}
