// B1-04zt: every page of one order window, for the increment, rescan and manual window jobs
// (规划/02 §7.1; 09 CAP-JD-07). When the upstream calls a window too large (UnionError.windowTooLarge,
// at any page) the window is halved and each half queried from its first page, down to
// WINDOW_HALVING_MIN_SPAN_MS; below that, and for any other failure, the error goes to the caller
// as it is. Pages already handed to onPage stay handed: the caller's counts keep them, and the
// pipeline settles the rows a half returns again. Moving a cursor is the caller's, after this
// resolves.
// B1-04zv: pages are asked for with rowErrors 'collect': the good rows of a page go to onPage, then
// its refused rows to onRejected. A page with no good row and at least ORDER_ROW_WHOLE_PAGE_MIN
// refused ones then fails the window (application/row-quarantine.ts).
import {
  UnionError,
  type CallCtx,
  type OrderPage,
  type OrderQueryOpt,
  type RejectedOrderRow,
  type TimeWindow,
  type UnionAdapter,
  type UnionOrder,
} from '../../union/index.ts';
import { halveWindow } from '../domain/sync-window.ts';
import { ORDER_ROW_WHOLE_PAGE_MIN } from './row-quarantine.ts';

export interface WindowQuery {
  readonly adapter: Pick<UnionAdapter, 'listOrders' | 'orderScenes'>;
  readonly call: CallCtx;
  /** Called for each page in order, across every half; its counts survive a throw from here. */
  readonly onPage: (orders: readonly UnionOrder[]) => Promise<void>;
  /** Called after onPage with that page's refused rows, when it has any. */
  readonly onRejected: (rows: readonly RejectedOrderRow[]) => Promise<void>;
}

/**
 * The whole window; with the adapter's orderScenes (B1-04zzzzt, 规划/02 §7.1) once per scene, in that
 * order, every page of one before the first of the next.
 */
export async function fetchWindow(range: TimeWindow, query: WindowQuery): Promise<void> {
  const scenes = query.adapter.orderScenes;
  if (scenes === undefined) return fetchPages(range, query, {});
  for (const orderScene of scenes) await fetchPages(range, query, { orderScene });
}

async function fetchPages(
  range: TimeWindow,
  query: WindowQuery,
  scene: Pick<OrderQueryOpt, 'orderScene'>,
): Promise<void> {
  const seen = new Set<string>();
  const call: CallCtx = { ...query.call, rowErrors: 'collect' };
  let cursor: string | undefined;
  for (;;) {
    let page: OrderPage;
    try {
      page = await query.adapter.listOrders(
        range,
        { ...(cursor === undefined ? {} : { cursor }), queryMode: 'increment', ...scene },
        call,
      );
    } catch (error) {
      const halves =
        error instanceof UnionError && error.windowTooLarge ? halveWindow(range) : null;
      if (halves === null) throw error;
      for (const half of halves) await fetchPages(half, query, scene);
      return;
    }
    await query.onPage(page.items);
    const rejected = page.rejected ?? [];
    if (rejected.length > 0) await query.onRejected(rejected);
    if (page.items.length === 0 && rejected.length >= ORDER_ROW_WHOLE_PAGE_MIN) {
      throw new Error('order_sync_page_all_invalid');
    }
    if (page.nextCursor === null) return;
    // A cursor seen before would loop forever; fail the window instead.
    if (seen.has(page.nextCursor)) throw new Error('order_sync_cursor_repeated');
    seen.add(page.nextCursor);
    cursor = page.nextCursor;
  }
}
