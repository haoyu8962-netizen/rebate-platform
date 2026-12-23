import { expect, it, vi } from 'vitest';
import type { RejectedRefundRow } from '../../domain/types.ts';
import {
  mapTaobaoRefund,
  parseTaobaoRefundBody,
  taobaoRefundArchiveBody,
  taobaoRefundTradeIds,
} from './refunds.ts';

const A = '2900000000000009001';
const B = '2900000000000009002';
const C = '2900000000000009003';

function body(result: string, extra = ''): string {
  return `{"time":1793433600000,"code":0,"msg":"成功","data":{"has_next":false,"position_index":"p-1"${extra},"result":${result}}}`;
}

it('[AC-B1-04zzu-UNIT#2] taobaoRefundTradeIds：读法同 requiredId（串原样、JSON 整数取十进制原文；空白串、"--"、null、非整数、非对象行读不出），按页序去重；非 JSON、result 非数组答空', () => {
  const text = body(
    `[{"tb_trade_id":"${A}"},{"tb_trade_id":${B}},{"tb_trade_id":"${A}"},{"tb_trade_id":"  "},` +
      `{"tb_trade_id":"--"},{"tb_trade_id":null},{"tb_trade_id":1.5},{"tb_trade_id":true},{},"${C}",${C},null,[{"tb_trade_id":"${C}"}]]`,
  );
  expect(taobaoRefundTradeIds(text)).toEqual([A, B]);
  expect(taobaoRefundTradeIds('not json')).toEqual([]);
  expect(taobaoRefundTradeIds(body('{"x":1}'))).toEqual([]);
  expect(taobaoRefundTradeIds(body('null'))).toEqual([]);
  expect(taobaoRefundTradeIds('{"data":[1]}')).toEqual([]);
  expect(taobaoRefundTradeIds('[1]')).toEqual([]);
});

it('[AC-B1-04zzu-UNIT#3] taobaoRefundArchiveBody：去掉读得出且不在 own 的行，读不出的行与外层字段、数字原文照旧；无可删时原样；result 非数组原样；非 JSON 抛错', () => {
  const mixed = body(
    `[{"tb_trade_id":${A},"fee":0.10000000000000001},{"tb_trade_id":"${B}","fee":1E-7},` +
      `{"tb_trade_id":"--"},"row-text",{"tb_trade_id":"${C}"}]`,
    ',"total":9007199254740993',
  );
  expect(taobaoRefundArchiveBody(mixed, new Set([A]))).toBe(
    '{"time":1793433600000,"code":0,"msg":"成功","data":{"has_next":false,"position_index":"p-1",' +
      `"total":9007199254740993,"result":[{"tb_trade_id":${A},"fee":0.10000000000000001},` +
      '{"tb_trade_id":"--"},"row-text"]}}',
  );
  const spaced = body(`[ {"tb_trade_id": "${A}"} ]`);
  expect(taobaoRefundArchiveBody(spaced, new Set([A]))).toBe(spaced);
  expect(taobaoRefundArchiveBody(body(`[{"tb_trade_id":"${B}"}]`), new Set())).toBe(body('[]'));
  const object = body(`{"list":[{"tb_trade_id":"${B}"}]}`);
  expect(taobaoRefundArchiveBody(object, new Set())).toBe(object);
  expect(taobaoRefundArchiveBody('"text"', new Set())).toBe('"text"');
  expect(() => taobaoRefundArchiveBody('{"data":', new Set())).toThrow();
  expect(() => taobaoRefundArchiveBody('plain text', new Set())).toThrow();
});

it('[AC-B1-04zgb-UNIT#3] 重复键：data.result 写两遍且胜出那份里有非凑狸单号的行——按解析语义重写后照常删掉，被覆盖那份（即使是凑狸单号）不在；无可删时也按解析语义重写', () => {
  const text =
    `{"time":1793433600000,"data":{"has_next":false,"result":[{"tb_trade_id":"${C}","note":"overwritten"}],` +
    `"result":[{"tb_trade_id":${A},"fee":0.10000000000000001},{"tb_trade_id":"${B}"}]}}`;
  expect(taobaoRefundTradeIds(text)).toEqual([A, B]);
  expect(taobaoRefundArchiveBody(text, new Set([A, C]))).toBe(
    `{"time":1793433600000,"data":{"has_next":false,"result":[{"tb_trade_id":${A},"fee":0.10000000000000001}]}}`,
  );
  expect(
    taobaoRefundArchiveBody(body(`[{"tb_trade_id":"${A}","tb_trade_id":"${A}"}]`), new Set([A])),
  ).toBe(body(`[{"tb_trade_id":"${A}"}]`));
});

const LIKE = new Date('2026-11-06T04:00:00.000Z');

/** 一条字段齐全的维权行，`changes` 覆盖其中几个字段（undefined 为去掉）。 */
function mapped(changes: Record<string, unknown>) {
  const row = {
    tb_trade_id: A,
    refund_suit_id: '3300000000000009001',
    refund_status: 12,
    tk_commission_fee_refund: '2.00',
    tk_commission_alimm_refund_fee: '0.20',
    tk_commission_agent_refund_fee: '0.00',
    tk_subsidy_fee_refund: '0.50',
    tk_subsidy_alimm_refund_fee: '0.05',
    tk_subsidy_agent_refund_fee: '0.00',
    ...changes,
  };
  const warn = vi.fn();
  const left: Omit<RejectedRefundRow, 'raw_payload_id'>[] = [];
  const input = parseTaobaoRefundBody(body(`[${JSON.stringify(row)}]`)).rows[0];
  const refund = mapTaobaoRefund(input, LIKE, warn, (one) => left.push(one));
  return { refund, warnings: warn.mock.calls.map(([event]) => event as unknown), left };
}

it.each([
  [12, 'tk_commission_fee_refund', undefined, 'taobao_refund_row_skipped', A],
  [3, 'tk_commission_fee_refund', 'synthetic', 'taobao_refund_row_skipped', A],
  [4, 'tk_commission_alimm_refund_fee', undefined, 'taobao_refund_row_skipped', A],
  [12, 'tk_subsidy_alimm_refund_fee', '9.99', 'taobao_refund_negative', A],
  [12, 'refund_suit_id', '33\u000001', 'taobao_refund_row_skipped', A],
  [12, 'tb_trade_id', '29\u000001', 'taobao_refund_row_skipped', null],
] as const)(
  '[AC-B1-08zzm-UNIT#17] 状态 %s、%s 读不懂（%j）：不交出维权，告警 %s 一次，坏行带读得出的单号',
  (status, field, value, event, orderId) => {
    const { refund, warnings, left } = mapped({ refund_status: status, [field]: value });
    expect(refund).toBeNull();
    expect(warnings).toEqual([expect.objectContaining({ event })]);
    expect(left).toEqual([
      {
        order_id: orderId,
        detail: expect.stringMatching(new RegExp(`^${event} field=`)),
        row_hash: expect.stringMatching(/^[0-9a-f]{32}$/),
      },
    ]);
  },
);

it('[AC-B1-08zzm-UNIT#18] 状态码未登记的维权照常交出（状态为 null）并告警，不算坏行', () => {
  const { refund, warnings, left } = mapped({ refund_status: 99 });
  expect(refund).toMatchObject({ refund_fen: 200n, rights_status: null });
  expect(warnings).toEqual([{ event: 'taobao_refund_status_unknown', field: 'refund_status' }]);
  expect(left).toEqual([]);
});
