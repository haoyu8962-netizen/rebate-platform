import { expect } from 'vitest';
import type { Schema } from '../../../../../packages/contracts-ts/src/index.ts';
import { denied, ok, rejected } from '../../admin-fund-ledger/fixtures.ts';
import { createServer } from '../../admin-orders/orders-fixtures.ts';
import { ACCOUNTS, OPTIONS, accountOptions } from '../../admin-union-pids/fixtures.ts';
import { rows as accounts } from '../../admin-unions/fixtures.ts';

export const LIST = '/admin/v1/rights-imports';
export const ID = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f6c01';
export const DETAIL = LIST + '/' + ID;
export const GRANTS = ['order.view', 'order.claim'];
export const CHANNEL = [...GRANTS, 'risk.blocklist'];
export type Row = Schema<'AdminRightsImportSummary'>;
export type Result = Schema<'AdminRightsImportDetail'>;
export type Reply = () => Response | Promise<Response>;

export function row(changes: Partial<Row> = {}): Row {
  return {
    import_id: ID,
    kind: 'rights',
    platform: 'jd',
    status: 'queued',
    total_rows: 0,
    succeeded_rows: 0,
    failed_rows: 0,
    skipped_rows: 0,
    duplicate_rows: 0,
    reason_sub: null,
    created_by: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f6b02',
    created_by_name: '运营小周',
    created_at: '2026-12-15T16:03:12Z',
    finished_at: null,
    ...changes,
  };
}

export function queued(): Response {
  return ok({
    import_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f6c98',
    status: 'queued',
  } satisfies Schema<'AdminRightsImportCreated'>);
}

// 订单页沿用原替身。导入只模拟接口回包，文件是供核对上传内容的字节样本。
export function service(permissions = GRANTS, items: Row[] = []) {
  const server = createServer();
  const send = server.fetch;
  const uploads: ([string, FormDataEntryValue][] | undefined)[] = [];
  const state = {
    items,
    result: undefined as Result | undefined,
    submit: queued as Reply,
    read: undefined as Reply | undefined,
    options: undefined as Reply | undefined,
  };
  server.fetch = (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const path = new URL(url, 'https://test.invalid').pathname;
    const method = init?.method ?? 'GET';
    if (method !== 'GET') {
      const body = init?.body;
      uploads.push(body instanceof FormData ? [...body.entries()] : undefined);
      if (method === 'POST' && path === LIST) {
        server.once(method, path, () => {
          if (!permissions.includes('order.claim')) return denied();
          if (body instanceof FormData && body.get('kind') === 'channel') {
            if (!permissions.includes('risk.blocklist')) return denied();
          }
          return state.submit();
        });
      }
    } else if (path === LIST) {
      server.once(method, path, ({ query }) => {
        if (!permissions.includes('order.claim')) return denied();
        const page = Number(query.page ?? 1);
        const size = Number(query.page_size ?? 20);
        return ok({
          items: state.items.slice((page - 1) * size, page * size),
          page,
          page_size: size,
          total: state.items.length,
        } satisfies Schema<'AdminRightsImportPage'>);
      });
    } else if (path.startsWith(LIST + '/')) {
      server.once(method, path, () => {
        if (!permissions.includes('order.claim')) return denied();
        const item = state.items.find((entry) => path === LIST + '/' + entry.import_id);
        if (!item) return rejected(['import_id']);
        if (state.read) return state.read();
        const result = state.result ?? { ...item, failures: [] };
        return ok(result);
      });
    } else if (path === OPTIONS || path === ACCOUNTS) {
      server.once(method, path, ({ query }) => {
        const auth = permissions.includes('union.account_auth');
        if (!auth && (path === ACCOUNTS || !permissions.includes('union.pid'))) return denied();
        if (state.options) return state.options();
        if (path === ACCOUNTS) return ok({ items: accounts() });
        return ok({ items: accountOptions(accounts(), query.platform) });
      });
    }
    return send(input, init);
  };
  return {
    server,
    permissions,
    state,
    uploads,
    reads: () => server.requests('GET', LIST),
    writes: () => server.log.filter((request) => request.method !== 'GET'),
  };
}

export type Api = ReturnType<typeof service>;

export function checkList(api: Api, pages = [1]): void {
  expect(api.reads()).toHaveLength(pages.length);
  for (const [index, request] of api.reads().entries()) {
    expect({ page: '1', page_size: '20', ...request.query }).toEqual({
      page: String(pages[index]),
      page_size: '20',
    });
    expect(request.body).toBeUndefined();
    expect(request.headers.has('Idempotency-Key')).toBe(false);
  }
}

export function sample(name = '复核清单.xlsx', size = 2048): File {
  const bytes = new Uint8Array(size);
  if (size) bytes[0] = 80;
  return new File([bytes], name, {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

export const RIGHTS = { kind: 'rights', platform: 'jd' };
export const PUNISH = { kind: 'punish', platform: 'jd' };

export function checkPost(api: Api, file: File, fields: Record<string, unknown>, count = 1) {
  expect(api.writes()).toHaveLength(count);
  expect(api.uploads).toHaveLength(count);
  const request = api.writes()[count - 1]!;
  expect(request.method).toBe('POST');
  expect(request.path).toBe(LIST);
  expect(request.query).toEqual({});
  expect(request.headers.has('Idempotency-Key')).toBe(false);
  expect(request.headers.has('X-Step-Up-Token')).toBe(false);
  expect(request.headers.has('Content-Type')).toBe(false);
  expect(api.uploads[count - 1], 'multipart/form-data').toBeDefined();
  const parts = api.uploads[count - 1]!;
  expect(parts.map(([name]) => name).sort()).toEqual([...Object.keys(fields), 'file'].sort());
  const body = Object.fromEntries(parts);
  expect(body).toEqual({ ...fields, file });
  expect(body.file).toBeInstanceOf(File);
  expect((body.file as File).name).toBe(file.name);
  expect((body.file as File).size).toBe(file.size);
}
