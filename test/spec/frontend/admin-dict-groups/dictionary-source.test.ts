// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import {
  anomalyStatusLabel,
  attemptResultLabel,
} from '../../../../apps/admin/src/pages/pay-orders/model.ts';
import { batchKindLabel } from '../../../../apps/admin/src/pages/settle-bills/model.ts';
import {
  ANOMALY_TRADE_NO,
  ORDER,
  anomalies,
  createServer,
  detailRoute,
  refundedDetail,
} from '../admin-pay-orders/fixtures.ts';
import * as pay from '../admin-pay-orders/helpers.ts';
import { BATCH, BILL, createServer as createBillServer } from '../admin-settle-bills/fixtures.ts';
import * as bills from '../admin-settle-bills/helpers.ts';
import { GROUPS } from './helpers.ts';

// 两组都有 closed，给它们不同的名字，查错组也能发现。
const names = vi.hoisted(() => ({
  pay_anomaly_status: { open: '异常甲', refunded: '异常乙', closed: '异常丙' },
  pay_query_attempt_result: {
    prepay: '渠道甲',
    paid: '渠道乙',
    not_paid: '渠道丙',
    closed: '渠道丁',
    not_exist: '渠道戊',
    accepted: '渠道己',
    success: '渠道庚',
    processing: '渠道辛',
    failed: '渠道壬',
    unknown: '渠道癸',
  },
  'settle_batch.kind': { main: '批次甲', supplement: '批次乙' },
}));

vi.mock('../../../../contracts/texts.admin.default.json', async (importOriginal) => {
  const actual = await importOriginal<{ default: { texts: Record<string, string> } }>();
  const texts = { ...actual.default.texts };
  for (const [group, labels] of Object.entries(names)) {
    for (const [code, name] of Object.entries(labels)) {
      const key = `admin_dict.${group}.${code}`;
      if (Object.hasOwn(texts, key)) texts[key] = name;
    }
  }
  return { default: { ...actual.default, texts } };
});

it(
  '[AC-F1-08czj#7] 异常收款状态、渠道请求结果、月结批次类型的显示名跟着字典走，页面不自带',
  async () => {
    // 直接读原文件，替换只作用于页面和模型导入的 JSON 副本。
    const file = resolve(
      dirname(fileURLToPath(import.meta.url)),
      '../../../../contracts/texts.admin.default.json',
    );
    const { texts } = JSON.parse(readFileSync(file, 'utf8')) as { texts: Record<string, string> };
    const readers = {
      pay_anomaly_status: anomalyStatusLabel,
      pay_query_attempt_result: attemptResultLabel,
      'settle_batch.kind': batchKindLabel,
    };
    const groups = Object.keys(readers) as (keyof typeof readers)[];
    for (const group of groups) {
      expect(Object.keys(names[group]).sort()).toEqual(Object.keys(GROUPS[group]).sort());
      for (const [code, original] of Object.entries(GROUPS[group])) {
        const key = `admin_dict.${group}.${code}`;
        expect(texts[key], key).toBe(original);
      }
    }
    for (const group of groups) {
      const label = readers[group];
      for (const [code, name] of Object.entries(names[group])) {
        expect(label(code), `${group}.${code}`).toBe(name);
      }
      expect(label('foo_bar'), group).toBe('foo_bar');
    }

    const attempts = Object.entries(names.pay_query_attempt_result).map(([result, name], i) => ({
      result,
      name,
      minute: `09:${29 - i}`,
    }));
    const server = createServer(undefined, {
      anomalies: anomalies().map((row) =>
        row.channel_trade_no === ANOMALY_TRADE_NO.unknownOrder ? { ...row, status: 'closed' } : row,
      ),
      details: {
        [ORDER.refunded]: {
          ...refundedDetail(),
          query_attempts: attempts.map(({ result, minute }) => ({
            kind: 'query' as const,
            result,
            at: `2026-10-21T${minute}:00+08:00`,
          })),
        },
      },
    });
    await pay.mount(server);
    await pay.openTab(pay.TAB.anomalies);
    await pay.settled(server);
    for (const [tradeNo, code] of [
      [ANOMALY_TRADE_NO.closedOrder, 'open'],
      [ANOMALY_TRADE_NO.unknownOrder, 'closed'],
      [ANOMALY_TRADE_NO.refunded, 'refunded'],
    ] as const) {
      const row = await pay.listed(tradeNo);
      expect(pay.cellText(row, pay.ANOMALY_COLUMN.status).trim(), code).toBe(
        names.pay_anomaly_status[code],
      );
    }
    cleanup();

    await pay.mount(server, { route: detailRoute(ORDER.refunded) });
    await waitFor(() => expect(server.detailReads(ORDER.refunded).length).toBeGreaterThan(0));
    await pay.settled(server);
    for (const { result, name, minute } of attempts) {
      const time = `2026-10-21${minute}`;
      await waitFor(() => expect(pay.rowsContaining(time), result).toHaveLength(1));
      expect(pay.cellText(pay.rowsContaining(time)[0]!, /^结果$/).trim(), result).toBe(name);
    }
    cleanup();

    const billServer = createBillServer();
    await bills.mount(billServer);
    await bills.openBill(billServer, BILL.settled, BATCH.doneMain);
    await waitFor(() => expect(bills.idRows(BATCH.doneSupplement)).toHaveLength(1));
    for (const [id, code] of [
      [BATCH.doneMain, 'main'],
      [BATCH.doneSupplement, 'supplement'],
    ] as const) {
      const kind = bills.cellText(bills.idRow(id), bills.BATCH_COLUMN.kind);
      expect(kind.trim(), code).toBe(names['settle_batch.kind'][code]);
    }
  },
  pay.FLOW_TIMEOUT + bills.FLOW_TIMEOUT,
);
