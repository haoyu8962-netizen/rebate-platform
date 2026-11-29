// B2-19a（BR-FUND-02 细则「京东、拼多多已结算时的结算佣金」第 1 点）：日跑补拉的候选单，只读，不取锁（流水线锁内重核）。
import type { DB } from '@couli/db';
import type { Kysely } from 'kysely';
import { PAY_MONTH_PLATFORM } from '../domain/jd-status.ts';

export interface JdSettleCandidate {
  readonly order_id: string;
  readonly sub_order_id: string;
  readonly raw_payload_id: bigint | null;
}

/**
 * 本 App 京东、RECEIVED、尚无结算记录的单，按 order_id 翻页：after 之后的至多 limit 条（null 从头）。补不上的单不出候选集，
 * 所以只靠游标前进，不重查同一页。
 */
export async function listJdSettleCandidates(
  db: Kysely<DB>,
  appId: string,
  after: string | null,
  limit: number,
): Promise<JdSettleCandidate[]> {
  let query = db
    .withSchema('app')
    .selectFrom('orders as o')
    .select(['o.order_id', 'o.sub_order_id', 'o.raw_payload_id'])
    .where('o.app_id', '=', appId)
    .where('o.platform', '=', PAY_MONTH_PLATFORM)
    .where('o.platform_status', '=', 'RECEIVED')
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('order_settlements as s')
            .select('s.seq')
            .whereRef('s.app_id', '=', 'o.app_id')
            .whereRef('s.order_id', '=', 'o.order_id'),
        ),
      ),
    );
  if (after !== null) query = query.where('o.order_id', '>', after);
  return query.orderBy('o.order_id').limit(limit).execute();
}
