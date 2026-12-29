// B1-08h：归因流水线主事务的读写（只写 orders 模块自己的表；一律 .withSchema('app')）。所有函数都
// 在调用方已取得子订单 advisory 锁的事务里运行（infra/order-lock.ts）。
import type { DB } from '@couli/db';
import {
  sql,
  type Expression,
  type ExpressionBuilder,
  type Insertable,
  type Kysely,
  type Selectable,
  type SqlBool,
  type Transaction,
} from 'kysely';
import type { OrderDisplayPatch } from '../domain/order-display.ts';

type Trx = Transaction<DB>;

export interface OrderKeyRow {
  readonly order_id: string;
  readonly app_id: string;
  readonly attr_at: Date;
}

/** order_keys 是全局唯一键 (platform, sub_order_id)；不按 app 过滤，app 冲突由调用方判定。 */
export async function readOrderKey(
  trx: Trx,
  platform: string,
  subOrderId: string,
): Promise<OrderKeyRow | undefined> {
  return trx
    .withSchema('app')
    .selectFrom('order_keys')
    .select(['order_id', 'app_id', 'attr_at'])
    .where('platform', '=', platform)
    .where('sub_order_id', '=', subOrderId)
    .executeTakeFirst();
}

/** Reads the orders row of an existing key (attr_at in the predicate prunes partitions). */
export async function readOrder(
  trx: Trx,
  key: OrderKeyRow,
): Promise<Selectable<DB['orders']> | undefined> {
  return trx
    .withSchema('app')
    .selectFrom('orders')
    .selectAll()
    .where('order_id', '=', key.order_id)
    .where('attr_at', '=', key.attr_at)
    .where('app_id', '=', key.app_id)
    .executeTakeFirst();
}

/**
 * B2-19a：内容没变的新报文改 RECEIVED 单的归档号（null 即置空）；只写这一列（row_version、updated_at、历史都不动）。
 * 状态与调用方锁内读到的旧号（order.raw_payload_id）在 WHERE 里再核一次。
 */
export async function moveRawPayload(
  trx: Trx,
  order: Pick<Selectable<DB['orders']>, 'order_id' | 'attr_at' | 'app_id' | 'raw_payload_id'>,
  rawPayloadId: bigint | null,
): Promise<void> {
  await trx
    .withSchema('app')
    .updateTable('orders')
    .set({ raw_payload_id: rawPayloadId })
    .where('order_id', '=', order.order_id)
    .where('attr_at', '=', order.attr_at)
    .where('app_id', '=', order.app_id)
    .where('platform_status', '=', 'RECEIVED')
    .where('raw_payload_id', 'is not distinct from', order.raw_payload_id)
    .execute();
}

/**
 * B1-08zzp：内容没变的报文补空着的展示列、改动过的佣金比例（orderDisplayPatch 的结果）；没有要写的不发 SQL。同 moveRawPayload，
 * 不动 row_version、updated_at 与历史；在子订单 advisory 锁内。
 */
export async function writeOrderDisplay(
  trx: Trx,
  order: Pick<Selectable<DB['orders']>, 'order_id' | 'attr_at' | 'app_id'>,
  patch: OrderDisplayPatch,
): Promise<void> {
  if (Object.keys(patch).length === 0) return;
  await trx
    .withSchema('app')
    .updateTable('orders')
    .set(patch)
    .where('order_id', '=', order.order_id)
    .where('attr_at', '=', order.attr_at)
    .where('app_id', '=', order.app_id)
    .execute();
}

/** The sub-order numbers an order_keys lookup asks for: one number, or several (IN). */
export interface OrderKeyLookup {
  readonly app_id: string;
  /** Omitted: every platform of the app (the console search without a platform filter). */
  readonly platform?: string;
  readonly sub_order_ids: string | readonly string[];
}

/**
 * B1-09x (FU-ORDERS-OWN-LOOKUP-INDEX, D10-853): "this app.orders row is the one app.order_keys holds
 * for (app, platform, sub number)", as `(order_id, attr_at) IN (SELECT k.order_id, k.attr_at FROM
 * order_keys k WHERE …)`. The sub number is matched on order_keys (PK platform, sub_order_id), and
 * the orders row is then reached by its PK (order_id, attr_at) instead of filtering
 * orders.sub_order_id, which has no index. Same rows as `orders.app_id = … AND orders.platform = …
 * AND orders.sub_order_id = …`: orders_identity_fkey ties every orders row to the order_keys row of
 * the same (order_id, attr_at, app_id, platform, sub_order_id). Exact comparison only (no pdd
 * hyphen stripping). For a query on app.orders without alias, under `.withSchema('app')`.
 */
export function orderKeyMatch(
  eb: ExpressionBuilder<DB, 'orders'>,
  lookup: OrderKeyLookup,
): Expression<SqlBool> {
  let keys = eb
    .selectFrom('order_keys as k')
    .select(['k.order_id', 'k.attr_at'])
    .where('k.app_id', '=', lookup.app_id);
  if (lookup.platform !== undefined) keys = keys.where('k.platform', '=', lookup.platform);
  const subs = lookup.sub_order_ids;
  keys =
    typeof subs === 'string'
      ? keys.where('k.sub_order_id', '=', subs)
      : keys.where('k.sub_order_id', 'in', [...subs]);
  return eb(eb.refTuple('order_id', 'attr_at'), 'in', keys.$asTuple('order_id', 'attr_at'));
}

export interface DropInput {
  readonly app_id: string;
  readonly platform: string;
  readonly sub_order_id: string;
  readonly reason: string;
  /** Accounting date YYYY-MM-DD (+08:00). */
  readonly date: string;
  /**
   * B1-08zzl（S1-1）：丢弃键的建键时刻，调用方取注入 Clock 的当前时刻；显式写进 created_at，与补发截止
   * （Clock.now() 减宽限）同一个时钟，不用库的 DEFAULT now()。
   */
  readonly at: Date;
}

/**
 * BR-ATTR-02 丢弃计数：drop_keys 已有同键时不计；第一次写入时 drops(app, platform, date, reason)
 * 原子 +1。返回是否第一次写入。
 */
export async function recordDrop(trx: Trx, input: DropInput): Promise<boolean> {
  const app = trx.withSchema('app');
  const inserted = await app
    .insertInto('order_sync_drop_keys')
    .values({
      app_id: input.app_id,
      platform: input.platform,
      sub_order_id: input.sub_order_id,
      reason: input.reason,
      created_at: input.at,
    })
    .onConflict((oc) => oc.columns(['app_id', 'platform', 'sub_order_id', 'reason']).doNothing())
    .executeTakeFirst();
  if ((inserted.numInsertedOrUpdatedRows ?? 0n) === 0n) return false;
  await app
    .insertInto('order_sync_drops')
    .values({
      app_id: input.app_id,
      platform: input.platform,
      date: input.date,
      reason: input.reason,
      count: 1n,
    })
    .onConflict((oc) =>
      oc
        .columns(['app_id', 'platform', 'date', 'reason'])
        .doUpdateSet({ count: sql<bigint>`order_sync_drops.count + 1` }),
    )
    .execute();
  return true;
}

/** 丢弃键 (app_id, platform, sub_order_id, reason)：order_sync_drop_keys 与 sync_drop_alert_sent 共用。 */
export interface DropAlertKey {
  readonly app_id: string;
  readonly platform: string;
  readonly sub_order_id: string;
  readonly reason: string;
}

/**
 * B1-08zzl（D10-4036 乙）：记该丢弃键的告警已发（sync_drop_alert_sent 只增；同键已有行时什么也不写）。在 P1 发出
 * 之后调用，不在丢弃键的事务里：漏写只会让补发再发一次（至少一次）。created_at 取注入的 Clock。
 */
export async function recordDropAlertSent(
  db: Kysely<DB>,
  key: DropAlertKey,
  at: Date,
): Promise<void> {
  await db
    .withSchema('app')
    .insertInto('sync_drop_alert_sent')
    .values({
      app_id: key.app_id,
      platform: key.platform,
      sub_order_id: key.sub_order_id,
      reason: key.reason,
      created_at: at,
    })
    .onConflict((oc) => oc.constraint('sync_drop_alert_sent_key').doNothing())
    .execute();
}

/**
 * B1-08zzl：本 App、本平台、该原因、建键早于 before（调用方按注入的 Clock 减宽限算，不读库时钟）且还没有已发行的
 * 丢弃键，按建键先后至多 limit 条。只读，不取行锁：并发的两轮可能读到同一批键（告警至少一次，D10-3163）。
 */
export async function readUnsentDropAlerts(
  db: Kysely<DB>,
  scope: {
    readonly app_id: string;
    readonly platform: string;
    readonly reason: string;
    readonly before: Date;
    readonly limit: number;
  },
): Promise<DropAlertKey[]> {
  return db
    .withSchema('app')
    .selectFrom('order_sync_drop_keys as k')
    .select(['k.app_id', 'k.platform', 'k.sub_order_id', 'k.reason'])
    .where('k.app_id', '=', scope.app_id)
    .where('k.platform', '=', scope.platform)
    .where('k.reason', '=', scope.reason)
    .where('k.created_at', '<', scope.before)
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('sync_drop_alert_sent as s')
            .select(sql.lit(1).as('one'))
            .whereRef('s.app_id', '=', 'k.app_id')
            .whereRef('s.platform', '=', 'k.platform')
            .whereRef('s.sub_order_id', '=', 'k.sub_order_id')
            .whereRef('s.reason', '=', 'k.reason'),
        ),
      ),
    )
    .orderBy('k.created_at')
    .orderBy('k.id')
    .limit(scope.limit)
    .execute();
}

export type SyncCounter = 'attr_param_invalid' | 'attr_binding_miss' | 'order_sync_no_mtime';

/** order_sync_counters(app, platform, date, counter) 原子 +1。 */
export async function bumpCounter(
  trx: Trx,
  input: { app_id: string; platform: string; date: string; counter: SyncCounter },
): Promise<void> {
  await trx
    .withSchema('app')
    .insertInto('order_sync_counters')
    .values({ ...input, count: 1n })
    .onConflict((oc) =>
      oc
        .columns(['app_id', 'platform', 'date', 'counter'])
        .doUpdateSet({ count: sql<bigint>`order_sync_counters.count + 1` }),
    )
    .execute();
}

/** order_sync_pending.reason 本模块写的取值（db/schema.sql 的 CHECK；快照相关四个为 B1-08k）。 */
export type PendingReason =
  | 'UNMAPPED_STATUS'
  // B1-04zzab: a Taobao punish row reported unfrozen (punish_status '1'; BR-FUND-22 决-06 实测前 A).
  | 'UNFREEZE_SIGNAL'
  | 'ILLEGAL_TRANSITION'
  | 'NO_RECEIVED_AT'
  | 'SERVICE_FEE_RATE_MISSING'
  | 'RULE_VERSION_PLATFORM_MISSING'
  | 'TLJ_FACE_VALUE_UNMATCHED'
  | 'AMOUNT_PARSE_FAILED'
  | 'ORDER_ROW_INVALID';

/**
 * B2-19a：该子订单在这页归档之后还有被拒收的报文：open 的 ORDER_ROW_INVALID（好行一到就解决），或 open 的
 * ILLEGAL_TRANSITION / UNMAPPED_STATUS（已入账的单收到表外码也是整条拒收）且归档号为空或比这页大。先后只比归档号，
 * 不比时刻；合并进去的后一次拒收由 writePending 的 trackRawPayload 推进归档号。
 */
export async function hasNewerRefused(
  trx: Trx,
  input: {
    readonly app_id: string;
    readonly platform: string;
    readonly sub_order_id: string;
    readonly raw_payload_id: bigint;
  },
): Promise<boolean> {
  const row = await trx
    .withSchema('app')
    .selectFrom('order_sync_pending')
    .select('id')
    .where('app_id', '=', input.app_id)
    .where('platform', '=', input.platform)
    .where('sub_order_id', '=', input.sub_order_id)
    .where('status', '=', 'open')
    .where((eb) =>
      eb.or([
        eb('reason', '=', 'ORDER_ROW_INVALID'),
        eb.and([
          eb('reason', 'in', ['ILLEGAL_TRANSITION', 'UNMAPPED_STATUS']),
          eb.or([
            eb('raw_payload_id', 'is', null),
            eb('raw_payload_id', '>', input.raw_payload_id),
          ]),
        ]),
      ]),
    )
    .limit(1)
    .executeTakeFirst();
  return row !== undefined;
}

export interface PendingInput {
  readonly app_id: string;
  readonly platform: string;
  readonly sub_order_id: string;
  readonly order_id: string | null;
  readonly reason: PendingReason;
  readonly raw_status: string | null;
  readonly raw_payload_id: bigint | null;
  readonly detected_at: Date;
  /** 判定说明（B1-08i：非法迁移的状态与事件），不含个人信息；同键 open 已存在时不改。 */
  readonly detail?: string | null;
}

export interface PendingWrite {
  /** 该 open 记录的 id（新插入或已存在的那条；B1-08i 的告警事件据此派生事件 ID），驱动未回行时为 null。 */
  readonly id: bigint | null;
  /**
   * B1-04zs：真重复，即同键 open 已存在，且存量行的 raw_status、detail 都与本次写入值相同。新开或任一列不同为
   * false；驱动未回行时无从判断，也为 false，告警宁多不漏。
   */
  readonly repeat: boolean;
}

export interface PendingWriteOptions {
  /**
   * B2-19a：同键 open 已存在时另更新它的 raw_payload_id：存量或本次任一边没号 → 空，都有 → 取大的。一旦为空就保持为空，
   * 直到该行关闭。缺省不碰这一列。
   */
  readonly trackRawPayload?: boolean;
}

/** GREATEST 略过 NULL，所以先判空：后到的号不一定比没号的那次新，不能拿来补空。 */
const LATEST_RAW_PAYLOAD = sql<
  bigint | null
>`case when order_sync_pending.raw_payload_id is null or excluded.raw_payload_id is null then null else greatest(order_sync_pending.raw_payload_id, excluded.raw_payload_id) end`;

/**
 * 待处理记录：同键 open 记录已存在时只更新 detected_at（order_sync_pending_open_key），PendingWriteOptions 另说的除外。
 * 「真重复」取自同一条语句的返回值，不先查后写：xmax = 0 只出现在新插入的行上，走 DO UPDATE 的行带着冲突时加的行锁；DO UPDATE 不改
 * raw_status、detail，返回的就是存量值。不用 RETURNING old：那是 PostgreSQL 18 才有的写法，而 ADR-0001 留着
 * 退回 17 的路。
 */
export async function writePending(
  trx: Trx,
  input: PendingInput,
  options: PendingWriteOptions = {},
): Promise<PendingWrite> {
  const row = await trx
    .withSchema('app')
    .insertInto('order_sync_pending')
    // B1-08t：新插入行的 created_at 取 Clock（= detected_at），不用库时间；同键冲突只刷新 detected_at。
    .values({ ...input, status: 'open', created_at: input.detected_at })
    .onConflict((oc) =>
      oc
        .columns(['app_id', 'platform', 'sub_order_id', 'reason'])
        .where('status', '=', sql.lit('open'))
        .doUpdateSet((eb) => ({
          detected_at: eb.ref('excluded.detected_at'),
          ...(options.trackRawPayload === true ? { raw_payload_id: LATEST_RAW_PAYLOAD } : {}),
        })),
    )
    .returning(['id', 'raw_status', 'detail', sql<boolean>`(xmax = 0)`.as('inserted')])
    .executeTakeFirst();
  const repeat =
    row !== undefined &&
    !row.inserted &&
    row.raw_status === input.raw_status &&
    row.detail === (input.detail ?? null);
  return { id: row?.id ?? null, repeat };
}

/** 同 writePending，只要 open 记录的 id；驱动未回行时为 null。 */
export async function upsertPending(trx: Trx, input: PendingInput): Promise<bigint | null> {
  return (await writePending(trx, input)).id;
}

/**
 * B1-04zv：把同键 open 记录置 resolved（系统解决，resolved_by 为空）。只改 status='open' 的行：已 resolved、
 * dismissed 的不动。没有 open 记录时什么也不写。
 */
export async function resolveOpenPending(
  trx: Trx,
  key: {
    readonly app_id: string;
    readonly platform: string;
    readonly sub_order_id: string;
    readonly reason: PendingReason;
  },
  resolution: { readonly resolved_at: Date; readonly resolution_note: string },
): Promise<void> {
  // 不直接 UPDATE：绝大多数好行没有 open 记录，无事不写，unchanged 路径才是零写入。调用方已持订单 xact 锁，隔离
  // 写入也持同一把锁，同单上先查后写是串行的。
  const open = await trx
    .withSchema('app')
    .selectFrom('order_sync_pending')
    .select('id')
    .where('app_id', '=', key.app_id)
    .where('platform', '=', key.platform)
    .where('sub_order_id', '=', key.sub_order_id)
    .where('reason', '=', key.reason)
    .where('status', '=', 'open')
    .limit(1)
    .executeTakeFirst();
  if (open === undefined) return;
  await trx
    .withSchema('app')
    .updateTable('order_sync_pending')
    .set({ ...resolution, status: 'resolved', resolved_by: null })
    .where('app_id', '=', key.app_id)
    .where('platform', '=', key.platform)
    .where('sub_order_id', '=', key.sub_order_id)
    .where('reason', '=', key.reason)
    .where('status', '=', 'open')
    .execute();
}

/**
 * B1-08k（BR-CALC-11 细则 ③）：该单 order_status_history 里平台状态首条进入 PAID / RECEIVED / SETTLED 的时刻；
 * 没有为 null。
 */
export async function readFirstPaidAt(
  trx: Trx,
  order: { app_id: string; order_id: string },
): Promise<Date | null> {
  const row = await trx
    .withSchema('app')
    .selectFrom('order_status_history')
    .select('at')
    .where('app_id', '=', order.app_id)
    .where('order_id', '=', order.order_id)
    .where('field', '=', 'platform')
    .where('to_status', 'in', ['PAID', 'RECEIVED', 'SETTLED'])
    .orderBy('at')
    .orderBy('id')
    .limit(1)
    .executeTakeFirst();
  return row?.at ?? null;
}

/** 已有子订单的同步更新（B1-08i）：只插入，不改不删（order_status_history append_only）。 */
export async function insertPlatformHistory(
  trx: Trx,
  order: { app_id: string; order_id: string },
  history: readonly HistoryInput[],
  at: Date,
): Promise<void> {
  for (const step of history) {
    await trx
      .withSchema('app')
      .insertInto('order_status_history')
      .values({
        app_id: order.app_id,
        order_id: order.order_id,
        field: 'platform',
        from_status: step.from_status,
        event: step.event,
        to_status: step.to_status,
        source: 'sync',
        at,
      })
      .execute();
  }
}

export interface HistoryInput {
  readonly from_status: string | null;
  readonly event: string;
  readonly to_status: string;
}

/**
 * 新子订单：先插 order_keys 拿到 order_id，再写分区表 orders（不写 rebate_status，库默认
 * UNATTRIBUTED，settlement 是唯一写者），然后按顺序写 history。
 */
export async function insertImportedOrder(
  trx: Trx,
  key: { platform: string; sub_order_id: string; order_id: string; app_id: string; attr_at: Date },
  order: Omit<Insertable<DB['orders']>, 'rebate_status'>,
  history: readonly HistoryInput[],
  at: Date,
): Promise<void> {
  const app = trx.withSchema('app');
  await app.insertInto('order_keys').values(key).execute();
  await app.insertInto('orders').values(order).execute();
  for (const step of history) {
    await app
      .insertInto('order_status_history')
      .values({
        app_id: key.app_id,
        order_id: key.order_id,
        field: 'platform',
        from_status: step.from_status,
        event: step.event,
        to_status: step.to_status,
        source: 'sync',
        at,
      })
      .execute();
  }
}

/** B1-18c（BR-CALC-25 细则）：配置键 union.<platform>.subsidy_itemized。 */
export function subsidyItemizedKey(platform: string): string {
  return `union.${platform}.subsidy_itemized`;
}

/**
 * B1-18c（BR-CALC-25 细则「按平台配置 union.<platform>.subsidy_itemized（boolean，默认 true）」）：本事务内读该
 * App 的配置值（content 的 config_items，只读，不写）。只有 JSON false 算「未单列」；未设值与其他值都按 true
 * （08 默认）。只供未装配场景（流水线未注入 subsidyItemized 端口：直接搭流水线的调用方与规则测试）；生产经
 * worker-runtime 的 ports.subsidyItemized 走 content 的配置读取入口。
 */
export async function readSubsidyItemized(
  trx: Trx,
  appId: string,
  platform: string,
): Promise<boolean> {
  const row = await trx
    .withSchema('app')
    .selectFrom('config_items')
    .select('value')
    .where('app_id', '=', appId)
    .where('key', '=', subsidyItemizedKey(platform))
    .executeTakeFirst();
  return row?.value !== false;
}
