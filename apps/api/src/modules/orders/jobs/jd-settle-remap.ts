// B2-19a（BR-FUND-02 细则「京东、拼多多已结算时的结算佣金」第 1 点）：京东 payMonth 过后不再更新的订单，由本地每日任务
// 从已归档报文重映射补上。order-sync 队列的任务名是 JdSettleRemapJob，payload 是 { app_id, union_account_id }，
// 每个启用的京东联盟账号（SyncAccessPort.listEnabledAccounts）每日一个。不发上游请求。
// 规则测试：test/spec/orders/jd-settle-pay-month/**。
import type { DB } from '@couli/db';
import { accountingDate } from '@couli/domain';
import type { Kysely } from 'kysely';
import type { Clock, JobQueue, ReceivedJob } from '../../platform/index.ts';
import type { JdArchivedOrders, RegisteredPlatform } from '../../union/index.ts';
import type { OrderPipelineContext, OrderPipelinePort } from '../application/pipeline-types.ts';
import type { SyncAccessPort, SyncLogger } from '../application/sync-ports.ts';
import { ORDER_SYNC_QUEUE } from '../application/sync-scheduler.ts';
import { PAY_MONTH_PLATFORM } from '../domain/jd-status.ts';
import { listJdSettleCandidates, type JdSettleCandidate } from '../infra/jd-settle-remap-store.ts';
import { OrderSyncPayloadError } from './order-sync.ts';

/** 须合队列任务名规则（小写字母、数字、下划线、点）。 */
export type JdSettleRemapJob = 'jd_settle_remap';
export const JD_SETTLE_REMAP_JOB: JdSettleRemapJob = 'jd_settle_remap';

/** 跳过一单时告警（warn 或 error）的 reason 字段；订单 raw_payload_id 为空也是 payload_missing。日志不打子订单号。 */
export type JdSettleRemapSkip = 'payload_missing' | 'row_missing';

export interface JdSettleRemapDeps {
  readonly db: Kysely<DB>;
  readonly clock: Clock;
  readonly logger: SyncLogger;
  /** 同步同一条流水线：已有单走 update-step，content_hash 不变即 unchanged。 */
  readonly pipeline: Pick<OrderPipelinePort, 'process'>;
  readonly archived: JdArchivedOrders;
}

/** 一次取多少候选；一轮翻到取完为止。 */
const CANDIDATE_PAGE = 500;

type Outcome = 'processed' | 'unsettled' | 'skipped' | 'failed';

/**
 * 只挑 payload.app_id 的京东、platform_status=RECEIVED、尚无 order_settlements 记录的单，一轮挑完（补不上的单不占住
 * 别的单）；跳过一单不影响其余。读归档之后订单又收到新报文（raw_payload_id 或状态变了）的，旧归档不再处理
 * （流水线锁内重核，ctx.archived）。重映射后仍未到已结算的不送流水线。一单抛错记 error 后继续，整轮跑完再抛，
 * 由队列重试（重复跑幂等）。
 */
export async function handleJdSettleRemap(
  job: ReceivedJob,
  deps: JdSettleRemapDeps,
): Promise<void> {
  const appId = payloadText(job, 'app_id');
  const accountId = payloadText(job, 'union_account_id');
  const counts: Record<Outcome, number> = { processed: 0, unsettled: 0, skipped: 0, failed: 0 };
  let after: string | null = null;
  for (;;) {
    const page: JdSettleCandidate[] = await listJdSettleCandidates(
      deps.db,
      appId,
      after,
      CANDIDATE_PAGE,
    );
    for (const candidate of page) counts[await remapOne(job, deps, appId, accountId, candidate)]++;
    const last = page.at(-1);
    if (last === undefined || page.length < CANDIDATE_PAGE) break;
    after = last.order_id;
  }
  deps.logger.info(
    { event: 'jd_settle_remap_done', platform: PAY_MONTH_PLATFORM, app_id: appId, ...counts },
    'jd archived orders remapped',
  );
  if (counts.failed > 0) throw new Error(`JD_SETTLE_REMAP_FAILED: ${String(counts.failed)} orders`);
}

function payloadText(job: ReceivedJob, key: string): string {
  const value = job.payload[key];
  if (typeof value !== 'string' || value === '') throw new OrderSyncPayloadError(`invalid ${key}`);
  return value;
}

async function remapOne(
  job: ReceivedJob,
  deps: JdSettleRemapDeps,
  appId: string,
  accountId: string,
  candidate: JdSettleCandidate,
): Promise<Outcome> {
  const fields = { platform: PAY_MONTH_PLATFORM, app_id: appId, order_id: candidate.order_id };
  const skip = (reason: JdSettleRemapSkip): Outcome => {
    deps.logger.warn(
      { event: 'jd_settle_remap_skipped', ...fields, reason },
      'jd order cannot be remapped from its archive',
    );
    return 'skipped';
  };
  if (candidate.raw_payload_id === null) return skip('payload_missing');
  const rawPayloadId = candidate.raw_payload_id.toString(10);
  try {
    const found = await deps.archived.read({
      appId,
      rawPayloadId,
      subOrderId: candidate.sub_order_id,
    });
    if (found.kind !== 'order') return skip(found.kind);
    if ((found.order.settle_commission_fen ?? null) === null) return 'unsettled';
    const now = deps.clock.now().toISOString();
    const ctx: OrderPipelineContext = {
      app_id: appId,
      platform: PAY_MONTH_PLATFORM,
      union_account_id: accountId,
      query_kind: 'increment',
      scene: '-',
      window_start: now,
      window_end: now,
      requestId: `order-sync:${job.id}:${String(job.attempt)}`,
      archived: { raw_payload_id: rawPayloadId, fetched_at: found.fetchedAt.toISOString() },
    };
    await deps.pipeline.process(found.order, ctx);
    return 'processed';
  } catch (error) {
    deps.logger.error(
      {
        event: 'jd_settle_remap_failed',
        ...fields,
        error_name: error instanceof Error ? error.name : 'unknown',
      },
      'jd order remap failed; the other orders go on',
    );
    return 'failed';
  }
}

export interface JdSettleRemapDispatchDeps {
  readonly clock: Clock;
  readonly queue: Pick<JobQueue, 'send'>;
  readonly access: Pick<SyncAccessPort, 'listEnabledAccounts'>;
}

/**
 * 日跑的投递，挂在该平台增量循环每轮末尾（OrderSyncSchedulerDeps.afterRound），不另起定时器：每个启用的账号每个会计日
 * （+08:00）投一次，当日都投过就不再查库；投递抛错由循环记日志，没投成的下一轮再投。已投日只记在内存里：重启后当日可能
 * 再投一次（任务幂等），不会因为重启跨过某个钟点而漏掉一天。去重键带会计日：前一天没跑完的任务不挡当天的（两个可并存，
 * 流水线锁内重核，幂等）；send 返回 null 即同一会计日的任务已在队列里，算当日已投。
 */
export function createJdSettleRemapDispatch(
  deps: JdSettleRemapDispatchDeps,
): (platform: RegisteredPlatform) => Promise<void> {
  const sentOn = new Map<string, string>();
  let doneOn: string | null = null;
  return async (platform) => {
    if (platform !== PAY_MONTH_PLATFORM) return;
    const today = accountingDate(deps.clock.now());
    if (doneOn === today) return;
    for (const account of await deps.access.listEnabledAccounts()) {
      const { app_id, union_account_id } = account;
      const key = `${app_id}:${union_account_id}`;
      if (account.platform !== platform || sentOn.get(key) === today) continue;
      await deps.queue.send(
        ORDER_SYNC_QUEUE,
        JD_SETTLE_REMAP_JOB,
        { app_id, union_account_id },
        { trx: null, singletonKey: `jd-settle-remap:${key}:${today}` },
      );
      sentOn.set(key, today);
    }
    doneOn = today;
  };
}
