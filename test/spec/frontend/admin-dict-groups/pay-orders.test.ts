// @vitest-environment jsdom
import { cleanup, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  ANOMALY_TRADE_NO,
  ATTEMPT_TIME,
  ORDER,
  createServer,
  detailRoute,
  refundedDetail,
} from '../admin-pay-orders/fixtures.ts';
import {
  ANOMALY_COLUMN,
  FLOW_TIMEOUT,
  TAB,
  cellText,
  listed,
  mount,
  openTab,
  rowsContaining,
  settled,
} from '../admin-pay-orders/helpers.ts';

it(
  '[AC-F1-08czj#3] 异常收款状态与渠道请求结果显示中文名，表外的结果仍显示编码',
  async () => {
    const server = createServer(undefined, {
      details: {
        [ORDER.refunded]: {
          ...refundedDetail(),
          query_attempts: [
            { kind: 'refund_query', result: 'foo_bar', at: '2026-10-21T09:18:30+08:00' },
            { kind: 'refund', result: 'unknown', at: '2026-10-21T09:14:02+08:00' },
            { kind: 'query', result: 'paid', at: '2026-10-19T09:03:05+08:00' },
          ],
        },
      },
    });
    await mount(server);
    await openTab(TAB.anomalies);
    await settled(server);
    const open = await listed(ANOMALY_TRADE_NO.closedOrder);
    const refunded = await listed(ANOMALY_TRADE_NO.refunded);
    const statuses = [open, refunded].map((row) => cellText(row, ANOMALY_COLUMN.status).trim());
    cleanup();

    await mount(server, { route: detailRoute(ORDER.refunded) });
    await waitFor(() => expect(server.detailReads(ORDER.refunded).length).toBeGreaterThan(0));
    await settled(server);
    const results: string[] = [];
    for (const time of [ATTEMPT_TIME.query, ATTEMPT_TIME.refund, ATTEMPT_TIME.refundQuery]) {
      await waitFor(() => expect(rowsContaining(time), time).toHaveLength(1));
      results.push(cellText(rowsContaining(time)[0]!, /^结果$/).trim());
    }
    expect({ statuses, results }).toEqual({
      statuses: ['待退款', '已退款'],
      results: ['已支付', '结果未知', 'foo_bar'],
    });
  },
  FLOW_TIMEOUT,
);
