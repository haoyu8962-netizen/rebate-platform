// B2-15za: implementer's unit test of when refund.query reads the refund state lists (BR-PAY-04 细则:
// the configuration at the start of handling a result). No database: the stores and the result
// handler are replaced; the chain is test/spec/payment/result-completion/**.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FixedClock, createRootLogger } from '../../platform/index.ts';
import { findOrderById, type PayOrderRow } from '../infra/pay-order-store.ts';
import { findRefundById, type PayRefundRow } from '../infra/pay-refund-store.ts';
import type { PayRefundQueryResult } from './pay-channel.ts';
import { runRefundQuery, type PayRefundQueryDeps } from './pay-refund-query.ts';
import { handleRefundReport } from './pay-refund-result.ts';

vi.mock(import('../infra/pay-order-store.ts'), async (original) => ({
  ...(await original()),
  findOrderById: vi.fn(),
}));
vi.mock(import('../infra/pay-refund-store.ts'), async (original) => ({
  ...(await original()),
  findRefundById: vi.fn(),
  insertRefundAttempt: vi.fn(() => Promise.resolve()),
}));
vi.mock(import('./pay-refund-result.ts'), async (original) => ({
  ...(await original()),
  handleRefundReport: vi.fn(),
}));

const NOW = new Date('2026-12-01T04:00:00.000Z');
const ORDER = {
  id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5a01',
  app_id: 'app_a',
  pay_channel: 'wechat_pay',
  out_trade_no: 'P1',
  channel_trade_no: 'T1',
} as unknown as PayOrderRow;
const REFUND = {
  id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5b01',
  app_id: 'app_a',
  target_type: 'pay_order',
  target_id: ORDER.id,
  out_refund_no: 'R1',
  amount_fen: 345n,
  status: 'PROCESSING',
  created_at: NOW,
} as unknown as PayRefundRow;
const ANSWER: PayRefundQueryResult = {
  kind: 'ok',
  state: 'success',
  merchantRef: 'm',
  appRef: 'a',
  outTradeNo: 'P1',
  channelTradeNo: 'T1',
  refundFen: 345n,
  channelState: 'SPEC_DONE',
  channelRefundNo: 'CR1',
};
const LISTS: Readonly<Record<string, readonly string[]>> = {
  'pay.wechat_pay.refund_success_states': ['SPEC_DONE'],
  'pay.wechat_pay.refund_fail_states': ['SPEC_REFUSED'],
};

function harness() {
  const steps: string[] = [];
  const deps = {
    clock: new FixedClock(NOW),
    logger: createRootLogger(
      { entry: 'worker', appEnv: 'test', level: 'trace' },
      { write: () => undefined },
    ),
    config: {
      configValue: (_appId: string, key: string) => {
        steps.push(key);
        return Promise.resolve({ value: LISTS[key] });
      },
    },
    channels: {
      of: () => ({ refundQuery: () => Promise.resolve(ANSWER), ownerAppOf: () => 'app_a' }),
    },
    db: {
      transaction: () => ({
        execute: async (run: (trx: object) => Promise<unknown>) => {
          steps.push('begin');
          const result = await run({});
          steps.push('commit');
          return result;
        },
      }),
    },
  } as unknown as PayRefundQueryDeps;
  return { deps, steps };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(findOrderById).mockResolvedValue(ORDER);
  vi.mocked(findRefundById).mockResolvedValue(REFUND);
  vi.mocked(handleRefundReport).mockResolvedValue({
    verdict: { kind: 'succeed' },
    payRefundId: REFUND.id,
    targetType: 'pay_order',
    targetId: ORDER.id,
  });
});

describe('refund.query and the refund state lists', () => {
  it('[AC-B2-15za-U#10] reads both lists before the judging transaction and judges by what was read', async () => {
    const h = harness();
    await runRefundQuery(h.deps, { app_id: 'app_a', pay_refund_id: REFUND.id });
    // The attempt row commits first; then the lists; then the one judging transaction.
    expect(h.steps).toEqual(['begin', 'commit', ...Object.keys(LISTS), 'begin', 'commit']);
    expect(handleRefundReport).toHaveBeenCalledTimes(1);
    expect(vi.mocked(handleRefundReport).mock.calls[0]?.[2]).toEqual({
      source: 'query',
      channel: 'wechat_pay',
      appId: 'app_a',
      ours: true,
      outRefundNo: 'R1',
      outTradeNo: 'P1',
      channelTradeNo: 'T1',
      refundFen: 345n,
      channelState: 'SPEC_DONE',
      channelRefundNo: 'CR1',
    });
    expect(vi.mocked(handleRefundReport).mock.calls[0]?.[3]).toEqual({
      success: ['SPEC_DONE'],
      fail: ['SPEC_REFUSED'],
    });
  });
});
