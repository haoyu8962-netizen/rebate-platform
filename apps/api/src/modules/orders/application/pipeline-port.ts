// B1-08h：归因流水线主事务（BR-ATTR-01；规划/02 §7.3、§18；D10-35）。每个子订单一个事务：
// 第一句取该子订单的 advisory 锁，锁后重读 order_keys；判定全部完成后才写库。
// - 已存在：app 不同 → 零写入、P1 告警；同 App → 乱序（可选）→ content_hash 短路 → updateStep（B1-08i）。
// - 注入 events（B1-08i）时，经这同一个总线、同一事务：首次入库在 rebate.onImported 之后发 order.created，
//   淘宝绑定冲突随后发 order.attr_binding_conflict；首态为表外事件（非法首态）在写待处理之后发
//   order.illegal_transition（application/alert-events.ts）。入队抛错整事务回滚。
// - 新子订单：① App 归属（推广位白名单）→ attr_at（定金优先）→ 同步起点 → 首态（表外码 / 非法首态只写
//   pending，不建行）→ ② 用户归属 → ④ buy_type → 写 order_keys、orders、history（+ NO_RECEIVED_AT）、
//   未归因计数、无 mtime 计数（开启排序时）→ rebate.onImported（同事务）。①、无付款时间、同步起点之前 → 只记丢弃计数。
// - ⑤ 来源回填（B1-08j，BR-ATTR-15）：② 成功且注入 sources 时在判定阶段经端口匹配，四列随 orders INSERT 写入；
//   端口抛错整事务回滚。B1-08p：orders.shop_id 写报文店铺（未归因也写），店铺一并交给回填；店铺字段存在但
//   本条为空、场景已知且无 exact / product 命中 → 四列保持 NULL 待补（不写 none，domain/source-shop.ts）。
// - ⑥ 分佣快照（B1-08k，BR-ATTR-01 ⑥ / BR-CALC-10）：注入 snapshots 且首次入库即已归因、PAID+ 时，判定阶段定
//   paid_at_source（随 INSERT 写），history、待处理之后、rebate.onImported 之前同事务调端口
//   （application/commission-snapshot-step.ts）；结果经 ImportedOrder.snapshot 交 settlement。未注入时整步跳过，
//   ImportedOrder 不带 snapshot 字段（与 B1-08h 一致，D10-69）。
// - ③ 黑名单（B1-09b，BR-ATTR-26）：注入 blacklist 时，② 之后经 risk 名单端口同事务查询（只读）；rebate.onImported
//   之后按重读的返利状态处置（application/blacklist-step.ts）：写命中 → 未入账经 rebate.onBlacklistHit（R6）、
//   已入账入队 order.blacklist_hit_after_credit、VOID / CLAWED_BACK 不处理。将经 R6 作废的订单不生成快照。
//   不改 user_id、buy_type；未注入时整步跳过。
// - B1-04zg（D10-529）：京东 14、40 在进事务、走任何分支之前写一条 order_source_mismatch，不改后续流程；
//   京东 15 待付款的 NO_PAY_TIME 丢弃照记，不写 warn（domain/jd-status.ts）。
// - B1-04zv（D10-570）：结果是 inserted、updated、unchanged 时，同事务解决该单 open 的 ORDER_ROW_INVALID
//   （application/row-quarantine.ts），解决写失败整事务回滚；丢弃、app_conflict、stale、整条拒收都不解决。
// - B2-04zj（BR-FUND-01 P12、BR-FUND-09）：首次入库即已结算且报文给了结算额 → 随 INSERT 写结算佣金列，紧接着同事务
//   经 rebate.settlements 记一条 API 记录；首次入库没有 STATEMENT 可读。union_settled_at 报文给了就写（BR-FUND-04 ①）。
// - B1-18c（BR-CALC-18、BR-CALC-25）：orders.subsidy_commission_fen 写适配器给的补贴类佣金（没给为 NULL），快照入参取
//   同一个值；判定阶段读 union.<platform>.subsidy_itemized（注入 subsidyItemized 端口，未注入时本事务读该 App 的
//   config_items，未设值按 true），为 false 时随 INSERT 置 credit_requires_settle=true。不设 hold、不改 N。
// - B1-08zzc（BR-ATTR-02、D10-3355）：① 经 pids.slotCandidates 取按本平台推广位键命中的行（淘宝：登记行 adzone =
//   订单 adzone_id，由 union 从 mm_ 末段或纯数字取；京东、拼多多：pid 等值）。候选行带 site_id（淘宝）时再核对订单
//   site_id：相等的那行命中；订单缺 site_id → PID_NOT_OURS；都不等 → SITE_MISMATCH（先于无付款时间与同步起点），
//   丢弃计数首次写入时发一条 P1 日志告警。候选为空 → PID_NOT_OURS。
//   r2（D10-3406）：淘宝命中后 orders.pid 写命中那一行 union_pids.pid 的原值（mm_ 或纯数字，BR-CALC-19 /
//   BR-ATTR-15：后续 pid_scene 按它等值查得到）；京东、拼多多仍写订单推广位（与命中行 pid 相同）。SITE_MISMATCH
//   的 P1 只在丢弃键首次插入、且本事务提交成功之后发：回调里记下待发，execute resolve 后再发，回滚 / 抛错不发。
// - B1-08zzl（D10-4036 乙，至少一次）：丢弃键表本身就是待发来源，sync_drop_alert_sent 记已发（只增）。首发：提交后
//   发 P1，再插已发行（ON CONFLICT DO NOTHING），插失败只 warn、本单照常返回。补发：redispatchDropAlerts 由订单同步
//   每轮调用，取本 App 本平台、建键早于 Clock.now() 减宽限、没有已发行的 SITE_MISMATCH 键，逐条发 P1 再插已发行；
//   不取行锁，并发两轮可能同键各发一次（D10-3163）。丢弃判定、丢弃键与丢弃计数不变。
// - B2-19a（BR-FUND-02）：京东 17 带已结算信号的首态按 PLATFORM_SETTLED（P12，domain/order-event.ts）；ctx.archived 是日跑
//   从旧归档重映射来的 DTO，锁内重核后才走更新，不满足即 stale。京东 17 内容没变（unchanged）而单仍 RECEIVED 时，
//   orders.raw_payload_id 跟到本次归档（本次没归档即置空）：payMonth 不进 DTO，只看内容会让补拉留在旧 payMonth 那页上。
// 日志只打平铺字段（platform、app_id、reason、outcome），不打子订单号与买家参数。
import { accountingDate } from '@couli/domain';
import type { DB } from '@couli/db';
import type { Insertable, Selectable, Transaction } from 'kysely';
import { newUuidV7 } from '../../platform/index.ts';
import type { RegisteredPlatform, UnionOrder, UnionOrderAttrParams } from '../../union/index.ts';
import { isKnownPidScene } from '../domain/attribution.ts';
import {
  isPaidOrLater,
  planCommissionSnapshot,
  snapshotPaidAtSource,
  type CommissionSnapshotPlan,
  type PlanCommissionSnapshotInput,
} from '../domain/commission-snapshot.ts';
import { orderContentHash, repeatsStoredContent } from '../domain/content-hash.ts';
import { planImportState } from '../domain/import-state.ts';
import {
  isAwaitingPaymentDrop,
  isFinishedReport,
  isOrderSourceMismatch,
} from '../domain/jd-status.ts';
import { mapOrderStatus } from '../domain/order-event.ts';
import { rawItemId, rawPayloadId } from '../domain/order-fields.ts';
import { orderDisplayPatch } from '../domain/order-display.ts';
import { incomingShopId, shouldDeferOrderSource } from '../domain/source-shop.ts';
import { reportedSettleFen } from '../domain/update-plan.ts';
import { lockOrderKey } from '../infra/order-lock.ts';
import {
  bumpCounter,
  writeOrderDisplay,
  hasNewerRefused,
  insertImportedOrder,
  moveRawPayload,
  readOrder,
  readOrderKey,
  readSubsidyItemized,
  readUnsentDropAlerts,
  recordDrop,
  recordDropAlertSent,
  type DropAlertKey,
  upsertPending,
  type OrderKeyRow,
} from '../infra/pipeline-store.ts';
import { publishBindingConflict, publishIllegalTransition } from './alert-events.ts';
import { attributeOrderUser } from './attribute-user.ts';
import { decideBuyType } from './buy-type-step.ts';
import {
  applyOrderBlacklist,
  blacklistVoids,
  checkOrderBlacklist,
  type OrderBlacklistCheck,
  type OrderBlacklistRebatePort,
} from './blacklist-step.ts';
import { runCommissionSnapshot, type SnapshotOutcome } from './commission-snapshot-step.ts';
import { ROW_INVALID_SETTLED_BY, quarantineRows, resolveRowInvalid } from './row-quarantine.ts';
import { backfillOrderSource, sourceColumns } from './source-backfill.ts';
import {
  matchOrderSlot,
  type OrderPipeline,
  type OrderPipelineContext,
  type OrderPipelineDeps,
  type OrderPipelineResult,
} from './pipeline-types.ts';
import type { SyncLogger } from './sync-ports.ts';
import type { OrderUpdateDeps } from './update-step.ts';

export type { OrderPipeline, OrderPipelineContext, OrderPipelinePort } from './pipeline-types.ts';

export type DropReason = 'PID_NOT_OURS' | 'SITE_MISMATCH' | 'NO_PAY_TIME' | 'BEFORE_SYNC_START';

/**
 * B1-08zzl：补发只取建键早于 Clock.now() 减这段宽限的键，留时间给正在提交的事务自己首发（规则测试 [AC-B1-08zzl#6]）。
 * 任务书给的默认值（台账 ③「常量，如 5 分钟」）。
 */
export const DROP_ALERT_GRACE_MS = 5 * 60_000;
/** B1-08zzl：每轮补发至多这么多个键，剩下的下一轮再补；任务书未定，实现取的默认值。 */
export const DROP_ALERT_REDISPATCH_LIMIT = 500;

/** B1-08zzl：订单同步每轮在账号核对之后调用的 SITE_MISMATCH 告警补发；返回本轮补发的键数。 */
export interface DropAlertRedispatchPort {
  redispatchDropAlerts(scope: {
    readonly app_id: string;
    readonly platform: RegisteredPlatform;
  }): Promise<number>;
}

/**
 * B1-08zzl（S1-2）：P1 能否真正发出——只有它为真时才记已发行；首发与补发共用这一个判定。
 * 做法取「端口上的可选方法」：SyncLogger 只 Pick 了 info / warn / error，这里按结构读可选的
 * isLevelEnabled（生产注入的是 pino 根 logger，带这个方法，LOG_LEVEL 高于 error 时返回 false）；
 * 没有这个方法的 logger 视为不按级别过滤（如测试里的假日志，每次调用都收得到），按启用处理。
 * 级别关着时每轮补发的 P1 只是被过滤，不记已发行，级别打开后的下一轮补发恰好补上。
 */
function errorLevelEnabled(logger: SyncLogger & { readonly isLevelEnabled?: unknown }): boolean {
  const probe = logger.isLevelEnabled;
  if (typeof probe !== 'function') return true;
  return (probe as (level: string) => unknown).call(logger, 'error') === true;
}

const NO_PARAMS: UnionOrderAttrParams = {
  relation_id: null,
  custom_parameters: null,
  sub_union_id: null,
};

/** 首次入库不写 rebate_status（settlement 是唯一写者），本次处理前即库默认值。 */
const IMPORTED_REBATE_STATUS = 'UNATTRIBUTED';

export function createOrderPipeline(
  deps: OrderPipelineDeps & {
    /** B2-04zj：更新步用的同一个 rebate 对象；settlements 见 OrderUpdateDeps。 */
    readonly rebate: Pick<OrderUpdateDeps['rebate'], 'settlements'>;
    /**
     * B1-18c（BR-CALC-25）：该 App 该平台的 union.<platform>.subsidy_itemized（未设值 true）；只读，在本事务内调用。
     * 生产经 worker-runtime 的 ports.subsidyItemized（app.module 经 content 的配置读取入口）注入。未注入的回退
     * （infra/pipeline-store.ts readSubsidyItemized，本事务直读 config_items）只供未装配场景：直接搭流水线的
     * 调用方与规则测试（test/spec/orders/subsidy-itemized 不注入端口而期望配置生效）。
     */
    readonly subsidyItemized?: (
      trx: Transaction<DB>,
      appId: string,
      platform: RegisteredPlatform,
    ) => Promise<boolean>;
  },
): OrderPipeline & DropAlertRedispatchPort {
  const log = deps.logger;
  const subsidyItemized = deps.subsidyItemized ?? readSubsidyItemized;
  const onBlacklistHit = deps.rebate.onBlacklistHit;

  /** 写丢弃键并计数；返回是否首次写入（同一子订单同一原因只计一次）。 */
  async function countDrop(
    trx: Transaction<DB>,
    order: UnionOrder & { sub_order_id: string },
    ctx: OrderPipelineContext,
    reason: DropReason,
    attrAt: Date | null,
  ): Promise<boolean> {
    // 待编排裁定 2：无 attr_at 的丢弃按 Clock.now() 的 +08:00 日计数。
    // B1-08zzl（S1-1）：建键时刻也取这次的 Clock.now()，与补发截止同一个时钟。
    const now = deps.clock.now();
    const date = accountingDate(attrAt ?? now);
    return recordDrop(trx, {
      app_id: ctx.app_id,
      platform: order.platform,
      sub_order_id: order.sub_order_id,
      reason,
      date,
      at: now,
    });
  }

  async function drop(
    trx: Transaction<DB>,
    order: UnionOrder & { sub_order_id: string },
    ctx: OrderPipelineContext,
    reason: DropReason,
    attrAt: Date | null,
  ): Promise<OrderPipelineResult> {
    await countDrop(trx, order, ctx, reason, attrAt);
    return { kind: 'dropped', reason };
  }

  /**
   * BR-ATTR-02：淘宝 adzone 命中而 site_id 不符 → 不入库、照 PID_NOT_OURS 计数，并发 P1（订单模块现有的日志告警出口）。
   * 告警只在该子订单首次记这条丢弃时发，重拉同一单不重复；字段只有平台、App 与原因，不含订单号、金额、会员标识。
   * r2（D10-3406）：这里只把告警记进本次事务的 afterCommit，由 process 在事务提交成功后发；回滚时丢弃键与告警一起作废。
   * B1-08zzl：提交后发 P1 再插已发行；提交回执丢失（execute 抛错）时两者都不做，由订单同步的补发兜底。
   */
  async function dropSiteMismatch(
    trx: Transaction<DB>,
    order: UnionOrder & { sub_order_id: string },
    ctx: OrderPipelineContext,
    platform: RegisteredPlatform,
    attrAt: Date | null,
    afterCommit: (() => Promise<void>)[],
  ): Promise<OrderPipelineResult> {
    const first = await countDrop(trx, order, ctx, 'SITE_MISMATCH', attrAt);
    if (first) {
      const key: DropAlertKey = {
        app_id: ctx.app_id,
        platform,
        sub_order_id: order.sub_order_id,
        reason: 'SITE_MISMATCH',
      };
      afterCommit.push(() => sendSiteMismatchAlert(key));
    }
    return { kind: 'dropped', reason: 'SITE_MISMATCH' };
  }

  /**
   * B1-08zzl：发一条 SITE_MISMATCH 的 P1（字段照 B1-08zzc：平台、App、原因、outcome；不含订单号、金额、会员标识），
   * 紧接着插该键的已发行。插失败只 warn（字段同样不含订单号），不抛：键没有已发行，下一轮补发会再发一次。
   * S1-2：首发与补发都走这里；P1 没真正交给日志出口（无 logger 或 error 级别被过滤）时不插已发行，留给补发。
   */
  async function sendSiteMismatchAlert(key: DropAlertKey): Promise<void> {
    if (log === undefined || !errorLevelEnabled(log)) return;
    log.error(
      {
        alert: 'P1',
        platform: key.platform,
        app_id: key.app_id,
        reason: 'SITE_MISMATCH',
        outcome: 'dropped',
      },
      'taobao order adzone registered under another site_id',
    );
    try {
      await recordDropAlertSent(deps.db, key, deps.clock.now());
    } catch (error) {
      log.warn(
        {
          platform: key.platform,
          app_id: key.app_id,
          reason: key.reason,
          outcome: 'alert_sent_record_failed',
          error_name: error instanceof Error ? error.name : typeof error,
        },
        'drop alert sent record failed; the order sync will alert again',
      );
    }
  }

  /** BR-ATTR-01：开启乱序判定（attr.mtime_ordering）而平台没有返回修改时间。 */
  function missingMtime(order: UnionOrder, platform: RegisteredPlatform): boolean {
    return (deps.mtimeOrdering?.(platform) ?? false) && (order.modified_at ?? null) === null;
  }

  /** order_sync_no_mtime(platform, date) +1，date = attr_at 的 +08:00 日；随调用方事务提交或回滚。 */
  async function countNoMtime(
    trx: Transaction<DB>,
    ctx: OrderPipelineContext,
    platform: RegisteredPlatform,
    attrAt: Date,
  ): Promise<void> {
    await bumpCounter(trx, {
      app_id: ctx.app_id,
      platform,
      date: accountingDate(attrAt),
      counter: 'order_sync_no_mtime',
    });
  }

  /** B2-19a：锁内重核旧归档仍是这张单最后的报文，且单仍待结算（OrderPipelineContext.archived）。 */
  async function archiveStands(
    trx: Transaction<DB>,
    current: Selectable<DB['orders']>,
    archived: NonNullable<OrderPipelineContext['archived']>,
  ): Promise<boolean> {
    const stored = current.raw_payload_id;
    if (current.platform_status !== 'RECEIVED' || stored === null) return false;
    if (stored.toString(10) !== archived.raw_payload_id) return false;
    return !(await hasNewerRefused(trx, { ...current, raw_payload_id: stored }));
  }

  /**
   * B2-19a：内容没变的同步报文仍可能换了 payMonth（不进 DTO）。待结算的单归档号跟到这页，补拉按最新的判：
   * 这次没归档 → 置空（补拉不拿旧页结算）；原来没有号 → 补上；都有 → 只在新号更大时推进。补拉自己不写。
   */
  async function followArchive(
    trx: Transaction<DB>,
    current: Selectable<DB['orders']>,
    order: UnionOrder,
    ctx: OrderPipelineContext,
  ): Promise<void> {
    if (ctx.archived !== undefined) return;
    if (current.platform_status !== 'RECEIVED' || !isFinishedReport(order)) return;
    const incoming = rawPayloadId(order);
    const stored = current.raw_payload_id;
    if (incoming === stored) return;
    if (incoming !== null && stored !== null && incoming < stored) return;
    await moveRawPayload(trx, current, incoming);
  }

  async function existing(
    trx: Transaction<DB>,
    key: OrderKeyRow,
    received: UnionOrder,
    ctx: OrderPipelineContext,
    platform: RegisteredPlatform,
  ): Promise<OrderPipelineResult> {
    if (key.app_id !== ctx.app_id) {
      // BR-ATTR-22：order_keys 已属其他 App → 不得更新订单，P1 告警。
      log?.error(
        { alert: 'P1', platform, app_id: ctx.app_id, outcome: 'app_conflict' },
        'order key belongs to another app',
      );
      return { kind: 'app_conflict', order_id: key.order_id };
    }
    const current = await readOrder(trx, key);
    if (current === undefined) {
      throw new Error('ORDER_ROW_MISSING: order_keys 有键但 orders 无对应行');
    }
    if (ctx.archived !== undefined && !(await archiveStands(trx, current, ctx.archived))) {
      log?.info({ platform, app_id: ctx.app_id, outcome: 'stale' }, 'stale archived order dropped');
      return { kind: 'stale', order_id: current.order_id };
    }
    // B1-04zzzzt: a scene 1 row says nothing of the relation id the order has from scene 2: it is
    // judged, and written, with the stored one.
    const order: UnionOrder =
      received.relation_unreported === true && current.relation_id !== null
        ? {
            ...received,
            attr_params: {
              ...(received.attr_params ?? NO_PARAMS),
              relation_id: current.relation_id,
            },
          }
        : received;
    const ordering = deps.mtimeOrdering?.(platform) ?? false;
    if (ordering) {
      const incomingMtime = order.modified_at ?? null;
      if (incomingMtime === null) {
        await countNoMtime(trx, ctx, platform, current.attr_at);
      } else if (
        current.platform_modified_at !== null &&
        incomingMtime.getTime() < current.platform_modified_at.getTime()
      ) {
        log?.info({ platform, app_id: ctx.app_id, outcome: 'stale' }, 'stale order update dropped');
        return { kind: 'stale', order_id: current.order_id };
      }
    }
    if (repeatsStoredContent(order, current.platform_modified_at, current.content_hash)) {
      await followArchive(trx, current, order, ctx);
      await writeOrderDisplay(trx, current, orderDisplayPatch(current, order));
      return { kind: 'unchanged', order_id: current.order_id };
    }
    if (deps.updateStep === undefined) {
      throw new Error('NotImplemented: 已有订单的变更（updateStep，B1-08i）');
    }
    return deps.updateStep.apply(trx, current, order, ctx);
  }

  async function fresh(
    trx: Transaction<DB>,
    order: UnionOrder & { sub_order_id: string },
    ctx: OrderPipelineContext,
    platform: RegisteredPlatform,
    afterCommit: (() => Promise<void>)[],
  ): Promise<OrderPipelineResult> {
    const attrAt = order.deposit_paid_at ?? order.paid_at ?? null;
    // ① App 归属（BR-ATTR-02）：判定顺序 PID_NOT_OURS → SITE_MISMATCH → 无付款时间 → 同步起点（D10-3355）。
    const slot = order.promotion_slot ?? null;
    const match = await matchOrderSlot(deps.pids, {
      appId: ctx.app_id,
      platform,
      unionAccountId: ctx.union_account_id,
      slot,
      siteId: order.site_id ?? null,
    });
    if (match.kind === 'not_ours') return drop(trx, order, ctx, 'PID_NOT_OURS', attrAt);
    if (match.kind === 'site_mismatch') {
      return dropSiteMismatch(trx, order, ctx, platform, attrAt, afterCommit);
    }
    const pidRow = match.row;
    // 归因时点（BR-ATTR-25）：COALESCE(deposit_paid_at, paid_at)；都空不入库。京东 15 待付款是常态，只记丢弃。
    if (attrAt === null) {
      if (!isAwaitingPaymentDrop(platform, order.raw_status ?? null)) {
        log?.warn(
          { platform, app_id: ctx.app_id, reason: 'NO_PAY_TIME', outcome: 'dropped' },
          'order without pay time dropped',
        );
      }
      return drop(trx, order, ctx, 'NO_PAY_TIME', null);
    }
    const syncStartAt = await deps.accounts.syncStartAt({
      appId: ctx.app_id,
      unionAccountId: ctx.union_account_id,
    });
    if (syncStartAt === null || attrAt.getTime() < syncStartAt.getTime()) {
      return drop(trx, order, ctx, 'BEFORE_SYNC_START', attrAt);
    }
    const now = deps.clock.now();
    const payloadId = rawPayloadId(order);
    const rawStatus = order.raw_status ?? null;
    // 首态（BR-FUND-01 / 02）：表外码与非法首态不建订单行，只写待处理。
    const mapped = mapOrderStatus(deps.statusMaps(platform), order);
    const plan =
      mapped.kind === 'event'
        ? planImportState(mapped.event, order.received_at ?? null, order.settled_at ?? null)
        : null;
    if (plan === null || plan.kind === 'pending') {
      const reason = plan === null ? 'UNMAPPED_STATUS' : plan.reason;
      log?.warn(
        { platform, app_id: ctx.app_id, reason, outcome: 'pending' },
        'order status pending',
      );
      const pendingId = await upsertPending(trx, {
        app_id: ctx.app_id,
        platform,
        sub_order_id: order.sub_order_id,
        order_id: null,
        reason,
        raw_status: rawStatus,
        raw_payload_id: payloadId,
        detected_at: now,
      });
      // BR-ATTR-01：迁移表外的首态事件（非法首态）与待处理记录同事务记 order.illegal_transition；
      // 映射表外的码（UNMAPPED_STATUS，BR-FUND-02）只告警进待处理，08 未写该事件。
      if (reason === 'ILLEGAL_TRANSITION') {
        await publishIllegalTransition(deps.events, trx, {
          appId: ctx.app_id,
          orderId: null,
          pendingId,
          platform,
          rule: 'illegal',
          fromStatus: null,
          event: mapped.kind === 'event' ? mapped.event : null,
          outcome: 'rejected',
        });
      }
      return { kind: 'pending', reason };
    }
    // ② 用户归属（BR-ATTR-06 / 07）。
    const params = order.attr_params ?? NO_PARAMS;
    const user = await attributeOrderUser(deps, {
      appId: ctx.app_id,
      platform,
      unionAccountId: ctx.union_account_id,
      params,
      attrAt,
    });
    if (user.kind === 'unattributed' && user.conflict) {
      log?.error(
        { alert: 'P1', event: 'attr_binding_conflict', platform, app_id: ctx.app_id },
        'taobao binding conflict',
      );
    }
    // ③ 黑名单（BR-ATTR-26）：② 之后、④ 之前查询（只读）；未归因订单同样检查（② 失败继续 ③④⑦）。
    const blacklist: OrderBlacklistCheck | null =
      deps.blacklist === undefined
        ? null
        : await checkOrderBlacklist(trx, deps.blacklist, {
            app_id: ctx.app_id,
            platform,
            trade_parent_id: order.parent_order_id ?? null,
            relation_id: params.relation_id,
            union_account_id: ctx.union_account_id,
            attr_at: attrAt,
          });
    // 将经 R6 作废：第 ⑥ 步按作废后的返利状态判资格（BR-ATTR-01 ⑥「未作废」），不生成快照。
    const voiding = blacklistVoids(blacklist, IMPORTED_REBATE_STATUS, deps.rebate);
    // ④ buy_type / scene_basis（BR-ATTR-08）；未归因订单也写。
    if (!isKnownPidScene(pidRow.pid_scene)) {
      log?.warn(
        { platform, app_id: ctx.app_id, pid_scene: pidRow.pid_scene, outcome: 'scene_fallback' },
        'pid_scene not in BR-ATTR-08; buy_type falls back to self',
      );
    }
    // B1-08zza：拼多多带 lk 按本 App 登记的 link 判（同事务读一次，⑤ 复用）；其余照推广位判（buy-type-step.ts）。
    const buyType = await decideBuyType(trx, deps, {
      appId: ctx.app_id,
      platform,
      order,
      params,
      pidScene: pidRow.pid_scene,
      userId: user.user_id,
    });
    const scene = buyType.decision;
    // 按 link 判定时，快照的淘礼金判断取该 link 的场景（与 buy_type 同一依据）。
    const snapshotPidScene =
      scene.scene_basis === 'link' ? (buyType.link?.pid_scene ?? null) : pidRow.pid_scene;
    const itemId = rawItemId(order);
    if (itemId === '') {
      log?.warn({ platform, app_id: ctx.app_id, outcome: 'no_item_id' }, 'order without item id');
    }
    // ⑤ 来源回填（BR-ATTR-15；B1-08j）：只在本次把 user_id 由空写为非空（② 成功）且注入 sources 时，
    // 按订单推广位的 pid_scene 匹配；四列随 orders INSERT 一起写。未归因 / 未注入 → 四列 NULL，不调端口。
    // B1-08p：店铺取本次报文（UnionOrder.shop_id）；none 且店铺显式为空、场景已知 → 四列保持 NULL 待补。
    const shop = incomingShopId(order);
    const matched =
      user.kind === 'attributed' && deps.sources !== undefined
        ? await backfillOrderSource(deps.sources, {
            appId: ctx.app_id,
            platform,
            userId: user.user_id,
            attrAt,
            pidScene: pidRow.pid_scene,
            order,
            shopId: shop ?? null,
            ...(buyType.link === undefined
              ? {}
              : { exactLink: buyType.link?.platform === platform ? buyType.link : null }),
          })
        : null;
    const sourcePending =
      matched !== null &&
      shouldDeferOrderSource({
        source: matched,
        incomingShopId: shop,
        currentShopId: null,
        pidScene: pidRow.pid_scene,
      });
    const source = sourcePending ? null : matched;

    const orderId = newUuidV7(now);
    const attributed = user.kind === 'attributed';
    // ⑥ 分佣快照（B1-08k）：判定先于写库。首次入库 before 为空；预估与结算佣金取将写入的列（BR-CALC-02）；
    // 本次入库即 PAID+ 时首条已付历史就是本事务写的，时刻为 now。未注入端口整步跳过。
    const paidNow = isPaidOrLater(plan.platform_status);
    const settleFen = reportedSettleFen(order, plan);
    // B1-18c（BR-CALC-18）：补贴类佣金按适配器给的值（淘宝 *_for_sdy；京东、拼多多不给 → NULL），不进 N。
    const subsidyFen = order.subsidy_commission_fen ?? null;
    const snapshotInput: PlanCommissionSnapshotInput = {
      before: null,
      after: {
        user_id: user.user_id,
        platform_status: plan.platform_status,
        rebate_status_before: voiding ? 'VOID' : IMPORTED_REBATE_STATUS,
      },
      order: {
        app_id: ctx.app_id,
        order_id: orderId,
        platform,
        buy_type: scene.buy_type,
        activity_type: null,
        is_presale: order.deposit_paid_at != null,
        paid_at: order.paid_at ?? null,
        deposit_paid_at: order.deposit_paid_at ?? null,
        est_commission_fen: order.est_commission_fen ?? null,
        settle_commission_fen: settleFen,
        subsidy_commission_fen: subsidyFen,
      },
      incoming: {
        modified_at: order.modified_at ?? null,
        service_fee_fen: order.service_fee_fen ?? null,
      },
      pidScene: snapshotPidScene,
      movedToPaidNow: paidNow,
      firstPaidAt: paidNow ? now : null,
      now,
    };
    const snapshotPlan: CommissionSnapshotPlan | null =
      deps.snapshots === undefined ? null : planCommissionSnapshot(snapshotInput);
    const paidAtSource =
      snapshotPlan === null ? null : snapshotPaidAtSource(snapshotInput, snapshotPlan);

    const unionSettledAt = order.settled_at ?? null;
    // BR-CALC-25：该平台补贴类佣金未单列（配置 false）→ 入账须等联盟结算值（只在首次入库置 true，不设 hold）。
    const creditRequiresSettle = !(await subsidyItemized(trx, ctx.app_id, platform));

    // —— 判定完成，开始写库 ——
    const row: Omit<Insertable<DB['orders']>, 'rebate_status'> = {
      order_id: orderId,
      app_id: ctx.app_id,
      platform,
      sub_order_id: order.sub_order_id,
      parent_order_id: order.parent_order_id ?? null,
      raw_item_id: itemId,
      // B1-08p：店铺只取联盟订单报文（拼多多 mall_id）；未归因订单也写，缺失为 NULL。
      shop_id: shop ?? null,
      pay_amount_fen: order.paid_fen,
      est_commission_fen: order.est_commission_fen ?? null,
      settle_commission_fen: settleFen,
      subsidy_commission_fen: subsidyFen,
      // B1-08v：联盟报文的平台服务费（拼多多 duo_id_service_fee；淘宝自 B1-04zz 起给实际扣的服务费；京东不给）
      // 按本次报文原样写，缺失为 NULL；未归因订单同样写。
      service_fee_fen: order.service_fee_fen ?? null,
      // B1-08zi（D10-814 ①）：件数与已退件数按报文写（已退件数只有京东给，缺失为 NULL）；at_credit 只由入账定格。
      quantity: order.quantity ?? order.display?.quantity ?? null,
      refunded_quantity: order.refunded_quantity ?? null,
      // B1-08zzp：展示字段；缺失为 NULL，之后哪次报文带了再补。
      title: order.display?.title ?? null,
      image_url: order.display?.image_url ?? null,
      shop_name: order.display?.shop_name ?? null,
      commission_rate_bp: order.display?.commission_rate_bp ?? null,
      // r2（D10-3406，BR-CALC-19 / BR-ATTR-15）：写命中行登记的 pid 原值——淘宝是 mm_ 或纯数字，之后 pid_scene 按它
      // 等值查得到；京东、拼多多按 pid 等值命中，命中行的 pid 就是订单推广位（与原先相同）。
      pid: pidRow.pid,
      relation_id: params.relation_id,
      sub_union_id: params.sub_union_id,
      custom_params: params.custom_parameters,
      user_id: user.user_id,
      user_basis: attributed ? 'param' : null,
      buy_type: scene.buy_type,
      scene_basis: scene.scene_basis,
      // B1-08zzi（D10-3808，BR-CALC-19）：命中时的推广位场景，与快照同一依据（淘宝即命中行；拼多多按 link 判时取
      // link 的场景）；未归因订单也写。之后首份快照、补偿重试、找回审核与指定归属优先读它。
      attr_pid_scene: snapshotPidScene,
      platform_status: plan.platform_status,
      is_presale: order.deposit_paid_at != null,
      deposit_paid_at: order.deposit_paid_at ?? null,
      paid_at: order.paid_at ?? null,
      attr_at: attrAt,
      received_at: plan.received_at,
      settled_at: unionSettledAt,
      union_settled_at: unionSettledAt,
      platform_modified_at: order.modified_at ?? null,
      content_hash: orderContentHash(order),
      raw_payload_id: payloadId,
      ...(source === null ? {} : sourceColumns(source)),
      ...(paidAtSource === null ? {} : { paid_at_source: paidAtSource }),
      // 库默认 false；只写 true（库触发器拒绝 true → false）。
      ...(creditRequiresSettle ? { credit_requires_settle: true } : {}),
    };
    await insertImportedOrder(
      trx,
      {
        platform,
        sub_order_id: order.sub_order_id,
        order_id: orderId,
        app_id: ctx.app_id,
        attr_at: attrAt,
      },
      row,
      plan.history,
      now,
    );
    if (settleFen !== null) {
      await deps.rebate.settlements?.recordApi(trx, {
        appId: ctx.app_id,
        orderId,
        commissionFen: settleFen,
        reportedSettledAt: unionSettledAt,
        orderSettledAt: null,
      });
    }
    if (plan.pending !== null) {
      await upsertPending(trx, {
        app_id: ctx.app_id,
        platform,
        sub_order_id: order.sub_order_id,
        order_id: orderId,
        reason: plan.pending,
        raw_status: rawStatus,
        raw_payload_id: payloadId,
        detected_at: now,
      });
    }
    // 待编排裁定 1：未归因计数按 attr_at 的 +08:00 日，只在首次入库进未归因池时计一次。
    if (user.kind === 'unattributed' && user.counter !== null) {
      await bumpCounter(trx, {
        app_id: ctx.app_id,
        platform,
        date: accountingDate(attrAt),
        counter: user.counter,
      });
    }
    // BR-ATTR-01（D10-39）：开启乱序判定而首次入库也没有 platform_modified_at → 照常按 content_hash
    // 入库，同事务计一次 order_sync_no_mtime；丢弃与只进待处理（不建行）的不计。
    if (missingMtime(order, platform)) await countNoMtime(trx, ctx, platform, attrAt);
    // ⑥ 分佣快照：端口抛错不吞，整事务（含订单、history、待处理）回滚。未注入端口时不带 snapshot 字段。
    const snapshot: SnapshotOutcome | undefined =
      deps.snapshots === undefined || snapshotPlan === null
        ? undefined
        : await runCommissionSnapshot(
            trx,
            deps.snapshots,
            snapshotPlan,
            {
              app_id: ctx.app_id,
              platform,
              sub_order_id: order.sub_order_id,
              order_id: orderId,
              raw_status: rawStatus,
              raw_payload_id: payloadId,
              now,
            },
            log,
          );
    await deps.rebate.onImported(trx, {
      app_id: ctx.app_id,
      order_id: orderId,
      attr_at: attrAt,
      attributed,
      platform_status: plan.platform_status,
      received_at: plan.received_at,
      ...(snapshot === undefined ? {} : { snapshot }),
    });
    // ③ 黑名单的处置：R6 的来源状态由首次入库（R1 / R2）给出，所以在 onImported 之后、按重读的返利状态。
    if (blacklist !== null && deps.blacklist !== undefined) {
      const stored = await readOrder(trx, {
        order_id: orderId,
        app_id: ctx.app_id,
        attr_at: attrAt,
      });
      if (stored === undefined) throw new Error('ORDER_ROW_MISSING: 首次入库后重读不到订单行');
      await applyOrderBlacklist(
        trx,
        {
          blacklist: deps.blacklist,
          ...(onBlacklistHit === undefined
            ? {}
            : ({
                onBlacklistHit: (t, hit) => onBlacklistHit.call(deps.rebate, t, hit),
              } satisfies Pick<OrderBlacklistRebatePort, 'onBlacklistHit'>)),
          ...(deps.events === undefined ? {} : { events: deps.events }),
          ...(log === undefined ? {} : { logger: log }),
        },
        { app_id: ctx.app_id, order_id: orderId, user_id: user.user_id, platform, attr_at: attrAt },
        blacklist,
        stored.rebate_status,
      );
    }
    // B1-08i（D10-41 第 1 条；02 §11）：注入 events 时，order.created 与首次入库同一事务入队。
    await deps.events?.publish(trx, {
      appId: ctx.app_id,
      name: 'order.created',
      payload: { order_id: orderId, platform, platform_status: plan.platform_status, attributed },
    });
    // BR-ATTR-07：多条绑定命中且用户不同 → 未归因入库，同一总线、同事务记 order.attr_binding_conflict。
    if (user.kind === 'unattributed' && user.conflict) {
      await publishBindingConflict(deps.events, trx, {
        appId: ctx.app_id,
        orderId,
        platform,
      });
    }
    if (source !== null) {
      log?.info(
        { platform, app_id: ctx.app_id, source_match: source.source_match, outcome: 'backfilled' },
        'order source backfilled',
      );
    } else if (sourcePending) {
      log?.info(
        { platform, app_id: ctx.app_id, outcome: 'source_pending' },
        'order source left blank until the shop is known',
      );
    }
    log?.info({ platform, app_id: ctx.app_id, outcome: 'inserted', attributed }, 'order imported');
    return { kind: 'inserted', order_id: orderId };
  }

  return {
    async process(order, ctx) {
      const subOrderId = order.sub_order_id;
      if (typeof subOrderId !== 'string' || subOrderId === '') {
        throw new Error('MISSING_SUB_ORDER_ID: 适配器未映射子订单号');
      }
      if (order.platform !== ctx.platform) {
        throw new Error('PLATFORM_MISMATCH: 订单平台与同步窗口平台不一致');
      }
      const platform = ctx.platform;
      const withSub = order as UnionOrder & { sub_order_id: string };
      // D10-529：放在所有分支之前，丢弃、冲突、乱序、已有单的行也恰好写一条；字段只有这四个。
      const rawStatus = order.raw_status ?? null;
      if (isOrderSourceMismatch(platform, rawStatus)) {
        log?.warn(
          { platform, app_id: ctx.app_id, raw_status: rawStatus, event: 'order_source_mismatch' },
          'jd order source mismatch',
        );
      }
      // r2（D10-3406）：只在事务提交成功后才发的告警（SITE_MISMATCH 的 P1）；回调抛错或回滚时不发。
      const afterCommit: (() => Promise<void>)[] = [];
      const committed = await deps.db
        .transaction()
        .execute(async (trx): Promise<OrderPipelineResult> => {
          afterCommit.length = 0;
          await lockOrderKey(trx, platform, subOrderId);
          const key = await readOrderKey(trx, platform, subOrderId);
          if (key === undefined && ctx.archived !== undefined) return { kind: 'stale' };
          const result =
            key !== undefined
              ? await existing(trx, key, order, ctx, platform)
              : await fresh(trx, withSub, ctx, platform, afterCommit);
          if (ctx.archived === undefined && ROW_INVALID_SETTLED_BY.has(result.kind)) {
            await resolveRowInvalid(trx, deps.clock, withSub, ctx);
          }
          return result;
        });
      for (const emit of afterCommit) await emit();
      return committed;
    },
    quarantine: (rows, ctx) => quarantineRows(deps, rows, ctx),
    async redispatchDropAlerts(scope) {
      // clock.now() 每次给新的 Date，就地减宽限（app 代码不写 new Date）。
      const before = deps.clock.now();
      before.setTime(before.getTime() - DROP_ALERT_GRACE_MS);
      const keys = await readUnsentDropAlerts(deps.db, {
        app_id: scope.app_id,
        platform: scope.platform,
        reason: 'SITE_MISMATCH',
        before,
        limit: DROP_ALERT_REDISPATCH_LIMIT,
      });
      for (const key of keys) await sendSiteMismatchAlert(key);
      return keys.length;
    },
  };
}
