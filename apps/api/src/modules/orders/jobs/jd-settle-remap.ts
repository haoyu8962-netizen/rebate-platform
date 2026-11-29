// B2-19a（BR-FUND-02 细则「京东、拼多多已结算时的结算佣金」第 1 点）：京东 payMonth 过后不再更新的订单，由本地每日任务
// 从已归档报文重映射补上。order-sync 队列的任务名是 JdSettleRemapJob，payload 是 { app_id, union_account_id }，
// 每个启用的京东联盟账号（SyncAccessPort.listEnabledAccounts）每日一个。不发上游请求。
// 规则测试：test/spec/orders/jd-settle-pay-month/**。
import type { DB } from '@couli/db';
import type { Kysely } from 'kysely';
import type { Clock, ReceivedJob } from '../../platform/index.ts';
import type { JdArchivedOrders } from '../../union/index.ts';
import type { OrderPipelinePort } from '../application/pipeline-types.ts';
import type { SyncLogger } from '../application/sync-ports.ts';

/** 须合队列任务名规则（小写字母、数字、下划线、点）。 */
export type JdSettleRemapJob = 'jd_settle_remap';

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

/**
 * 只挑 payload.app_id 的京东、platform_status=RECEIVED、尚无 order_settlements 记录的单，一轮挑完（补不上的单不占住
 * 别的单）；跳过一单不影响其余。读归档之后订单又收到新报文（raw_payload_id 或状态变了）的，旧归档不再处理。
 */
export function handleJdSettleRemap(job: ReceivedJob, deps: JdSettleRemapDeps): Promise<void> {
  void job;
  void deps;
  throw new Error('NotImplemented: handleJdSettleRemap');
}
