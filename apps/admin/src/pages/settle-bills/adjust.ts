// 「结算补差」页签的数据辅助：接口地址与权限点、候选状态的后台字典名与标签颜色、整批候选的汇总（分，经
// @couli/money）、批准结果的分类说明、筛选与地址参数。候选状态目前没有字典键，缺键用页面自己的名字（BR-TEXT-25）。
import { addFen, formatYuanAdmin, parseFen } from '@couli/money';
import { settle_adjustment_status, type Schema } from '@couli/contracts-ts';
import type { StatusColor } from '../../components/status-tag/index.ts';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { dictName } from '../../providers/dict/index.ts';
import { settleBillsTexts } from '../../texts/settle-bills.ts';

export type SettleAdjustment = Schema<'AdminSettleAdjustment'>;
export type SettleAdjustmentStatus = Schema<'AdminSettleAdjustmentStatus'>;
export type BatchApproved = Schema<'AdminSettleAdjustBatchApprove'>;
export type BatchRejected = Schema<'AdminSettleAdjustBatchReject'>;
export type AdjustRunRequest = Schema<'AdminSettleAdjustRunRequest'>;
export type AdjustRun = Schema<'AdminSettleAdjustRun'>;

export const ADJUSTMENTS_URL = '/admin/v1/settle-adjustments';
export const RUNS_URL = '/admin/v1/settle-adjust-runs';
export const decideUrl = (batchId: string, decision: 'approve' | 'reject'): string =>
  `/admin/v1/settle-adjust-batches/${encodeURIComponent(batchId)}/${decision}`;

/** 批准、驳回、生成候选都要这个权限点。 */
export const ADJUST_WRITE = 'fund.settle_adjust';
/** 读候选列表：两个权限点任一个。 */
export const canReadAdjust = (access: AccessControl): boolean =>
  access.can(ADJUST_WRITE) || access.can('fund.view');

/** Page of the result-unknown marker of this tab's writes. */
export const ADJUST_MARKER = 'settle-bills';
/** AdminSettleAdjustBatchRejectRequest.reason. */
export const REASON_MAX = 200;

export const ADJUST_STATUSES: readonly SettleAdjustmentStatus[] = settle_adjustment_status;

/** admin_dict.settle_adjustment.status.<code> (no rows yet), else the page's own name, else the code. */
export function adjustStatusLabel(code: string): string {
  const name = dictName('settle_adjustment.status', code);
  if (typeof name === 'string' && name !== '') return name;
  const own: Readonly<Record<string, string>> = settleBillsTexts.adjust.statusNames;
  return Object.hasOwn(own, code) ? (own[code] ?? code) : code;
}

export const ADJUST_STATUS = {
  pending: { label: adjustStatusLabel('pending'), color: 'warning' },
  approved: { label: adjustStatusLabel('approved'), color: 'success' },
  rejected: { label: adjustStatusLabel('rejected'), color: 'default' },
  voided_stale_seq: { label: adjustStatusLabel('voided_stale_seq'), color: 'default' },
  voided_by_clawback: { label: adjustStatusLabel('voided_by_clawback'), color: 'default' },
} satisfies Record<SettleAdjustmentStatus, { readonly label: string; readonly color: StatusColor }>;

/** The status for a narrow column: a name such as 「已作废（已扣回）」 as its tag and the words in brackets. */
export function adjustStatusParts(code: SettleAdjustmentStatus): {
  readonly label: string;
  readonly detail: string | undefined;
} {
  const name = adjustStatusLabel(code);
  const parts = /^([^（]+)（(.+)）$/.exec(name);
  return { label: parts?.[1] ?? name, detail: parts?.[2] };
}

/** What a batch's pending candidates come to (reference amounts, in fen). */
export interface BatchSummary {
  readonly rows: number;
  readonly orders: number;
  readonly membersFen: bigint;
  readonly platformFen: bigint;
  /** Sub-orders with a rights case the union has not answered. */
  readonly waitingOrders: number;
}

export function summaryOf(rows: readonly SettleAdjustment[]): BatchSummary {
  const orders = new Set<string>();
  const waiting = new Set<string>();
  let membersFen = 0n;
  let platformFen = 0n;
  for (const row of rows) {
    orders.add(row.order_id);
    if (row.rights_waiting) waiting.add(row.order_id);
    if (row.user === null) platformFen = addFen(platformFen, parseFen(row.diff_fen));
    else membersFen = addFen(membersFen, parseFen(row.diff_fen));
  }
  return {
    rows: rows.length,
    orders: orders.size,
    membersFen,
    platformFen,
    waitingOrders: waiting.size,
  };
}

/** The lines telling what an approval did, order by order (only the outcomes that occurred). */
export function approvedLines(data: BatchApproved): string[] {
  const t = settleBillsTexts.adjust.approved;
  const counts = new Map<string, number>();
  let credited = 0n;
  for (const result of data.results) {
    counts.set(result.outcome, (counts.get(result.outcome) ?? 0) + 1);
    if (result.outcome === 'approved') credited = addFen(credited, parseFen(result.credited_fen));
  }
  return [...counts].map(([outcome, orders]) => {
    switch (outcome) {
      case 'approved':
        return t.credited(orders, formatYuanAdmin(credited));
      case 'approved_zero':
        return t.zero(orders);
      case 'voided_stale_seq':
        return t.staleSeq(orders);
      case 'voided_by_clawback':
        return t.clawback(orders);
      case 'already_decided':
        return t.earlier(orders);
      default:
        return t.other(outcome, orders);
    }
  });
}

/** The tabs of the page; the first is the default (left out of the address). */
export const SETTLE_TABS = ['bills', 'adjust'] as const;
export type SettleTab = (typeof SETTLE_TABS)[number];

/** The tab an address names, else the first. */
export const tabFrom = (value: string | undefined): SettleTab =>
  SETTLE_TABS.find((tab) => tab === value) ?? 'bills';

/** The address parameters of the tab. */
export const ADJUST_KEYS = ['adjust_status', 'adjust_batch', 'adjust_page'] as const;
