import type { Schema } from '../../../../packages/contracts-ts/src/index.ts';
import type {
  KnownPermission,
  PermissionSnapshot,
} from '../../../../apps/admin/src/providers/access-control/index.ts';

// Contract-shaped fixtures of 报表 / 资金看板 (F1-08gb; contracts/openapi.yaml): adminGetFundLedger
// GET /admin/v1/fund-ledger (fund.view, no parameters) and listAdminWithdrawals GET
// /admin/v1/withdrawals, of which only `total` of the APPROVED ones is shown. Amounts are samples
// in integer fen; every amount of a sample differs, so a value shown on another card or under
// another platform fails. Expected texts in the tests are worked out by hand from these.
export const BASE_URL = 'https://admin-api.example.test';
export const FUND_LEDGER = '/admin/v1/fund-ledger';
export const WITHDRAWALS = '/admin/v1/withdrawals';
/** Reads the shell itself may send (the account's permission points). */
const SHELL_READS: readonly string[] = ['/admin/v1/me/permissions'];
const TRACE_ID = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5a6b';

export type Ledger = Schema<'AdminFundLedger'>;
type Watermark = NonNullable<Ledger['watermark']>;
type WithdrawalPage = Schema<'AdminWithdrawalPage'>;
type WithdrawalItem = Schema<'AdminWithdrawalListItem'>;

export function watermark(availableFen: number, measuredAt: string): Watermark {
  return {
    available_fen: availableFen,
    measured_at: measuredAt,
    entered_by: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5b01',
    entered_by_name: 'ops01',
  };
}

/** Half an hour before the reading of `ledger()`: a W in force (BR-WDR-18: stale after 2 hours). */
export const FRESH = '2026-10-30T16:34:05Z';
/** Three hours before it: a stale W. */
export const STALE = '2026-10-30T14:04:05Z';
/** Two hours before it to the second: still in force, the limit is not passed. */
export const TWO_HOURS = '2026-10-30T15:04:05Z';
/** One second older: stale. */
export const OVER_TWO_HOURS = '2026-10-30T15:04:04Z';

/**
 * The first reading, 2026-10-31 01:04:05 in Beijing (another day than in UTC): one negative
 * platform, W above 1.5 × P (40,000 yuan against 31,500).
 */
export function ledger(over: Partial<Ledger> = {}): Ledger {
  return {
    as_of: '2026-10-30T17:04:05Z',
    receivables: [
      { platform: 'jd', union_receivable_fen: 151005 },
      { platform: 'pdd', union_receivable_fen: -2300 },
      { platform: 'taobao', union_receivable_fen: 864012 },
    ],
    // 151005 − 2300 + 864012
    union_receivable_total_fen: 1012717,
    negative_total_fen: 3217,
    negative_user_count: 2,
    watermark: watermark(4000000, FRESH),
    forecast_withdrawal_fen: 2100000,
    water_level: 'normal',
    ...over,
  };
}

/** A later reading: every figure differs from `ledger()`. */
export function laterLedger(): Ledger {
  return {
    as_of: '2026-10-30T17:10:06Z',
    receivables: [
      { platform: 'jd', union_receivable_fen: 200010 },
      { platform: 'pdd', union_receivable_fen: 4505 },
      { platform: 'taobao', union_receivable_fen: 700020 },
    ],
    // 200010 + 4505 + 700020
    union_receivable_total_fen: 904535,
    negative_total_fen: 5106,
    negative_user_count: 4,
    watermark: watermark(2500000, '2026-10-30T17:00:00Z'),
    forecast_withdrawal_fen: 1900000,
    water_level: 'low',
  };
}

const APPROVED_ITEM: WithdrawalItem = {
  withdrawal_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f9a02',
  out_biz_no: 'W20261029000102',
  user: { user_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5c02', phone_masked: '138****5678' },
  status: 'APPROVED',
  display_status: 'pending_review',
  review_mode: 'manual',
  payout_channel: 'alipay',
  amount_fen: 50000,
  fee_fen: 0,
  tax_fen: 0,
  net_fen: 50000,
  auto_decision: null,
  hold_reason: null,
  blocked_reason: null,
  needs_manual: false,
  reject_reason_code: null,
  reject_note: null,
  reviewer_id: null,
  reviewed_at: null,
  batch_id: null,
  risk_flags: [],
  risk_flags_at: null,
  created_at: '2026-10-29T10:00:00+08:00',
  paid_at: null,
};
/** Withdrawals in the other statuses: a read without status=APPROVED counts them too. */
const NOT_APPROVED = 30;

// ---- accounts ------------------------------------------------------------------------------

export type Grants = readonly KnownPermission[];
export const VIEW: Grants = ['fund.view'];
export function snapshot(permissions: Grants): PermissionSnapshot {
  return { isSuper: false, permissions };
}
export const SUPER: PermissionSnapshot = { isSuper: true, permissions: [] };

// ---- answers -------------------------------------------------------------------------------

function ok(data: unknown): Response {
  return Response.json({ code: 0, msg: '', data, trace_id: TRACE_ID });
}
export function unavailable(): Response {
  return Response.json({ code: 50001, msg: '服务不可用', trace_id: TRACE_ID }, { status: 500 });
}
export function denied(): Response {
  const data = { reason: 'admin_permission_denied' };
  return Response.json({ code: 10403, msg: '无权限', data, trace_id: TRACE_ID }, { status: 403 });
}

// ---- fake server ---------------------------------------------------------------------------

export interface RequestLog {
  readonly method: string;
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
}
type Reply = () => Response | Promise<Response>;

export interface State {
  ledger: Ledger;
  /** Number of APPROVED withdrawals. */
  approved: number;
}

/** Fake /admin/v1 with the two reads of the page; `state` may change between two readings. */
export function createServer(initial: Partial<State> = {}) {
  const state: State = { ledger: ledger(), approved: 7, ...initial };
  const log: RequestLog[] = [];
  const overrides = new Map<string, Reply>();
  let inFlight = 0;

  function withdrawalPage(query: Readonly<Record<string, string>>): WithdrawalPage {
    const total = state.approved + (query['status'] === 'APPROVED' ? 0 : NOT_APPROVED);
    const size = Number(query['page_size'] ?? '20');
    const items = Array.from({ length: Math.min(size, total) }, () => APPROVED_ITEM);
    return { items, page: 1, page_size: size, total };
  }

  function normal({ method, path, query }: RequestLog): Response {
    if (method === 'GET' && path === FUND_LEDGER) return ok(state.ledger);
    if (method === 'GET' && path === WITHDRAWALS) return ok(withdrawalPage(query));
    return Response.json(
      { code: 20001, msg: '参数错误', data: { fields: ['path'] }, trace_id: TRACE_ID },
      { status: 400 },
    );
  }

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const request: RequestLog = {
      method: (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase(),
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
    };
    log.push(request);
    inFlight += 1;
    try {
      const reply = overrides.get(request.path);
      return reply === undefined ? normal(request) : await reply();
    } finally {
      inFlight -= 1;
    }
  };

  const reads = (path: string): RequestLog[] =>
    log.filter((request) => request.method === 'GET' && request.path === path);

  return {
    state,
    log,
    fetch,
    get pending() {
      return inFlight;
    },
    reads,
    /** How often each of the two reads was sent: [fund-ledger, withdrawals]. */
    counts: (): [number, number] => [reads(FUND_LEDGER).length, reads(WITHDRAWALS).length],
    /** Requests that are neither of the two reads nor a read of the shell. */
    others: () =>
      log.filter(
        ({ method, path }) =>
          method !== 'GET' || ![FUND_LEDGER, WITHDRAWALS, ...SHELL_READS].includes(path),
      ),
    /** Answers every request of `path` with `reply` until the returned call. */
    answer(path: string, reply: Reply) {
      overrides.set(path, reply);
      return () => {
        overrides.delete(path);
      };
    },
    /**
     * Holds the reads of `paths` (both reads when left out) until the returned call; then the held
     * ones are answered as usual.
     */
    hold(paths: readonly string[] = [FUND_LEDGER, WITHDRAWALS]) {
      const gate = Promise.withResolvers<void>();
      const held = async (path: string): Promise<Response> => {
        await gate.promise;
        return normal({ method: 'GET', path, query: reads(path).at(-1)?.query ?? {} });
      };
      for (const path of paths) overrides.set(path, () => held(path));
      return () => {
        for (const path of paths) overrides.delete(path);
        gate.resolve();
      };
    },
  };
}
export type Server = ReturnType<typeof createServer>;
