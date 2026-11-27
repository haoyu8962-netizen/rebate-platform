import type { Schema } from '../../../../packages/contracts-ts/src/index.ts';

export type Diff = Schema<'AdminReconDiffDetail'>;
export type DiffType = Schema<'AdminReconDiffType'>;
export type Status = Schema<'AdminReconDiffStatus'>;

export const BASE = 'https://admin.example.test';
export const TOKEN = 'example-admin-token';
export const LIST = '/admin/v1/recon-diffs';
export const ORDERS = '/admin/v1/orders';
export const SYNCS = '/admin/v1/order-syncs';
export const NOW = '2026-11-27T10:00:00+08:00';
export const SERVER_MSG = 'synthetic-raw-error-should-stay-off-screen';
const TRACE = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5a6b';

export const detailPath = (item: Diff): string => LIST + '/' + item.recon_diff_id;
export const restorePath = (item: Diff): string => detailPath(item) + '/restore';
export const closePath = (item: Diff): string => detailPath(item) + '/close';

export function diff(
  number: number,
  type: DiffType = 'appeal_restore',
  status: Status = 'open',
  overrides: Partial<Diff> = {},
): Diff {
  const orderKey = 'taobao:' + String(72000 + number);
  const terminal = status !== 'open' && status !== 'processing';
  const platformRestore = type === 'platform_restore';
  const channel = type === 'channel_mismatch';
  const account = type === 'ledger_mismatch';
  const refId = account || channel ? 'ref-' + number : orderKey;
  let resolution: Diff['resolution'] = null;
  if (type === 'appeal_restore') {
    resolution = {
      reason_code: 'APPEAL_RESTORE',
      user_id: TRACE,
      shares: [{ role: 'self', amount_fen: '123456', forfeited_at: NOW }],
    };
  }
  if (platformRestore) {
    resolution = {
      reason_code: 'REFUND',
      rebate_status: 'CLAWED_BACK',
      trigger: 'status',
      platform_status: 'SETTLED',
    };
  }
  return {
    recon_diff_id: 'a0000000-0000-4000-8000-' + String(number).padStart(12, '0'),
    type,
    status,
    source: channel ? 'R2' : type === 'union_mismatch' || platformRestore ? 'R1' : 'R3',
    period: '2026-11',
    ref_type: channel ? 'withdrawal' : account ? 'account' : 'order',
    ref_id: platformRestore ? orderKey + '#RESTORE#' + TRACE : refId,
    expected_fen: 123456,
    actual_fen: 0,
    diff_fen: 123456,
    created_at: NOW,
    updated_at: NOW,
    closed_at: terminal ? NOW : null,
    handler_id: terminal ? TRACE : null,
    resolution,
    ...overrides,
  };
}

export function orderAppealRestore(number: number, rebateStatus: 'VOID' | 'CLAWED_BACK'): Diff {
  const item = diff(number, 'appeal_restore');
  const orderKey = item.ref_id;
  const suffix = String(number).padStart(12, '0');
  return {
    ...item,
    ref_id: `${orderKey}#RESTORE#${number}`,
    resolution: {
      reason_code: 'BLACKLIST',
      appeal_id: 'b0000000-0000-4000-8000-' + suffix,
      order_id: 'c0000000-0000-4000-8000-' + suffix,
      order_key: orderKey,
      user_id: TRACE,
      rebate_status: rebateStatus,
      platform_status: rebateStatus === 'VOID' ? 'RECEIVED' : 'SETTLED',
    },
  };
}

export function adjusted(item: Diff): Diff {
  return {
    ...item,
    status: 'adjusted',
    closed_at: NOW,
    handler_id: TRACE,
    resolution: { ...item.resolution, reason: '服务端本次恢复的处理结果' },
  };
}

export function ok(data: unknown): Response {
  return Response.json({ code: 0, msg: '', data, trace_id: TRACE });
}

export function restored(
  item: Diff,
  outcome?: Pick<Schema<'AdminReconDiffRestore'>, 'restored_fen' | 'rebate_status_after'>,
): Response {
  const result: Schema<'AdminReconDiffRestore'> = {
    recon_diff: adjusted(item),
    restored_fen: 8470,
    ...(item.type === 'platform_restore' ? { rebate_status_after: 'CREDITED' } : {}),
    ...outcome,
  };
  return ok(result);
}

export function syncResult(reused: boolean): Response {
  const result: Schema<'AdminOrderSyncCreated'> = {
    sync_id: TRACE,
    status: 'queued',
    created_at: NOW,
    reused,
  };
  return ok(result);
}

export function failure(status: number, code: number, data?: unknown): Response {
  return Response.json({ code, data, msg: SERVER_MSG, trace_id: TRACE }, { status });
}

export interface RequestLog {
  readonly method: string;
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  readonly headers: Headers;
  readonly raw: string;
}

type Reply = () => Response | Promise<Response>;

export function createServer(initial: readonly Diff[]) {
  const items = new Map(initial.map((item) => [detailPath(item), item]));
  const requests: RequestLog[] = [];
  const unexpected: RequestLog[] = [];
  const queued = new Map<string, Reply[]>();

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const { method, headers } = request;
    const log = {
      method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      headers,
      raw: request.body === null ? '' : await request.text(),
    };
    requests.push(log);
    const next = queued.get(method + ' ' + log.path)?.shift();
    if (next !== undefined) return next();
    if (method === 'GET') {
      const item = items.get(log.path);
      if (item !== undefined) return ok(item);
      const page = Number(log.query['page'] ?? 1);
      const page_size = Number(log.query['page_size'] ?? 20);
      if (log.path === LIST) {
        const rows: Schema<'AdminReconDiff'>[] = [...items.values()].map(
          ({ handler_id, resolution, updated_at, ...row }) => {
            void handler_id;
            void resolution;
            void updated_at;
            return row;
          },
        );
        const matching = rows.slice((page - 1) * page_size, page * page_size);
        return ok({ items: matching, page, page_size, total: rows.length });
      }
      if (log.path === ORDERS || log.path === SYNCS) {
        return ok({ items: [], total: 0, page, page_size });
      }
    }
    unexpected.push(log);
    return failure(500, 50001);
  };

  return {
    fetch,
    unexpected,
    put(item: Diff) {
      items.set(detailPath(item), item);
    },
    once(method: 'GET' | 'POST', path: string, reply: Reply) {
      const key = method + ' ' + path;
      const replies = queued.get(key) ?? [];
      replies.push(reply);
      queued.set(key, replies);
    },
    reads(path: string) {
      return requests.filter((request) => request.method === 'GET' && request.path === path);
    },
    writes() {
      return requests.filter((request) => request.method !== 'GET');
    },
  };
}

export type Server = ReturnType<typeof createServer>;
