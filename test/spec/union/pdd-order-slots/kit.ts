import { expect, vi } from 'vitest';
import { FixedClock } from '../../../../apps/api/src/modules/platform/index.ts';
import type { CallCtx, UnionTransport } from '../../../../apps/api/src/modules/union/index.ts';
import { createArchivingTransport } from '../../../../apps/api/src/modules/union/infra/archive.ts';
import {
  PddUnionAdapter,
  type PddAdapterOptions,
  type PddOrderSlotReader,
} from '../../../../apps/api/src/modules/union/infra/pdd/pdd-adapter.ts';
import { ctx, detailRow, endpoint, increment, range, row } from '../pdd-orders/kit.ts';
import { archiveDatabase, payloadText, visible } from '../taobao-order-archive/kit.ts';

export { ctx, detail, win } from '../pdd-orders/kit.ts';
export { expectArchivedAs, payloadText } from '../taobao-order-archive/kit.ts';

export const modes = [
  { method: increment, opt: {} },
  { method: range, opt: { queryMode: 'pay_time' } },
] as const;
export const collecting: CallCtx = { ...ctx, rowErrors: 'collect' };
export const active = 'SYN-Own';
export const retired = 'SYN-Retired';
export const outside = 'SYN-Foreign';
export const slots = [active, retired];
export const sn = 'SYN-hidden-order';
export const attr = 'SYN-hidden-attribution';

export function own(order_sn: string, p_id: unknown = active) {
  return row({ order_sn, p_id, order_status: 1 });
}

export function foreign(index = 0) {
  return { ...own(`${sn}-${index}`, outside), custom_parameters: attr };
}

export function list(rows: readonly unknown[], token?: string) {
  return JSON.stringify({
    trace: 'SYN-trace',
    order_list_get_response: { total_count: 81, last_order_id: token, order_list: rows },
  });
}

export function detailBody(pid: string, overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    order_detail_response: detailRow({
      pid,
      order_sn: sn,
      custom_parameters: attr,
      goods_name: 'SYN-hidden-product',
      order_status: 1,
      ...overrides,
    }),
  });
}

export function wire(
  reply: string | ((request: Record<string, unknown>) => string),
  reader: PddOrderSlotReader | null = async () => slots,
  serviceFeeBp?: PddAdapterOptions['serviceFeeBp'],
) {
  const clock = new FixedClock('2026-10-15T00:00:00Z');
  const { db, inserted } = archiveDatabase();
  const calls: Record<string, unknown>[] = [];
  const warnings: unknown[] = [];
  const upstream = vi.fn<UnionTransport>(async (request) => {
    const body = JSON.parse(request.body!) as Record<string, unknown>;
    calls.push(body);
    return { status: 200, headers: {}, body: typeof reply === 'string' ? reply : reply(body) };
  });
  const transport = createArchivingTransport(upstream, {
    db,
    clock,
    logger: { warn: vi.fn(), error: vi.fn() },
  });
  const orderSlots = vi.fn<PddOrderSlotReader>(reader ?? (async () => []));
  const adapter = new PddUnionAdapter({
    endpoint,
    clock,
    transport,
    credentials: async () => ({ clientId: 'SYN-client', clientSecret: 'SYN-secret' }),
    warn: (event) => warnings.push(event),
    ...(serviceFeeBp === undefined ? {} : { serviceFeeBp }),
    ...(reader === null ? {} : { orderSlots }),
  });
  return { adapter, calls, inserted, warnings, orderSlots, upstream };
}

export function privateFree(value: unknown) {
  const text = visible(value);
  for (const marker of [sn, attr, outside, 'SYN-hidden-product'])
    expect(text).not.toContain(marker);
}

export function cleanArchive({ inserted }: ReturnType<typeof wire>) {
  expect(inserted.length).toBeGreaterThan(0);
  for (const entry of inserted) privateFree([entry.values, payloadText(entry)]);
}

export async function outcome<T>(
  run: () => Promise<T>,
): Promise<{ ok: T; refused?: never } | { refused: unknown }> {
  try {
    return { ok: await run() };
  } catch (refused) {
    return { refused };
  }
}

export async function success<T>(run: () => Promise<T>): Promise<T> {
  const result = await outcome(run);
  if ('ok' in result) return result.ok;
  expect.fail(`调用应成功，实际拒绝：${String(result.refused)}`);
}
