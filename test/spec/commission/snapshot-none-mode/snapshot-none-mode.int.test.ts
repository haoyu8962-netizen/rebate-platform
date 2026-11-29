import { createDb, destroyDb, type DB } from '@couli/db';
import { createTestDatabase, type TestDatabase } from '@couli/db/testing';
import { addFen } from '@couli/money';
import type { Kysely } from 'kysely';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  beneficiaries,
  commission,
  dependencies,
  input,
  readRows,
  seedOrder,
  seedVersion,
  version,
} from '../snapshot/fixtures.ts';

let database: TestDatabase | undefined;
let db: Kysely<DB>;

beforeAll(async () => {
  database = await createTestDatabase();
  db = createDb({ connectionString: database.urlFor('couli_app'), max: 5 });
}, 60_000);

afterAll(async () => {
  try {
    if (db) await destroyDb(db);
  } finally {
    await database?.drop();
  }
}, 60_000);

async function createNoneSnapshot({
  nBaseFen,
  reserveBp,
  redpacketFen = 300n,
  indirectEnabled = false,
}: {
  nBaseFen: bigint;
  reserveBp: number;
  redpacketFen?: bigint | null;
  indirectEnabled?: boolean;
}) {
  const order = input({ nBaseFen, rebateMode: 'none', tljRedpacketFen: redpacketFen });
  const { deps, warn } = dependencies(beneficiaries(order.ownerUserId));
  const ruleVersion = version({ indirect_enabled: indirectEnabled });
  await seedOrder(db, order);
  await seedVersion(db, order.appId, {
    ...ruleVersion,
    rules: indirectEnabled
      ? ruleVersion.rules
      : ruleVersion.rules.map((rule) => ({ ...rule, r_indirect_bp: 0 })),
    reserves: ruleVersion.reserves.map((reserve) =>
      reserve.platform === 'taobao' ? { ...reserve, reserve_bp: reserveBp } : reserve,
    ),
  });
  const result = await db
    .transaction()
    .execute((trx) => commission.createCommissionSnapshot(trx, order, deps));
  expect(result.kind).toBe('created');
  return { order, rows: await readRows(db, order), warn };
}

it.each([
  { nBaseFen: 500n, reserveFen: 75n, baseFen: 425n, profitFen: 200n },
  { nBaseFen: 1234n, reserveFen: 186n, baseFen: 1048n, profitFen: 934n },
])(
  '[AC-B2-03zb#1] BR-CALC-02/19/27 淘礼金 none 按 1500 基点预留，用户份额为零（N_base=$nBaseFen）',
  async ({ nBaseFen, reserveFen, baseFen, profitFen }) => {
    const { rows } = await createNoneSnapshot({ nBaseFen, reserveBp: 1500 });

    expect(rows.splits).toMatchObject([
      {
        rebate_mode: 'none',
        raw_n_fen: nBaseFen,
        reserve_bp: 1500,
        reserve_fen: reserveFen,
        tlj_deduct_fen: 0n,
        base_fen: baseFen,
        platform_retain_fen: baseFen,
      },
    ]);
    expect(rows.amounts.map((row) => [row.role, row.amount_fen])).toEqual([
      ['direct', 0n],
      ['self', 0n],
    ]);
    expect(rows.totals).toMatchObject([
      {
        commission_version: 1,
        n_total_fen: nBaseFen,
        pre_base_deduct_fen: reserveFen,
        base_fen: baseFen,
        user_share_total_fen: 0n,
        tlj_redpacket_fen: 300n,
        platform_est_profit_fen: profitFen,
      },
    ]);
  },
);

it('[AC-B2-03zb#2] BR-CALC-19/27 淘礼金 none 未匹配红包时，红包和利润均为 null 并告警', async () => {
  const { order, rows, warn } = await createNoneSnapshot({
    nBaseFen: 500n,
    reserveBp: 1500,
    redpacketFen: null,
  });

  expect(rows.splits).toMatchObject([{ base_fen: 425n, platform_retain_fen: 425n }]);
  expect(rows.totals).toMatchObject([
    { commission_version: 1, tlj_redpacket_fen: null, platform_est_profit_fen: null },
  ]);
  expect(warn).toHaveBeenCalledWith(
    expect.objectContaining({
      app_id: order.appId,
      order_id: order.orderId,
      code: 'TLJ_REDPACKET_UNMATCHED',
    }),
    expect.any(String),
  );
});

it('[AC-B2-03zb#3] BR-CALC-19 淘礼金 none 开启间推后，本人、直推和间推均落零分', async () => {
  const { rows } = await createNoneSnapshot({
    nBaseFen: 500n,
    reserveBp: 1500,
    indirectEnabled: true,
  });

  expect(rows.amounts.map((row) => [row.role, row.amount_fen])).toEqual([
    ['direct', 0n],
    ['indirect', 0n],
    ['self', 0n],
  ]);
  expect(rows.splits).toMatchObject([{ base_fen: 425n, platform_retain_fen: 425n }]);
  expect(rows.totals).toMatchObject([{ commission_version: 1, user_share_total_fen: 0n }]);
});

it.each([
  { nBaseFen: 1234n, reserveBp: 0 },
  { nBaseFen: 1234n, reserveBp: 1500 },
  { nBaseFen: 0n, reserveBp: 0 },
  { nBaseFen: 0n, reserveBp: 1500 },
  { nBaseFen: -320n, reserveBp: 0 },
  { nBaseFen: -320n, reserveBp: 1500 },
])(
  '[AC-B2-03zb#4] BR-CALC-02/19 淘礼金 none 份额、留存及预留合计等于 max(0, N_base)（N_base=$nBaseFen，预留=$reserveBp）',
  async ({ nBaseFen, reserveBp }) => {
    const { rows } = await createNoneSnapshot({ nBaseFen, reserveBp });

    expect(rows.splits).toMatchObject([
      { rebate_mode: 'none', raw_n_fen: nBaseFen, reserve_bp: reserveBp, tlj_deduct_fen: 0n },
    ]);
    expect(rows.amounts.map((row) => [row.role, row.amount_fen])).toEqual([
      ['direct', 0n],
      ['self', 0n],
    ]);
    const split = rows.splits[0]!;
    const userShareFen = rows.amounts.reduce((sum, row) => addFen(sum, row.amount_fen), 0n);
    const platformTotalFen = addFen(split.platform_retain_fen, split.reserve_fen);
    expect(addFen(userShareFen, platformTotalFen)).toBe(nBaseFen > 0n ? nBaseFen : 0n);
    expect(rows.totals).toMatchObject([{ commission_version: 1, user_share_total_fen: 0n }]);
  },
);
