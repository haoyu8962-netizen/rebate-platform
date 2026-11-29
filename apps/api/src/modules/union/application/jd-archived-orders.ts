// B2-19a（BR-FUND-02 细则「京东、拼多多已结算时的结算佣金」第 1 点）：payMonth 过后京东通常不再更新订单，按更新时间的
// 增量与回扫拉不到；本地日跑从已归档报文（union_raw_payloads）重映射该单。不发上游请求，不需要凭据。
// 规则测试：test/spec/orders/jd-settle-pay-month/**。
import type { DB } from '@couli/db';
import type { Kysely } from 'kysely';
import type { Clock } from '../../platform/index.ts';
import type { UnionOrder } from '../domain/types.ts';
import type { JdProductKeyMode } from '../infra/jd/orders.ts';

export interface JdArchivedOrderRef {
  readonly appId: string;
  /** orders.raw_payload_id，十进制字符串。 */
  readonly rawPayloadId: string;
  readonly subOrderId: string;
}

/**
 * order：归档页里 sub_order_id 的那一行按注入时钟此刻重映射的 DTO，raw_payload_id 是该归档行 id；
 * payload_missing：本 App 没有这条京东归档（已过保留期或不属于本 App）；row_missing：归档页里没有这一行。
 */
export type JdArchivedOrder =
  | { readonly kind: 'order'; readonly order: UnionOrder }
  | { readonly kind: 'payload_missing' }
  | { readonly kind: 'row_missing' };

export interface JdArchivedOrders {
  read(ref: JdArchivedOrderRef): Promise<JdArchivedOrder>;
}

export interface JdArchivedOrdersDeps {
  readonly db: Kysely<DB>;
  readonly clock: Clock;
  /** 同 JdAdapterOptions.productKeyMode；缺省 item。 */
  readonly productKeyMode?: { read(appId: string): Promise<JdProductKeyMode> };
  /** 同 JdAdapterOptions.settleByPayMonth；缺省不判已结算。 */
  readonly settleByPayMonth?: { read(appId: string): Promise<boolean> };
}

export function createJdArchivedOrders(deps: JdArchivedOrdersDeps): JdArchivedOrders {
  void deps;
  throw new Error('NotImplemented: createJdArchivedOrders');
}
