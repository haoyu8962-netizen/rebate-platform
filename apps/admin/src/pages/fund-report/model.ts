// 报表页资金看板的数据辅助：把资金概览（adminGetFundLedger）与待执行提现单的 total 换成页面要的值。
// 金额只经 @couli/money 的整数分；合计用服务端给的，不在页面上求和。不合契约的数在这里抛错，
// 由页面当读取失败处理，不显示成 0。
import type { Schema } from '@couli/contracts-ts';
import { parseFen } from '@couli/money';
import { reportsTexts as t } from '../../texts/reports.ts';
import { withdrawalsTexts } from '../../texts/withdrawals.ts';
import { formatCount } from '../dashboard/model.ts';
import { platformLabel } from '../fund-ledger/model.ts';
import { beijingTime, waterLevelLabel } from '../withdrawals/model.ts';

export type FundLedger = Schema<'AdminFundLedger'>;

export const FUNDS_URL = '/admin/v1/fund-ledger';
/** 待打款: the withdrawals waiting for a payout; only the answered `total` is used. */
export const PENDING_QUERY = { status: 'APPROVED', page_size: 1 } as const;

/**
 * unentered: no W yet. stale: W is there, the conclusion is withheld because W is too old
 * (BR-WDR-18). unknown: W is there but P is not, so its age is not the reason.
 */
export type WaterState = 'unentered' | 'stale' | 'unknown' | 'low' | 'normal';

export function waterStateOf(
  ledger: Pick<FundLedger, 'watermark' | 'forecast_withdrawal_fen' | 'water_level'>,
): WaterState {
  if (ledger.watermark === null) return 'unentered';
  if (ledger.water_level !== null) return ledger.water_level;
  return ledger.forecast_withdrawal_fen === null ? 'unknown' : 'stale';
}

const blockers = withdrawalsTexts.payouts.blockers;

/** The tag of each state and, when payouts are affected, the sentence 打款队列 uses for it. */
export const WATER_VIEW: Readonly<
  Record<
    WaterState,
    {
      readonly label: string;
      readonly color: 'default' | 'success' | 'warning';
      readonly note?: string;
    }
  >
> = {
  unentered: { label: t.unentered, color: 'warning', note: blockers.unentered },
  stale: { label: t.stale, color: 'warning', note: blockers.stale },
  unknown: { label: t.noLevel, color: 'default' },
  low: { label: waterLevelLabel('low'), color: 'warning', note: blockers.low },
  normal: { label: waterLevelLabel('normal'), color: 'success' },
};

export interface FundsView {
  /** YYYY-MM-DD HH:mm in Beijing (BR-TEXT-21). */
  readonly asOf: string;
  /** May be below 0 (a collection above the receivable), shown as it is. */
  readonly receivableFen: bigint;
  readonly receivables: readonly { readonly label: string; readonly fen: bigint }[];
  readonly negativeFen: bigint;
  readonly negativeUsers: string;
  readonly water: {
    readonly state: WaterState;
    readonly availableFen: bigint | null;
    readonly forecastFen: bigint | null;
    readonly measuredAt: string;
  };
}

/** A count of the answer; anything but a whole number ≥ 0 throws. */
export function countOf(value: unknown): string {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new Error('Unexpected count');
  return formatCount(value);
}

export function toFundsView(ledger: FundLedger): FundsView {
  const { watermark, forecast_withdrawal_fen: forecast } = ledger;
  return {
    asOf: beijingTime(ledger.as_of).slice(0, 'YYYY-MM-DD HH:mm'.length),
    receivableFen: parseFen(ledger.union_receivable_total_fen),
    receivables: ledger.receivables.map((item) => ({
      label: platformLabel(item.platform),
      fen: parseFen(item.union_receivable_fen),
    })),
    negativeFen: parseFen(ledger.negative_total_fen),
    negativeUsers: countOf(ledger.negative_user_count),
    water: {
      state: waterStateOf(ledger),
      availableFen: watermark === null ? null : parseFen(watermark.available_fen),
      forecastFen: forecast === null ? null : parseFen(forecast),
      measuredAt: beijingTime(watermark?.measured_at ?? null),
    },
  };
}
