// B2-19a（BR-FUND-02 细则「京东、拼多多已结算时的结算佣金」第 1 点）：payMonth 过后京东通常不再更新订单，按更新时间的
// 增量与回扫拉不到；本地日跑从已归档报文（union_raw_payloads）重映射该单。不发上游请求，不需要凭据。
// 规则测试：test/spec/orders/jd-settle-pay-month/**。
import type { DB } from '@couli/db';
import type { Kysely } from 'kysely';
import { gunzipSync } from 'node:zlib';
import type { Clock } from '../../platform/index.ts';
import type { UnionOrder } from '../domain/types.ts';
import {
  JD_ORDER_INNER_CODES,
  JD_ORDER_KEYS,
  JD_ORDER_ROW_QUERY,
  checkJdProductKeyMode,
  jdOrderRows,
  jdRowIdentity,
  jdSettledAt,
  mapJdOrder,
  type JdProductKeyMode,
} from '../infra/jd/orders.ts';
import { unwrapJdResponse } from '../infra/jd/response.ts';

export interface JdArchivedOrderRef {
  readonly appId: string;
  /** orders.raw_payload_id，十进制字符串。 */
  readonly rawPayloadId: string;
  readonly subOrderId: string;
}

/**
 * order：归档页里 sub_order_id 的那一行按注入时钟此刻重映射的 DTO，raw_payload_id 是该归档行 id，fetchedAt 是该归档行的
 * 入档时刻（union_raw_payloads.fetched_at，归档传输收到回包时的注入时钟）；
 * payload_missing：本 App 没有这条京东归档（已过保留期或不属于本 App）；row_missing：归档页里没有这一行。
 */
export type JdArchivedOrder =
  | { readonly kind: 'order'; readonly order: UnionOrder; readonly fetchedAt: Date }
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

const DECIMAL = /^[0-9]+$/;

/**
 * 归档页按适配器同一套解包与映射重做（数字无损）；找到行才读商品键模式，该行 17 且 payMonth 已过才读开关，
 * 读失败照抛，不当作开或关。同一页同一子订单有多行时取最后一行（同步按页内顺序处理，最后一行留下）。
 */
export function createJdArchivedOrders(deps: JdArchivedOrdersDeps): JdArchivedOrders {
  const { db, clock, productKeyMode, settleByPayMonth } = deps;
  return {
    async read(ref) {
      if (!DECIMAL.test(ref.rawPayloadId)) return { kind: 'payload_missing' };
      const stored = await db
        .withSchema('app')
        .selectFrom('union_raw_payloads')
        .select(['payload', 'fetched_at'])
        .where('id', '=', BigInt(ref.rawPayloadId))
        .where('app_id', '=', ref.appId)
        .where('platform', '=', 'jd')
        .where('kind', '=', 'order')
        .executeTakeFirst();
      if (stored === undefined) return { kind: 'payload_missing' };
      const inner = unwrapJdResponse(
        JD_ORDER_ROW_QUERY,
        JD_ORDER_KEYS,
        { status: 200, headers: {}, body: gunzipSync(stored.payload).toString('utf8') },
        undefined,
        JD_ORDER_INNER_CODES,
      );
      const row = jdOrderRows(inner)
        .rows.filter((input) => jdRowIdentity(input).sub_order_id === ref.subOrderId)
        .at(-1);
      if (row === undefined) return { kind: 'row_missing' };
      const mode =
        productKeyMode === undefined
          ? 'item'
          : checkJdProductKeyMode(await productKeyMode.read(ref.appId));
      const now = clock.now();
      const settles =
        settleByPayMonth !== undefined &&
        jdSettledAt(row, now) !== null &&
        (await settleByPayMonth.read(ref.appId)) === true;
      const order = mapJdOrder(row, {
        rawPayloadId: ref.rawPayloadId,
        like: now,
        productKeyMode: mode,
        settleByPayMonth: settles,
      });
      return { kind: 'order', order, fetchedAt: stored.fetched_at };
    },
  };
}
