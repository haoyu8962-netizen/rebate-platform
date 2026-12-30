import type { Schema } from '../../../../../packages/contracts-ts/src/index.ts';
import {
  LEDGER_GRANTS,
  TRACE_ID,
  createServer,
  denied,
  ok,
  rejected,
  type Grants,
  type RequestLog,
} from '../../admin-fund-ledger/fixtures.ts';

export type Receipt = Schema<'AdminUnionReceipt'>;
export type Entry = Schema<'AdminUnionReceiptCreateRequest'>;
type Page = Schema<'AdminUnionReceiptPage'>;

export const TODAY = '2026-10-07';
export const START = '2026-09-08';
export const LIST = '/admin/v1/union-receipts';
export const ID = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f6101';
export const PATH = { 录入: LIST, 红冲: `${LIST}/${ID}/reverse` };
export type Action = keyof typeof PATH;
export const REASON = '与上月回款重复登记';
export const ENTRY = {
  platform: 'jd',
  receipt_date: TODAY,
  amount_fen: 113,
  cash_account: 'CASH_ALIPAY',
} satisfies Entry;
export const BODY = {
  录入: ENTRY,
  红冲: { reason: REASON } satisfies Schema<'AdminUnionReceiptReverseRequest'>,
};

export function receipt(changes: Partial<Receipt> = {}): Receipt {
  return {
    receipt_id: ID,
    platform: 'jd',
    receipt_date: '2026-10-06',
    amount_fen: 123456,
    method: 'ADMIN_ENTRY',
    cash_account: 'CASH_ALIPAY',
    voucher_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f6201',
    note: '九月回款',
    created_by: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f6301',
    created_by_name: '财务甲',
    created_at: '2026-10-06T16:01:02Z',
    reversed_at: null,
    reversed_by: null,
    reversed_by_name: null,
    reversal_voucher_id: null,
    ...changes,
  };
}

export function many(count: number, platform: Receipt['platform']): Receipt[] {
  return Array.from({ length: count }, (_, i) => {
    const suffix = String(7000 + i);
    return receipt({
      receipt_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f' + suffix,
      voucher_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e5f' + suffix,
      platform,
    });
  });
}

export function reversed(original = receipt()): Receipt {
  return {
    ...original,
    reversed_at: '2026-10-06T16:03:04Z',
    reversed_by: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f6302',
    reversed_by_name: '财务乙',
    reversal_voucher_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f6202',
  };
}

export function created(entry: Entry): Receipt {
  return receipt({
    note: null,
    ...entry,
    receipt_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f6102',
    voucher_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f6203',
    created_at: '2026-10-06T16:05:00Z',
  });
}

export function success(row: Receipt): Response {
  return ok({ receipt: row } satisfies Schema<'AdminUnionReceiptResult'>);
}

export function conflict(code: 20901 | 20902 | 40901): Response {
  return Response.json(
    {
      code,
      trace_id: TRACE_ID,
      msg: '请求冲突',
      ...(code === 20902 ? { data: { resource: 'union_receipt' } } : {}),
    },
    { status: 409 },
  );
}

export function limited(): Response {
  return Response.json(
    { code: 42901, msg: '请求过于频繁', trace_id: TRACE_ID },
    { status: 429, headers: { 'Retry-After': '5' } },
  );
}

type Intercept = (page: Page, request: RequestLog) => Response | Promise<Response> | undefined;

// 沿用台账替身记录全部请求，另存原始写入内容，避免解析 JSON 掩盖重试时的变化。
export function service(rows = [receipt()], permissions: Grants = LEDGER_GRANTS) {
  const server = createServer(undefined, { permissions });
  const state: { rows: Receipt[]; intercept?: Intercept } = { rows };
  const bodies: unknown[] = [];
  const inner = server.fetch;
  server.fetch = (input, init) => {
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    if (method !== 'GET') bodies.push(init?.body);
    return inner(input, init);
  };
  server.always('GET', LIST, (request) => {
    if (!permissions.includes('fund.view')) return denied();
    const { platform, date_from, date_to, page = '1', page_size = '20' } = request.query;
    const size = Number(page_size);
    if (!Number.isInteger(size) || size < 1 || size > 200) return rejected(['page_size']);
    if (!Number.isInteger(Number(page)) || Number(page) < 1) return rejected(['page']);
    if (date_from && date_to && date_from > date_to) return rejected(['date_from', 'date_to']);
    const matches = state.rows
      .filter(
        (row) =>
          (platform === undefined || platform === row.platform) &&
          (date_from === undefined || row.receipt_date >= date_from) &&
          (date_to === undefined || row.receipt_date <= date_to),
      )
      .sort(
        (a, b) =>
          b.receipt_date.localeCompare(a.receipt_date) ||
          Date.parse(b.created_at) - Date.parse(a.created_at) ||
          b.receipt_id.localeCompare(a.receipt_id),
      );
    const start = (Number(page) - 1) * size;
    const data: Page = {
      items: matches.slice(start, start + size),
      page: Number(page),
      page_size: size,
      total: matches.length,
    };
    return state.intercept?.(data, request) ?? ok(data);
  });
  return {
    server,
    state,
    bodies,
    reads: () => server.requests('GET', LIST),
    writes: () => server.log.filter((request) => request.method !== 'GET'),
  };
}

export type Service = ReturnType<typeof service>;
