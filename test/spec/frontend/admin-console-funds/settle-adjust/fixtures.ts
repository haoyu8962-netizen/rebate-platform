import type { Schema } from '../../../../../packages/contracts-ts/src/index.ts';
import {
  ADJUST_GRANTS,
  TRACE_ID,
  createServer,
  denied,
  ok,
  rejected,
  type Grants,
  type RequestLog,
} from '../../admin-settle-bills/fixtures.ts';

export const LIST = '/admin/v1/settle-adjustments';
export const BATCH = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4fb101';
export const OTHER = '0199a3b5-5c6d-7e8f-9a0b-1c2d3e4fb102';
export const PATH = {
  批准: `/admin/v1/settle-adjust-batches/${BATCH}/approve`,
  驳回: `/admin/v1/settle-adjust-batches/${BATCH}/reject`,
  生成: '/admin/v1/settle-adjust-runs',
};
export type Action = keyof typeof PATH;
export type Candidate = Schema<'AdminSettleAdjustment'>;
export type Result = Schema<'AdminSettleAdjustOrderResult'>;
export const TODAY = '2026-10-07';
export const REASON = '核对 9 月明细，重复计入 2 次';
export const RUN = {
  platform: 'jd',
  bill_date: TODAY,
} satisfies Schema<'AdminSettleAdjustRunRequest'>;

function id(n: number): string {
  const digits = String(n).padStart(4, '0');
  return `0199${digits}-5c6d-7e8f-9a0b-1c2d3e4f${digits}`;
}

export function row(n: number, changes: Partial<Candidate> = {}): Candidate {
  const status = changes.status ?? 'pending';
  const decided = status === 'approved' || status === 'rejected';
  return {
    id: id(9000 - n),
    batch_id: BATCH,
    order_id: id(1000 + n),
    user: { user_id: id(2000 + n), phone_masked: `138****${1000 + n}` },
    role: 'self',
    settle_seq: 2,
    diff_fen: 7,
    status,
    rights_waiting: false,
    reason: status === 'rejected' ? '重复结算' : null,
    approver_id: decided ? id(5000) : null,
    decided_at: status === 'pending' ? null : '2026-10-06T09:00:00+08:00',
    created_at: '2026-10-06T02:00:00+08:00',
    ...changes,
  };
}

// 首行是另一个批次。目标批次有两个子订单，第一单有本人、直推和平台三份。
export function mixed(): Candidate[] {
  const first = row(2);
  return [
    row(1, { batch_id: OTHER, diff_fen: 9999 }),
    first,
    row(3, { order_id: first.order_id, role: 'direct', diff_fen: 113 }),
    row(4, { order_id: first.order_id, user: null, role: null, diff_fen: -1 }),
    row(5, { diff_fen: 1999 }),
    row(6, { status: 'approved', diff_fen: 8000 }),
    row(7, { status: 'rejected', diff_fen: 9000 }),
    row(8, { status: 'voided_stale_seq', diff_fen: 6000 }),
    row(9, { status: 'voided_by_clawback', diff_fen: 5000 }),
  ];
}

// 200 条各 7 分，末页另有一条 113 分。即使取契约允许的最大页也读不完。
export function many(): Candidate[] {
  return [...Array.from({ length: 200 }, (_, n) => row(n)), row(200, { diff_fen: 113 })];
}

export function approved(results: Result[]): Response {
  return ok({ batch_id: BATCH, results } satisfies Schema<'AdminSettleAdjustBatchApprove'>);
}

export function success(action: Action): Response {
  if (action === '生成') {
    return ok({ result: 'submitted' } satisfies Schema<'AdminSettleAdjustRun'>);
  }
  if (action === '驳回') {
    const data: Schema<'AdminSettleAdjustBatchReject'> = { batch_id: BATCH, rejected_count: 1 };
    return ok(data);
  }
  return approved([{ order_id: row(1).order_id, outcome: 'approved', credited_fen: 7 }]);
}

export function conflict(code: 20901 | 20902 | 40901): Response {
  return Response.json(
    {
      code,
      msg: '请求冲突',
      trace_id: TRACE_ID,
      ...(code === 20902 ? { data: { resource: 'settle_adjust_batch' } } : {}),
    },
    { status: 409 },
  );
}

type Page = Schema<'AdminSettleAdjustmentPage'>;
type Intercept = (page: Page, request: RequestLog) => Response | Promise<Response> | undefined;

// 沿用月结账单取数替身的请求记录与一次性写响应，另留原始请求体供重试逐字比对。
export function service(rows = [row(1)], permissions: Grants = ADJUST_GRANTS) {
  const server = createServer(undefined, { permissions });
  const inner = server.fetch;
  const bodies: unknown[] = [];
  const state: { rows: Candidate[]; intercept?: Intercept } = { rows };
  server.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    if (method !== 'GET') bodies.push(init?.body);
    if (method === 'GET' && url.pathname === LIST) {
      server.once('GET', LIST, (request) => {
        if (!permissions.includes('fund.view') && !permissions.includes('fund.settle_adjust'))
          return denied();
        const { batch_id, status, page = '1', page_size = '20' } = request.query;
        const size = Number(page_size);
        if (!Number.isInteger(size) || size < 1 || size > 200) return rejected(['page_size']);
        const matches = state.rows.filter(
          (item) =>
            (batch_id === undefined || item.batch_id === batch_id) &&
            (status === undefined || item.status === status),
        );
        const start = (Number(page) - 1) * size;
        const data: Page = {
          items: matches.slice(start, start + size),
          total: matches.length,
          page: Number(page),
          page_size: size,
        };
        return state.intercept?.(data, request) ?? ok(data);
      });
    }
    return inner(input, init);
  };
  return {
    server,
    bodies,
    state,
    reads: () => server.requests('GET', LIST),
    writes: () => server.log.filter((request) => request.method !== 'GET'),
  };
}

export type Service = ReturnType<typeof service>;
